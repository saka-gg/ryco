import type {
  OrchestrationTurnDiffFile,
  OrchestrationTurnDiffFileView,
  OrchestrationTurnDiffFileViewRequest,
} from "@ryco/contracts";
import { readGitPatchFiles, type GitPatchFile } from "@ryco/shared/gitPatchFiles";

/**
 * A turn diff read file by file (D6). `CheckpointDiffQuery` imports it on the
 * first file view: the server's boot chunks have a size budget
 * (`serverBundleBoundaries.test.ts`).
 */

/** Patches split per file, for the few diffs being read file by file right now. */
const SPLIT_PATCH_CACHE_MAX_ENTRIES = 4;

function splitPatch(
  cache: Map<string, unknown>,
  cacheKey: string,
  diff: string,
): ReadonlyArray<GitPatchFile> {
  const cached = cache.get(cacheKey) as ReadonlyArray<GitPatchFile> | undefined;
  cache.delete(cacheKey);
  const files = cached ?? readGitPatchFiles(diff);
  cache.set(cacheKey, files);
  for (const oldest of cache.keys()) {
    if (cache.size <= SPLIT_PATCH_CACHE_MAX_ENTRIES) break;
    cache.delete(oldest);
  }
  return files;
}

/** The file view a client asked for, from the patch split per file. */
export function answerFileView(
  cache: Map<string, unknown>,
  cacheKey: string,
  diff: string,
  request: OrchestrationTurnDiffFileViewRequest,
  commits: { readonly fromCommitOid: string; readonly toCommitOid: string },
): OrchestrationTurnDiffFileView {
  if (request.kind === "index") {
    const all = splitPatch(cache, cacheKey, diff);
    // A paged request names its `limit`; one without it is an older client's, which reads the whole list.
    const limit = request.limit;
    const start = limit === undefined ? 0 : Math.min(request.offset ?? 0, all.length);
    const end = limit === undefined ? all.length : Math.min(start + limit, all.length);
    const files: Array<OrchestrationTurnDiffFile> = [];
    for (let index = start; index < end; index += 1) {
      const file = all[index];
      if (file === undefined) break;
      files.push({
        index,
        path: file.path,
        ...(file.previousPath !== null ? { previousPath: file.previousPath } : {}),
        status: file.status,
        ...(file.binary ? { binary: true } : {}),
        additions: file.additions,
        deletions: file.deletions,
        patchChars: file.patch.length,
      });
    }
    return { ...commits, files, ...(limit === undefined ? {} : { fileCount: all.length }) };
  }
  const files = splitPatch(cache, cacheKey, diff);
  const patches: Array<{ index: number; patch: string }> = [];
  for (const index of new Set(request.indices)) {
    const file = files[index];
    if (file) patches.push({ index, patch: file.patch });
  }
  return { ...commits, patches };
}
