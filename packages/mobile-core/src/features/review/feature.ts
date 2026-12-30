import { i18n } from "@ryco/client-runtime/i18n";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import {
  failureOf,
  implementFeature,
  type Feature,
  type TopicSource,
  type TopicValue,
} from "../../bridge/implement.ts";
import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { unstartedChatRef } from "../composer/unstartedChats.ts";
import { createOverlay } from "../thread/overlay.ts";
import { savedNotice } from "../sourceControl/feature.ts";
import { threadServices } from "../thread/services.ts";
import { appended, chatComment } from "./chatComment.ts";
import { reviewContract } from "./contract.ts";
import {
  diffLabels,
  diffProblem,
  diffWords as words,
  documentOptions,
  wireDiff,
  type DiffWords as Words,
  type Expansion,
} from "./diffWire.ts";
import { lineWords, linesLabel } from "./lineWords.ts";
import {
  MAX_DIFF_PATCH_CHARS,
  buildDiffDocument,
  documentExcerpt,
  sourceFits,
  sourceLines,
  type DiffAnchor,
} from "./model/diffDocument.ts";
import {
  reviewSource,
  type PatchReading,
  type ReviewFile,
  type ReviewReading,
  type ReviewScope,
  type ReviewTarget,
} from "./source.ts";

type ChangesTopic = (typeof reviewContract)["topics"]["changes"];
type FileTopic = (typeof reviewContract)["topics"]["file"];
type FileParams = ReviewTarget & { readonly file: string };
type WireMessage = NonNullable<ChangesTopic["state"]["Type"]["empty"]>;

/** Each holds a whole file. */
const MAX_EXPANSIONS = 8;

/** The next file loads ahead unless it is a big one. */
const PRELOADED_PATCH_CHARS = 200_000;

function scopeWords(t: Words, scope: ReviewScope): { title: string; detail: string } {
  const count = scope.fileCount === null ? "" : t("review.files", { count: scope.fileCount });
  switch (scope.kind) {
    case "chat":
      return { title: t("review.wholeChat"), detail: t("review.wholeChatDetail") };
    case "turn":
      return { title: t("review.turn", { number: scope.number }), detail: count };
    case "staged":
      return { title: t("review.staged"), detail: count };
    case "unstaged":
      return { title: t("review.unstaged"), detail: count };
  }
}

function wireFile(t: Words, file: ReviewFile) {
  const cut = file.path.lastIndexOf("/") + 1;
  const statusLabel = t(`review.status.${file.status}`);
  return {
    id: file.path,
    name: file.path.slice(cut),
    folder: file.path.slice(0, cut),
    status: file.status,
    statusLabel,
    additions: file.binary ? null : file.additions,
    deletions: file.binary ? null : file.deletions,
    binaryLabel: file.binary ? t("review.binary") : null,
    accessibilityLabel: file.binary
      ? t("review.rowLabelBinary", { path: file.path, status: statusLabel })
      : t("review.rowLabel", {
          path: file.path,
          status: statusLabel,
          additions: file.additions ?? 0,
          deletions: file.deletions ?? 0,
        }),
  };
}

const total = (files: ReadonlyArray<ReviewFile>, side: "additions" | "deletions") => {
  let sum = 0;
  for (const file of files) {
    const count = file[side];
    if (count === null) return null;
    sum += count;
  }
  return sum;
};

function missing(t: Words, target: ReviewTarget): WireMessage {
  return target.threadId === null
    ? { title: t("review.workspaceTitle"), detail: t("review.workspaceDetail"), retryLabel: null }
    : { title: t("review.missingTitle"), detail: t("review.missingDetail"), retryLabel: null };
}

