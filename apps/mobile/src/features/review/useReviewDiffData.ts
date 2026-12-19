import { useAtomValue } from "@effect/atom-react";
import { useEffect, useMemo, useState } from "react";
import {
  appendCheckpointDiffFileIndexPage,
  CheckpointDiffChangedError,
  nextCheckpointDiffFileIndexOffset,
  readCheckpointDiffFileIndex,
  type CheckpointDiffFileIndex,
  type CheckpointDiffFilePatchState,
} from "@ryco/client-runtime/rpc/checkpointDiffFiles";

import { inferCheckpointTurnCountByTurnId } from "@ryco/client-runtime/state/session";
import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import type { OrchestrationTurnDiffFile } from "@ryco/contracts/orchestration";
import type { TurnDiffSummary } from "@ryco/client-runtime/state/threads";

import {
  checkpointDiffCacheKey,
  checkpointDiffFilePatches,
  checkpointDiffStateAtom,
  watchCheckpointDiff,
  type CheckpointDiffInput,
  type CheckpointDiffState,
} from "../../rpc/checkpointDiffAtoms";

/** Files the Review list reads per request (`fileIndexPageSize`). */
export const REVIEW_FILE_INDEX_PAGE_SIZE = 200;

// §3-18: resolve the "review everything" turn range from the thread's
// turnDiffSummaries (superset of the old checkpoints). fromTurnCount 0 routes to
// getFullThreadDiff (§6); toTurnCount is the latest ready turn count.
export function buildFullThreadDiffInput(
  environmentId: EnvironmentId | null,
  threadId: ThreadId | null,
  summaries: ReadonlyArray<TurnDiffSummary>,
  ignoreWhitespace: boolean,
): CheckpointDiffInput {
  const inferred = inferCheckpointTurnCountByTurnId([...summaries]);
  const toTurnCount = summaries.reduce((max, summary) => {
    const turnCount = summary.checkpointTurnCount ?? inferred[summary.turnId] ?? 0;
    return Math.max(max, turnCount);
  }, 0);
  return {
    environmentId,
    threadId,
    fromTurnCount: 0,
    toTurnCount,
    ignoreWhitespace,
    // Every completed turn makes a new full-range key; the slot drops the
    // superseded patch once nothing shows it, instead of keeping one per turn.
    cacheSlot: "conversation",
    // The file list first, a page at a time; each file's patch loads when it is opened (D6).
    fileIndex: true,
    fileIndexPageSize: REVIEW_FILE_INDEX_PAGE_SIZE,
  };
}

// React binding over the §6 cache: retain the entry while mounted (ref-count) and
// read its atom state. RegistryContext is mounted at the app root.
export function useCheckpointDiff(input: CheckpointDiffInput): CheckpointDiffState {
  const key = checkpointDiffCacheKey(input);
  useEffect(
    () => watchCheckpointDiff(input),
    // Re-subscribe only when the cache key changes; `input` is captured.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [key],
  );
  return useAtomValue(checkpointDiffStateAtom(key));
}

/** The diff's file list, from a node that sends one or split from a whole diff. */
export function useCheckpointDiffFileIndex(
  state: CheckpointDiffState,
): CheckpointDiffFileIndex | null {
  const data = state.data;
  return useMemo(() => (data ? readCheckpointDiffFileIndex(data) : null), [data]);
}

/** One file's patch, loaded once the file is opened and kept by its commit pair. */
export function useCheckpointDiffFilePatch(
  input: CheckpointDiffInput,
  index: CheckpointDiffFileIndex,
  file: number,
  open: boolean,
): CheckpointDiffFilePatchState {
  const key = checkpointDiffFilePatches.filePatchKey(input, index, file);
  // Loading is idempotent (a held or loading patch is left alone), so a new
  // `input` object for the same diff only re-checks.
  useEffect(() => {
    if (open) checkpointDiffFilePatches.loadFilePatch(input, index, file);
  }, [input, index, file, open]);
  return useAtomValue(checkpointDiffFilePatches.filePatchAtom(key));
}

export interface CheckpointDiffFileListState {
  /** The files held so far, in diff order. */
  readonly files: ReadonlyArray<OrchestrationTurnDiffFile>;
  /** How many files the diff has. */
  readonly fileCount: number;
  readonly hasMore: boolean;
  readonly isLoadingMore: boolean;
  readonly error: string | null;
  readonly loadMore: () => void;
}

type FilePages = {
  readonly index: CheckpointDiffFileIndex | null;
  readonly files: ReadonlyArray<OrchestrationTurnDiffFile>;
  readonly next: number | null;
  readonly isLoadingMore: boolean;
  readonly error: string | null;
};

const pagesFor = (index: CheckpointDiffFileIndex | null): FilePages => ({
  index,
  files: index?.files ?? [],
  next: index ? nextCheckpointDiffFileIndexOffset(index.files, index.fileCount) : null,
  isLoadingMore: false,
  error: null,
});

/**
 * A diff's file list, a page at a time: the index's first page, then the next
 * one each time `loadMore` runs. Pages belong to the index they extend; once
 * the diff is read again (a new turn, a revert) a late page of the old one is
 * dropped and the list starts over from the new index.
 */
export function useCheckpointDiffFileList(
  input: CheckpointDiffInput,
  index: CheckpointDiffFileIndex | null,
): CheckpointDiffFileListState {
  const [stored, setStored] = useState<FilePages>(() => pagesFor(index));
  const pages = stored.index === index ? stored : pagesFor(index);
  const loadMore = () => {
    if (index === null || pages.next === null || pages.isLoadingMore) return;
    const offset = pages.next;
    setStored({ ...pages, isLoadingMore: true, error: null });
    checkpointDiffFilePatches
      .loadFileIndexPage(input, index, offset, REVIEW_FILE_INDEX_PAGE_SIZE)
      .then(
        (page) =>
          setStored((current) => {
            if (current.index !== index) return current;
            const merged = appendCheckpointDiffFileIndexPage(current.files, page, index.fileCount);
            return { index, ...merged, isLoadingMore: false, error: null };
          }),
        (error: unknown) =>
          setStored((current) =>
            current.index !== index
              ? current
              : {
                  ...current,
                  // A changed diff has no more pages to give; the screen reads the new one.
                  next: error instanceof CheckpointDiffChangedError ? null : current.next,
                  isLoadingMore: false,
                  error: error instanceof Error ? error.message : "Failed to load more files.",
                },
          ),
      );
  };
  return {
    files: pages.files,
    fileCount: index?.fileCount ?? 0,
    hasMore: pages.next !== null,
    isLoadingMore: pages.isLoadingMore,
    error: pages.error,
    loadMore,
  };
}
