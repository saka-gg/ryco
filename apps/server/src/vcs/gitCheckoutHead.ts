/**
 * Reads a checkout's HEAD straight from disk, without spawning git.
 *
 * Supports the two layouts git creates for a working tree root: a `.git`
 * directory (main checkout) and a `.git` file pointing at the gitdir (linked
 * worktrees, submodules). Anything else — a folder below the root, a bare
 * repository, an unreadable layout — returns null so callers fall back to git.
 */
import { readFile, stat } from "node:fs/promises";
import path from "node:path";

import { Effect } from "effect";

export interface CheckoutHead {
  /** The checked-out branch's short name; null while HEAD is detached. */
  readonly branch: string | null;
  /** The repository's shared metadata directory (holds refs/remotes). */
  readonly commonDir: string;
  /** `origin/HEAD`'s branch, the primary remote's default; null when unknown. */
  readonly originDefaultBranch: string | null;
}

const readText = (filePath: string) => readFile(filePath, "utf8").catch(() => null);

async function resolveGitDir(checkoutRoot: string): Promise<string | null> {
  const dotGit = path.join(checkoutRoot, ".git");
  const pointer = await readText(dotGit);
  if (pointer !== null) {
    // `.git` is a file: `gitdir: <path>`, relative to the checkout.
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(pointer);
    return match?.[1] ? path.resolve(checkoutRoot, match[1]) : null;
  }
  // A directory reads as an error; it is the gitdir when it holds HEAD.
  return (await readText(path.join(dotGit, "HEAD"))) === null ? null : dotGit;
}

export function parseHeadFile(contents: string): { readonly branch: string | null } | null {
  const trimmed = contents.trim();
  const symbolic = /^ref:\s*refs\/heads\/(.+)$/.exec(trimmed);
  // Reftable repositories keep a placeholder HEAD file (`refs/heads/.invalid`)
  // and store the real HEAD in the reftable: only git can answer.
  if (symbolic?.[1] === ".invalid") return null;
  if (symbolic?.[1]) return { branch: symbolic[1] };
  // A detached HEAD holds an object id.
  return /^[0-9a-f]{40,64}$/i.test(trimmed) ? { branch: null } : null;
}

async function readCheckoutHeadAsync(checkoutRoot: string): Promise<CheckoutHead | null> {
  const gitDir = await resolveGitDir(checkoutRoot);
  if (gitDir === null) return null;
  const headContents = await readText(path.join(gitDir, "HEAD"));
  const head = headContents === null ? null : parseHeadFile(headContents);
  if (head === null) return null;
  const commonDirPointer = await readText(path.join(gitDir, "commondir"));
  const commonDir = commonDirPointer?.trim()
    ? path.resolve(gitDir, commonDirPointer.trim())
    : gitDir;
  // Symbolic refs are never packed, so origin/HEAD is always a loose file.
  const originHead = await readText(path.join(commonDir, "refs", "remotes", "origin", "HEAD"));
  const originDefaultBranch =
    /^ref:\s*refs\/remotes\/origin\/(.+)$/.exec(originHead?.trim() ?? "")?.[1] ?? null;
  return { branch: head.branch, commonDir, originDefaultBranch };
}

export const readCheckoutHead = (checkoutRoot: string): Effect.Effect<CheckoutHead | null> =>
  Effect.promise(() => readCheckoutHeadAsync(checkoutRoot).catch(() => null));

/** Checks after which a probe resolves the checkout's gitdir again (a moved or repaired `.git`). */
const BRANCH_PROBE_RESOLVE_EVERY = 120;

/**
 * A cheap repeated read of one checkout's branch, for polling: the gitdir is resolved once, then
 * each check is a `stat` of the checkout's `.git` and of HEAD, and HEAD is read only when its stat
 * changed (git replaces it through a lock file, so a new checkout means a new inode and mtime). A
 * `.git` that changed or went away resolves the gitdir again. Answers what
 * `readCheckoutHead(root)?.branch ?? null` answers; a layout it cannot follow this way (no
 * resolvable gitdir, a reftable placeholder) falls back to `readCheckoutHead` on every check.
 */
export function makeCheckoutBranchProbe(checkoutRoot: string): Effect.Effect<string | null> {
  const dotGit = path.join(checkoutRoot, ".git");
  let headPath: string | null = null;
  let dotGitKey: string | null = null;
  let checksSinceResolve = 0;
  let statKey: string | null = null;
  let branch: string | null = null;
  const fallback = async () => {
    statKey = null;
    return (await readCheckoutHeadAsync(checkoutRoot))?.branch ?? null;
  };
  const check = async (): Promise<string | null> => {
    const dotGitInfo = await stat(dotGit).catch(() => null);
    if (dotGitInfo === null) {
      headPath = null;
      return fallback();
    }
    const currentDotGitKey = `${dotGitInfo.ino}:${dotGitInfo.mtimeMs}:${dotGitInfo.size}`;
    if (currentDotGitKey !== dotGitKey) headPath = null;
    dotGitKey = currentDotGitKey;
    if (headPath === null || checksSinceResolve >= BRANCH_PROBE_RESOLVE_EVERY) {
      const gitDir = await resolveGitDir(checkoutRoot);
      checksSinceResolve = 0;
      const resolved = gitDir === null ? null : path.join(gitDir, "HEAD");
      if (resolved !== headPath) statKey = null;
      headPath = resolved;
      if (headPath === null) return fallback();
    }
    checksSinceResolve += 1;
    const info = await stat(headPath).catch(() => null);
    if (info === null) {
      headPath = null;
      return fallback();
    }
    const key = `${info.ino}:${info.mtimeMs}:${info.ctimeMs}:${info.size}`;
    if (key === statKey) return branch;
    const contents = await readText(headPath);
    const head = contents === null ? null : parseHeadFile(contents);
    if (head === null) return fallback();
    statKey = key;
    branch = head.branch;
    return branch;
  };
  return Effect.promise(() => check().catch(() => null));
}