function emptyList(t: Words, target: ReviewTarget, reading: ReviewReading): WireMessage | null {
  const { phase, scope, files } = reading;
  if (phase === "missing") return missing(t, target);
  if (files.length > 0 || phase === "loading") return null;
  if (phase === "failed") {
    return {
      title: t("review.failedTitle"),
      detail:
        reading.connected || reading.machineLabel === ""
          ? (reading.error ?? "")
          : t("git.offlineEmpty", { machine: reading.machineLabel }),
      retryLabel: reading.connected ? t("review.tryAgain") : null,
    };
  }
  const detail =
    target.threadId === null
      ? t("review.emptyCheckoutDetail")
      : scope?.kind === "turn"
        ? t("review.emptyTurnDetail")
        : t("review.emptyDetail");
  return { title: t("review.emptyTitle"), detail, retryLabel: null };
}

function changesTopic(core: PhoneCore, target: ReviewTarget): TopicSource<ChangesTopic> {
  const source = reviewSource(core, target);
  const rows = derived(
    (input: { readonly files: ReadonlyArray<ReviewFile>; readonly t: Words }) => ({
      files: input.files.map((file) => wireFile(input.t, file)),
      additions: total(input.files, "additions"),
      deletions: total(input.files, "deletions"),
    }),
  );
  return {
    read: (): TopicValue<ChangesTopic> => {
      const t = words();
      const reading = source.read();
      const { scope, files, machineLabel: machine } = reading;
      const { files: wired, additions, deletions } = rows({ files, t });
      return {
        state: {
          title: t("review.title"),
          loading: reading.phase === "loading",
          summary: files.length === 0 ? "" : t("review.files", { count: files.length }),
          additions: files.length === 0 ? null : additions,
          deletions: files.length === 0 ? null : deletions,
          scope: scope?.id ?? target.scope,
          scopeTitle: scope === null ? "" : scopeWords(t, scope).title,
          scopeLabel: t("review.scopeLabel"),
          empty: emptyList(t, target, reading),
          notice:
            // A checkout that was clean may not be any more.
            !reading.connected && target.threadId === null && reading.phase === "ready"
              ? savedNotice(t, machine, reading.checkedAt)
              : files.length === 0
                ? null
                : reading.connected
                  ? reading.error
                  : t("review.savedNotice", { machine }),
          searchPlaceholder: t("review.searchPlaceholder"),
          noMatch: {
            title: t("review.noMatch"),
            detail: t("review.noMatchDetail"),
            retryLabel: null,
          },
        },
        lists: {
          files: wired,
          scopes: reading.scopes.map((entry) => ({
            id: entry.id,
            // The list on screen has counted for itself; the machine's summary skips binary files.
            ...scopeWords(
              t,
              entry.id === scope?.id && files.length > 0 && entry.fileCount !== null
                ? { ...entry, fileCount: files.length }
                : entry,
            ),
          })),
        },
      };
    },
    subscribe: (onChange) =>
      // The age of what was last known.
      subscribeAll([source.subscribe, i18n.subscribe, every(60_000)], onChange),
  };
}

