import type {
  OrchestrationCheckpointFile,
  OrchestrationCheckpointSummary,
} from "@ryco/contracts/orchestration";

/**
 * Whether a checkpoint file record is a change a person would review: a `modified` entry
 * with no added or deleted lines (a mode or whitespace-only change git still lists) is not.
 * Clients show only these files, and a deferred list counts only these.
 */
export function isMeaningfulCheckpointFile(file: OrchestrationCheckpointFile): boolean {
  return file.kind !== "modified" || file.additions > 0 || file.deletions > 0;
}

/**
 * The checkpoint without its file list, for a window or history page served
 * with `checkpointFiles: "summary"`: `filesDeferred.fileCount` says how many
 * files the list holds. A checkpoint already summarized is returned unchanged.
 */
export function deferCheckpointFiles(
  checkpoint: OrchestrationCheckpointSummary,
): OrchestrationCheckpointSummary {
  if (checkpoint.filesDeferred !== undefined) return checkpoint;
  let fileCount = 0;
  for (const file of checkpoint.files) if (isMeaningfulCheckpointFile(file)) fileCount += 1;
  return { ...checkpoint, files: [], filesDeferred: { fileCount } };
}

/**
 * How many changed files a checkpoint has, whether its list was sent or deferred.
 * Callers that hold a filtered list pass its length as `files`.
 */
export function checkpointChangedFileCount(checkpoint: {
  readonly files: ReadonlyArray<unknown>;
  readonly filesDeferred?: { readonly fileCount: number } | undefined;
}): number {
  return checkpoint.filesDeferred?.fileCount ?? checkpoint.files.length;
}
