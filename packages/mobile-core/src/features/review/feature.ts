import { i18n } from "@ryco/client-runtime/i18n";
import { mobileGitMessages } from "@ryco/client-runtime/i18n/messages/mobileGit";
import { EnvironmentId } from "@ryco/contracts/base-schemas";

import {
  failureOf,
  implementFeature,
  type Feature,
  type TopicSource,
  type TopicValue,
} from "../../bridge/implement.ts";
import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createOverlay } from "../thread/overlay.ts";
import { savedNotice } from "../sourceControl/feature.ts";
import { threadServices } from "../thread/services.ts";
import { reviewContract } from "./contract.ts";
import {
  buildDiffDocument,
  diffLanguage,
  MAX_DIFF_LINES,
  MAX_DIFF_PATCH_CHARS,
  sourceFits,
  sourceLines,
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

/** What is open in one diff: the file as it was read, and which hidden stretches show. */
interface Expansion {
  readonly source: ReadonlyArray<string>;
  readonly gaps: ReadonlySet<string>;
}

/** Each holds a whole file. */
const MAX_EXPANSIONS = 8;

/** The next file loads ahead unless it is a big one. */
const PRELOADED_PATCH_CHARS = 200_000;

const words = () => i18n.translator(i18n.getSnapshot(), mobileGitMessages);
type Words = ReturnType<typeof words>;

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

  const documentOf = (t: Words, file: ReviewFile, patch: PatchReading, open?: Expansion) => {
    const document = buildDiffDocument(patch.patch ?? "", {
      source: open?.source ?? null,
      ...(open ? { expanded: open.gaps } : {}),
      whole: file.status === "added" || file.status === "deleted",
      noNewline: t("file.noNewline"),
    });
    const { lineCount, sections, ...rest } = document;
    return {
      lineCount,
      value: {
        ...rest,
        revision: JSON.stringify([patch.revision, open ? [...open.gaps] : []]),
        language: diffLanguage(file.path),
        sections: sections.map(({ hidden, ...section }) => ({
          ...section,
          label:
            section.gap === null
              ? ""
              : hidden === null
                ? t("file.unchangedEnd")
                : t("file.unchanged", { count: hidden }),
        })),
      },
    };
  };

  function fileTopic(params: FileParams): TopicSource<FileTopic> {
    const source = reviewSource(core, params);
    const documents = derived(
      (input: {
        readonly t: Words;
        readonly file: ReviewFile;
        readonly patch: string;
        readonly revision: string;
        readonly open: Expansion | undefined;
      }) => {
        const { lineCount, value } = documentOf(
          input.t,
          input.file,
          { patch: input.patch, error: null, revision: input.revision },
          input.open,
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
      if (file.binary) {
        return { title: t("file.binaryTitle"), detail: t("file.binaryDetail"), retryLabel: null };
      }
      if (file.patchChars > MAX_DIFF_PATCH_CHARS) {
        return { title: t("file.largeTitle"), detail: t("file.largeUnread"), retryLabel: null };
      }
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
      if (lineCount === 0) {
        return { title: t("file.emptyTitle"), detail: t("file.emptyDetail"), retryLabel: null };
      }
      if (lineCount !== null && lineCount > MAX_DIFF_LINES) {
        const detail = t("file.largeDetail", { count: lineCount });
        return { title: t("file.largeTitle"), detail, retryLabel: null };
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
            labels: {
              previous: t("file.previous"),
              next: t("file.next"),
              wrap: t("file.wrap"),
              share: t("file.share"),
              shareFailed: t("file.shareFailed"),
              copyPath: t("file.copyPath"),
              copyLine: t("file.copyLine"),
              copyBlock: t("file.copyBlock"),
              more: t("file.more"),
              expandHint: t("file.expandHint"),
            },
          },
          lists: { diff: message === null && built !== null ? built.rows : [] },
        };
      },
      subscribe: (onChange) => {
        const stop = subscribeAll(
          [source.subscribe, expansions.subscribe, i18n.subscribe, every(60_000)],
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
      setWrapsLines: ({ wraps }) => {
        core.preferences.updatePreferences({ codeWordBreak: wraps });
        return {};
      },
    },
  });
}
