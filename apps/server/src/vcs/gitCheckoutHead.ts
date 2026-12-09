/**
 * Reads a checkout's HEAD straight from disk, without spawning git.
 *
 * Supports the two layouts git creates for a working tree root: a `.git`
 * directory (main checkout) and a `.git` file pointing at the gitdir (linked
 * worktrees, submodules). Anything else — a folder below the root, a bare
 * repository, an unreadable layout — returns null so callers fall back to git.
 */
import { readFile } from "node:fs/promises";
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

/** The checkout's gitdir and its HEAD file's contents; null when either cannot be read. */
async function readGitDirHead(
  checkoutRoot: string,
): Promise<{ readonly gitDir: string; readonly headContents: string } | null> {
  const dotGit = path.join(checkoutRoot, ".git");
  const pointer = await readText(dotGit);
  // `.git` is a file (`gitdir: <path>`, relative to the checkout) or, read as an error, a
  // directory: the gitdir when it holds HEAD.
  let gitDir = dotGit;
  if (pointer !== null) {
    const match = /^gitdir:\s*(.+?)\s*$/m.exec(pointer);
    if (!match?.[1]) return null;
    gitDir = path.resolve(checkoutRoot, match[1]);
  }
  const headContents = await readText(path.join(gitDir, "HEAD"));
  return headContents === null ? null : { gitDir, headContents };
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
  const found = await readGitDirHead(checkoutRoot);
  const head = found === null ? null : parseHeadFile(found.headContents);
  if (found === null || head === null) return null;
  const { gitDir } = found;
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

/**
 * Only the checked-out branch (null while detached), in two file reads: for a poll that watches
 * for a checkout switch and needs neither the common dir nor origin's default branch.
 */
export const readCheckoutBranch = (
  checkoutRoot: string,
): Effect.Effect<{ readonly branch: string | null } | null> =>
  Effect.promise(() =>
    readGitDirHead(checkoutRoot)
      .then((found) => (found === null ? null : parseHeadFile(found.headContents)))
      .catch(() => null),
  );

/**
 * The checkout's gitdir (the main checkout's `.git`, or a linked worktree's or submodule's own
 * gitdir), where its index lives; null when the layout needs git to answer, as for HEAD.
 */
export const readCheckoutGitDir = (checkoutRoot: string): Effect.Effect<string | null> =>
  Effect.promise(() =>
    readGitDirHead(checkoutRoot)
      .then((found) =>
        found === null || parseHeadFile(found.headContents) === null ? null : found.gitDir,
      )
      .catch(() => null),
  );