export function reviewFeature(core: PhoneCore): Feature {
  const services = threadServices(core);
  const expansions = createOverlay<Expansion>(MAX_EXPANSIONS);
  const expandFailure = failureOf(reviewContract.commands.expand);
  const patchFailure = failureOf(reviewContract.commands.patch);
  const quoteFailure = failureOf(reviewContract.commands.quote);
  const commentFailure = failureOf(reviewContract.commands.comment);
  const { drafts, newId } = core.composer.services;
  /** The new chat that comments on a workspace's changes gather in, by the workspace. */
  const newChats = new Map<string, string>();
  const hidesWhitespace = () =>
    core.preferences.getPreferencesSnapshot().diffHidesWhitespace === true;

  function fileTopic(params: FileParams): TopicSource<FileTopic> {
    const source = reviewSource(core, params);
    const documents = derived(
      (input: {
        readonly t: Words;
        readonly file: ReviewFile;
        readonly patch: string;
        readonly revision: string;
        readonly open: Expansion | undefined;
        readonly hidesWhitespace: boolean;
      }) => {
        const { lineCount, value } = wireDiff(
          input.t,
          input.file,
          { text: input.patch, revision: input.revision },
          input.open,
          input.hidesWhitespace,
        );
        return { lineCount, rows: [{ id: "diff", value }] };
      },
    );

    const messageOf = (
      t: Words,
      reading: ReviewReading,
      file: ReviewFile | undefined,
      patch: PatchReading,
      lineCount: number | null,
    ): WireMessage | null => {
      if (reading.phase === "missing") return missing(t, params);
      if (file === undefined) {
        if (reading.phase === "loading") return null;
        if (reading.phase === "failed") return emptyList(t, params, { ...reading, files: [] });
        return { title: t("file.goneTitle"), detail: t("file.goneDetail"), retryLabel: null };
      }
      const problem = diffProblem(t, file, lineCount, patch.patch);
      if (problem !== null) return { ...problem, retryLabel: null };
      if (patch.patch === null) {
        if (!reading.connected) {
          const detail = t("review.offline", { machine: reading.machineLabel });
          return { title: t("file.failedTitle"), detail, retryLabel: null };
        }
        const error = patch.error ?? (reading.saved ? reading.error : null);
        return error === null
          ? null
          : { title: t("file.failedTitle"), detail: error, retryLabel: t("review.tryAgain") };
      }
      return null;
    };

    const load = () => {
      const { files, saved } = source.read();
      if (saved) return;
      const at = files.findIndex(({ path }) => path === params.file);
      const file = files[at];
      if (file === undefined) return;
      if (!file.binary && file.patchChars <= MAX_DIFF_PATCH_CHARS) source.loadPatch(file.path);
      const next = files[at + 1];
      // Once this one is here, so that the next tap or swipe does not wait.
      if (next === undefined || next.binary || next.patchChars > PRELOADED_PATCH_CHARS) return;
      if (source.readPatch(file.path).patch !== null) source.loadPatch(next.path);
    };

    return {
      read: (): TopicValue<FileTopic> => {
        const t = words();
        const reading = source.read();
        const { files } = reading;
        const at = files.findIndex(({ path }) => path === params.file);
        const file = files[at];
        const patch = source.readPatch(params.file);
        const built =
          file === undefined || patch.patch === null || file.binary
            ? null
            : documents({
                t,
                file,
                patch: patch.patch,
                revision: patch.revision,
                open: expansions.get(patch.revision),
                hidesWhitespace: hidesWhitespace(),
              });
        const message = messageOf(t, reading, file, patch, built?.lineCount ?? null);
        return {
          state: {
            name: params.file.slice(params.file.lastIndexOf("/") + 1),
            path: params.file,
            detail: [
              file && t("file.position", { position: at + 1, count: files.length }),
              file && !reading.connected && !reading.saved
                ? savedNotice(t, reading.machineLabel, reading.checkedAt)
                : null,
              file?.previousPath && t("file.renamedFrom", { path: file.previousPath }),
            ]
              .filter(Boolean)
              .join(" · "),
            additions: file?.binary ? null : (file?.additions ?? null),
            deletions: file?.binary ? null : (file?.deletions ?? null),
            previousFile: files[at - 1]?.path ?? null,
            nextFile: at < 0 ? null : (files[at + 1]?.path ?? null),
            loading: message === null && built === null,
            message,
            canShare: patch.patch !== null,
            labels: diffLabels(t),
            commenting: message === null && built !== null ? lineWords() : null,
            commentForm: {
              title: t("line.comment"),
              note: t(params.threadId === null ? "line.chat.noteNew" : "line.chat.note"),
              prompt: t("line.chat.prompt"),
              add: t("line.chat.add"),
              added: t("line.chat.added"),
              open: t("line.chat.open"),
            },
          },
          lists: { diff: message === null && built !== null ? built.rows : [] },
        };
      },
      subscribe: (onChange) => {
        const stop = subscribeAll(
          [
            source.subscribe,
            expansions.subscribe,
            core.preferences.subscribePreferences,
            i18n.subscribe,
            every(60_000),
          ],
          () => {
            load();
            onChange();
          },
        );
        load();
        return stop;
      },
    };
  }

  /** One read of a target that is on screen anyway, so its answers are here. */
  const patchOf = (params: FileParams) => {
    const source = reviewSource(core, params);
    const reading = source.read();
    const file = reading.files.find(({ path }) => path === params.file);
    return { source, reading, file, patch: source.readPatch(params.file) };
  };

  /** The lines the reader picked, as they are on screen. */
  const linesOf = (
    { from, to, ...params }: FileParams & { readonly from: DiffAnchor; readonly to: DiffAnchor },
    failure: typeof quoteFailure | typeof commentFailure,
  ) => {
    const { file, patch } = patchOf(params);
    const quote =
      file === undefined || patch.patch === null
        ? null
        : documentExcerpt(
            buildDiffDocument(
              patch.patch,
              documentOptions(file, expansions.get(patch.revision), hidesWhitespace()),
            ),
            from,
            to,
          );
    if (quote === null) throw failure("unavailable", words()("line.chat.gone"));
    return { quote, label: linesLabel(from, to) };
  };

  return implementFeature(reviewContract, {
    topics: {
      changes: (target) => changesTopic(core, target),
      file: fileTopic,
    },
    commands: {
      refresh: async (target) => {
        await reviewSource(core, target).refresh();
        return {};
      },
      retryFile: async (params) => {
        const { source, reading } = patchOf(params);
        if (reading.saved || reading.phase === "failed") await source.refresh();
        else source.loadPatch(params.file, true);
        return {};
      },
      expand: async ({ gap, ...params }) => {
        const t = words();
        const { reading, patch } = patchOf(params);
        if (patch.patch === null || reading.cwd === null) {
          throw expandFailure("unavailable", t("file.expandFailed"));
        }
        const known = expansions.get(patch.revision);
        let lines = known?.source;
        if (lines === undefined) {
          try {
            const { contents } = await services
              .requireApi(EnvironmentId.make(params.environmentId))
              .projects.readFile({ cwd: reading.cwd, relativePath: params.file });
            lines = sourceLines(contents);
          } catch (error) {
            throw expandFailure("unavailable", t("file.expandFailed"), error);
          }
          if (!sourceFits(patch.patch, lines)) {
            throw expandFailure("unavailable", t("file.expandChanged"));
          }
        }
        const gaps = new Set(expansions.get(patch.revision)?.gaps);
        expansions.set(patch.revision, { source: lines, gaps: gaps.add(gap) });
        return {};
      },
      patch: (params) => {
        const { patch } = patchOf(params);
        if (patch.patch === null) {
          throw patchFailure("unavailable", words()("file.failedTitle"));
        }
        const name = params.file.slice(params.file.lastIndexOf("/") + 1);
        return { fileName: `${name}.patch`, text: patch.patch };
      },
      quote: (lines) => {
        const { quote, label } = linesOf(lines, quoteFailure);
        const name = lines.file.slice(lines.file.lastIndexOf("/") + 1);
        return { label: `${name} · ${label}`, ...quote };
      },
      comment: ({ body, ...lines }) => {
        const { quote, label } = linesOf(lines, commentFailure);
        const { environmentId, threadId } = lines;
        const text = chatComment({ path: lines.file, label, quote, body });
        const put = (chat: Parameters<typeof scopedThreadKey>[0]) =>
          drafts.replaceText(scopedThreadKey(chat), (current) => appended(current, text));
        if (threadId !== null) {
          put(scopeThreadRef(EnvironmentId.make(environmentId), ThreadId.make(threadId)));
          return { newChatFormId: null };
        }
        const workspace = JSON.stringify([environmentId, lines.projectId, lines.worktreeId]);
        const known = newChats.get(workspace);
        // One that was sent or emptied is over: the next comment starts another.
        const isOpen =
          known !== undefined && drafts.read(scopedThreadKey(unstartedChatRef(known))).text !== "";
        const newChatFormId = isOpen ? known : newId();
        newChats.set(workspace, newChatFormId);
        put(unstartedChatRef(newChatFormId));
        return { newChatFormId };
      },
      setHidesWhitespace: ({ hides }) => {
        core.preferences.updatePreferences({ diffHidesWhitespace: hides });
        return {};
      },
      setWrapsLines: ({ wraps }) => {
        core.preferences.updatePreferences({ codeWordBreak: wraps });
        return {};
      },
    },
  });
}
