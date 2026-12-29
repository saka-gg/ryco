import { appAtomRegistry, createCheckpointDiffStore } from "@ryco/client-runtime/rpc";
import type { CheckpointDiffInput } from "@ryco/client-runtime/rpc";
import { checkpointDiffCacheKey } from "@ryco/client-runtime/rpc";
import {
  createCheckpointDiffFilePatches,
  readCheckpointDiffFileIndex,
} from "@ryco/client-runtime/rpc/checkpointDiffFiles";
import { inferCheckpointTurnCountByTurnId } from "@ryco/client-runtime/state/session";
import type { TurnDiffSummary } from "@ryco/client-runtime/state/threads";
import {
  checkpointChangedFileCount,
  isMeaningfulCheckpointFile,
} from "@ryco/shared/checkpointFiles";
import { readGitPatchFiles, type GitPatchFileStatus } from "@ryco/shared/gitPatchFiles";

import { derived, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { checkouts, isReachable } from "../sourceControl/checkouts.ts";
import { createThreadReader } from "../thread/reader.ts";
import { threadServices } from "../thread/services.ts";

/** What a screen names: a chat, or a project's workspace, and which part of its changes. */
export interface ReviewTarget {
  readonly environmentId: string;
  readonly threadId: string | null;
  readonly projectId: string | null;
  readonly worktreeId: string | null;
  readonly scope: string;
}

export interface ReviewFile {
  readonly path: string;
  readonly previousPath: string | null;
  readonly status: GitPatchFileStatus;
  readonly binary: boolean;
  readonly additions: number | null;
  readonly deletions: number | null;
  readonly patchChars: number;
}

export interface ReviewScope {
  readonly id: string;
  readonly kind: "chat" | "turn" | "staged" | "unstaged";
  /** The turn's number; 0 for the others. */
  readonly number: number;
  readonly fileCount: number | null;
  readonly completedAt: string | null;
}

export interface ReviewReading {
  /** `missing`: this phone does not know the chat or the workspace. */
  readonly phase: "missing" | "loading" | "ready" | "failed";
  readonly machineLabel: string;
  readonly connected: boolean;
  readonly error: string | null;
  readonly scopes: ReadonlyArray<ReviewScope>;
  readonly scope: ReviewScope | null;
  readonly files: ReadonlyArray<ReviewFile>;
  /** When a workspace's changes were read, for once its machine is away. */
  readonly checkedAt: number | null;
  /** The files come from the saved chat: their patches are not here. */
  readonly saved: boolean;
  /** Where the files are, to read one whole. */
  readonly cwd: string | null;
}

export interface PatchReading {
  readonly patch: string | null;
  readonly error: string | null;
  /** Changes with the patch's content. */
  readonly revision: string;
}

/** One kind of thing that changed files. */
export interface ReviewSource {
  readonly read: () => ReviewReading;
  readonly readPatch: (path: string) => PatchReading;
  /** Loads it unless it is here, on its way or failed; `again` also after a failure. */
  readonly loadPatch: (path: string, again?: boolean) => void;
  readonly refresh: () => Promise<void>;
  readonly subscribe: (onChange: () => void) => () => void;
}

const NO_PATCH: PatchReading = { patch: null, error: null, revision: "" };
/** Diffs nobody looks at any more, kept for a quick way back; bounded as in the Expo app. */
const MAX_INACTIVE_DIFFS = 4;
const MAX_RETAINED_CHARS = 4 * 1024 * 1024;

function createDiffs(core: PhoneCore) {
  const services = threadServices(core);
  const resolveOrchestrationApi = (environmentId: Parameters<typeof services.requireApi>[0]) =>
    services.requireApi(environmentId).orchestration;
  return {
    store: createCheckpointDiffStore({
      resolveOrchestrationApi,
      maxInactiveEntries: MAX_INACTIVE_DIFFS,
      maxInactiveChars: MAX_RETAINED_CHARS,
    }),
    patches: createCheckpointDiffFilePatches({
      resolveOrchestrationApi,
      maxRetainedChars: MAX_RETAINED_CHARS,
    }),
    /** The checkpoints each chat had when its diffs were read: other ones make them stale. */
    checkpoints: new Map<string, string>(),
  };
}

const diffsOf = new WeakMap<PhoneCore, ReturnType<typeof createDiffs>>();
function diffs(core: PhoneCore) {
  const known = diffsOf.get(core);
  if (known !== undefined) return known;
  const created = createDiffs(core);
  diffsOf.set(core, created);
  return created;
}

interface Turn {
  readonly count: number;
  readonly summary: TurnDiffSummary;
}

/** The turns with a checkpoint, newest first. */
function turnsOf(summaries: ReadonlyArray<TurnDiffSummary>): ReadonlyArray<Turn> {
  const inferred = inferCheckpointTurnCountByTurnId([...summaries]);
  return summaries
    .flatMap((summary) => {
      const count = summary.checkpointTurnCount ?? inferred[summary.turnId];
      return count === undefined || count < 1 ? [] : [{ count, summary }];
    })
    .toSorted((left, right) => right.count - left.count);
}

const meaningful = (files: TurnDiffSummary["files"]) =>
  files.filter((file) =>
    isMeaningfulCheckpointFile({
      path: file.path,
      kind: file.kind ?? "modified",
      additions: file.additions ?? 0,
      deletions: file.deletions ?? 0,
    }),
  );

const statusOf = (kind: string | undefined): GitPatchFileStatus =>
  kind === "added" || kind === "deleted" || kind === "renamed" ? kind : "modified";

/** What the saved chat itself knows of the files, for a machine that is away. */
export function savedFiles(
  turns: ReadonlyArray<Turn>,
  scope: ReviewScope,
): ReadonlyArray<ReviewFile> {
  const own = scope.kind === "turn" ? turns.filter(({ count }) => count === scope.number) : turns;
  const files = new Map<string, ReviewFile>();
  // Several turns may have changed one file; how much in all is not their sum.
  for (const { summary } of own) {
    for (const file of meaningful(summary.files)) {
      if (files.has(file.path)) continue;
      const exact = scope.kind === "turn";
      files.set(file.path, {
        path: file.path,
        previousPath: null,
        status: exact ? statusOf(file.kind) : "modified",
        binary: false,
        additions: exact ? (file.additions ?? null) : null,
        deletions: exact ? (file.deletions ?? null) : null,
        patchChars: 0,
      });
    }
  }
  return [...files.values()].toSorted((left, right) => (left.path < right.path ? -1 : 1));
}

function chatSource(core: PhoneCore, target: ReviewTarget & { readonly threadId: string }) {
  const services = threadServices(core);
  const { store, patches, checkpoints } = diffs(core);
  const reader = createThreadReader(services, target);
  let watched: { readonly key: string; readonly release: () => void } | null = null;

  const scopesOf = derived(
    ({ summaries }: { readonly summaries: ReadonlyArray<TurnDiffSummary> }) => {
      const turns = turnsOf(summaries);
      const changed = turns.filter(({ summary }) => checkpointChangedFileCount(summary) > 0);
      const scopes: ReviewScope[] = [
        { id: "all", kind: "chat", number: 0, fileCount: null, completedAt: null },
        ...changed.map(({ count, summary }) => ({
          id: String(count),
          kind: "turn" as const,
          number: count,
          fileCount: checkpointChangedFileCount(summary),
          completedAt: summary.completedAt,
        })),
      ];
      const scope = scopes.find(({ id }) => id === target.scope) ?? scopes[0]!;
      return { turns, scopes, scope, saved: savedFiles(turns, scope) };
    },
  );
  const indexOf = derived(
    ({ data }: { readonly data: Parameters<typeof readCheckpointDiffFileIndex>[0] }) => {
      const index = readCheckpointDiffFileIndex(data);
      const files = index.files.map((file): ReviewFile => ({
        path: file.path,
        previousPath: file.previousPath ?? null,
        status: file.status,
        binary: file.binary === true,
        additions: file.additions,
        deletions: file.deletions,
        patchChars: file.patchChars,
      }));
      return {
        index,
        files,
        indexByPath: new Map(index.files.map((file) => [file.path, file.index])),
      };
    },
  );

  const view = () => {
    const { chrome, project, worktree, environment, availability } = reader.read();
    const connected = isReachable(services.readApi(reader.environmentId), environment ?? null);
    const parts = chrome ? scopesOf({ summaries: chrome.turnDiffSummaries }) : null;
    const last = parts?.turns[0]?.count ?? 0;
    const input: CheckpointDiffInput | null =
      parts === null || last === 0
        ? null
        : {
            environmentId: reader.environmentId,
            threadId: reader.threadId,
            fromTurnCount: parts.scope.kind === "turn" ? parts.scope.number - 1 : 0,
            toTurnCount: parts.scope.kind === "turn" ? parts.scope.number : last,
            ignoreWhitespace: false,
            cacheSlot: parts.scope.kind === "turn" ? null : "conversation",
            fileIndex: true,
          };
    const state =
      input === null
        ? null
        : appAtomRegistry.get(store.checkpointDiffStateAtom(checkpointDiffCacheKey(input)));
    return {
      parts,
      input,
      connected,
      availability,
      machineLabel: environment?.label ?? "",
      cwd: worktree?.worktreePath ?? project?.cwd ?? null,
      summaries: chrome?.turnDiffSummaries,
      data: state?.data ? indexOf({ data: state.data }) : null,
      error: state?.error?.message ?? null,
    };
  };

  /** Follows the diff the chat has now; a revert or a repeated turn makes a read one stale. */
  const sync = () => {
    const { input, connected, summaries } = view();
    if (summaries !== undefined) {
      const now = JSON.stringify(
        summaries.map(({ turnId, checkpointRef }) => [turnId, checkpointRef]),
      );
      const before = checkpoints.get(reader.key);
      checkpoints.set(reader.key, now);
      if (before !== undefined && before !== now) store.invalidateCheckpointDiff(reader.threadId);
    }
    const key = input !== null && connected ? checkpointDiffCacheKey(input) : null;
    if (key === (watched?.key ?? null)) return;
    watched?.release();
    watched = null;
    if (key === null || input === null) return;
    const release = store.watchCheckpointDiff(input);
    watched = { key, release };
  };

  const patchKey = (path: string) => {
    const { input, data } = view();
    const index = data?.indexByPath.get(path);
    return input === null || !data || index === undefined
      ? null
      : { input, data, index, key: patches.filePatchKey(input, data.index, index) };
  };

  const source: ReviewSource = {
    read: () => {
      const { parts, input, connected, availability, machineLabel, cwd, data, error } = view();
      const common = { machineLabel, connected, cwd, error, checkedAt: null };
      if (parts === null) {
        const phase = availability === "missing" ? "missing" : "loading";
        return { ...common, phase, scopes: [], scope: null, files: [], saved: true };
      }
      const { scopes, scope, saved } = parts;
      if (data !== null) {
        return { ...common, phase: "ready", scopes, scope, files: data.files, saved: false };
      }
      // Without a checkpoint there is nothing to read.
      const phase =
        input === null ? "ready" : error !== null ? "failed" : connected ? "loading" : "ready";
      return { ...common, phase, scopes, scope, files: saved, saved: true };
    },
    readPatch: (path) => {
      const at = patchKey(path);
      if (at === null) return NO_PATCH;
      const { patch, error } = patches.readFilePatch(at.key);
      return { patch, error, revision: at.key };
    },
    loadPatch: (path, again = false) => {
      const at = patchKey(path);
      if (at === null) return;
      if (!again && patches.readFilePatch(at.key).error !== null) return;
      patches.loadFilePatch(at.input, at.data.index, at.index);
    },
    refresh: async () => {
      const { input, connected } = view();
      if (input === null || !connected) return;
      const atom = store.checkpointDiffStateAtom(checkpointDiffCacheKey(input));
      store.invalidateCheckpointDiff(reader.threadId);
      await settled(
        () => !appAtomRegistry.get(atom).isLoading,
        (listener) => appAtomRegistry.subscribe(atom, listener),
      );
    },
    subscribe: (onChange) => {
      const release = reader.retain(false);
      let stopDiff: (() => void) | null = null;
      let diffKey: string | null = null;
      const changed = () => {
        sync();
        if (diffKey !== (watched?.key ?? null)) {
          stopDiff?.();
          diffKey = watched?.key ?? null;
          stopDiff =
            diffKey === null
              ? null
              : appAtomRegistry.subscribe(store.checkpointDiffStateAtom(diffKey), onChange);
        }
        onChange();
      };
      const stop = subscribeAll(
        [
          reader.subscribe,
          (listener) => services.supervisor.subscribe(listener),
          patches.subscribe,
        ],
        changed,
      );
      changed();
      return () => {
        stop();
        stopDiff?.();
        watched?.release();
        watched = null;
        release();
      };
    },
  };
  return source;
}

/** Until `isDone`, or for as long as a person watches a refresh turn. */
function settled(
  isDone: () => boolean,
  subscribe: (listener: () => void) => () => void,
): Promise<void> {
  if (isDone()) return Promise.resolve();
  return new Promise((resolve) => {
    let stop: (() => void) | null = null;
    const timer = setTimeout(end, 15_000);
    function end() {
      clearTimeout(timer);
      stop?.();
      resolve();
    }
    stop = subscribe(() => {
      if (isDone()) end();
    });
  });
}

function checkoutSource(core: PhoneCore, target: ReviewTarget & { readonly projectId: string }) {
  const shared = checkouts(core);
  const sideOf = derived(({ patch }: { readonly patch: string }) => {
    const files = readGitPatchFiles(patch);
    return {
      patches: new Map(files.map((file) => [file.path, file.patch])),
      files: files.map(({ patch: own, ...file }): ReviewFile => ({
        ...file,
        patchChars: own.length,
      })),
    };
  });
  const otherOf = derived(
    ({ patch }: { readonly patch: string }) => readGitPatchFiles(patch).length,
  );

  const view = () => {
    const checkout = shared.resolve(target);
    const { environmentId, cwd } = checkout;
    const reading = cwd === null ? null : shared.read({ environmentId, cwd });
    const changes = reading?.changes ?? null;
    const id: "staged" | "unstaged" =
      target.scope === "staged" || target.scope === "unstaged"
        ? target.scope
        : changes !== null && changes.unstaged.patch === "" && changes.staged.patch !== ""
          ? "staged"
          : "unstaged";
    const side = changes === null ? null : sideOf({ patch: changes[id].patch });
    const others =
      changes === null
        ? 0
        : otherOf({ patch: changes[id === "staged" ? "unstaged" : "staged"].patch });
    return { checkout, reading, changes, id, side, others };
  };

  const source: ReviewSource = {
    read: () => {
      const { checkout, reading, changes, id, side, others } = view();
      const scopeOf = (kind: "staged" | "unstaged"): ReviewScope => ({
        id: kind,
        kind,
        number: 0,
        fileCount: changes === null ? null : kind === id ? side!.files.length : others,
        completedAt: null,
      });
      const { connected, cwd, machineLabel } = checkout;
      return {
        phase:
          cwd === null
            ? "missing"
            : side !== null
              ? "ready"
              : (reading?.changesError ?? null) !== null || !connected
                ? "failed"
                : "loading",
        machineLabel,
        connected,
        error: reading?.changesError ?? null,
        checkedAt: reading?.changesCheckedAt ?? null,
        scopes: [scopeOf("unstaged"), scopeOf("staged")],
        scope: scopeOf(id),
        files: side?.files ?? [],
        saved: false,
        cwd,
      };
    },
    readPatch: (path) => {
      const { side, changes, id } = view();
      const patch = side?.patches.get(path) ?? null;
      return { patch, error: null, revision: `${id}:${changes?.revision ?? ""}:${path}` };
    },
    loadPatch: () => {},
    refresh: async () => {
      const { environmentId, cwd } = shared.resolve(target);
      await shared.refresh(target);
      if (cwd !== null) await shared.readChanges({ environmentId, cwd });
    },
    subscribe: (onChange) => shared.subscribe(target, { changes: true }, onChange),
  };
  return source;
}

export function reviewSource(core: PhoneCore, target: ReviewTarget): ReviewSource {
  const { threadId, projectId } = target;
  if (threadId !== null) return chatSource(core, { ...target, threadId });
  return checkoutSource(core, { ...target, projectId: projectId ?? "" });
}
