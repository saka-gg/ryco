/**
 * Refreshes a new worktree's index once, so that every later status and checkpoint is cheap.
 *
 * Git trusts what the index recorded about a file only when the file is older than the index,
 * compared in whole seconds. `git worktree add` writes the files and the index within about a
 * second, so many entries stay in doubt ("racy") and each status hashes those files again: up to
 * 700 ms instead of 16 ms on a 12,000-file repository. Git settles it on the next status that may
 * write the index, but Ryco's never do (`READ_ONLY_GIT_ENV`), so the status on opening the thread
 * and the checkpoints of every turn paid it until the agent happened to run one of its own.
 *
 * The index must be rewritten in a later second than the checkout, so the refresh waits for that.
 * Never raise the index's timestamp instead: it would hide a same-size edit made in that second.
 *
 * `git status` hashes first and takes `index.lock` only to write (about 5 ms), and gives up
 * quietly when another command holds it. The other way around, a command that finds this one's
 * lock fails: the driver stops the refresh before it runs one that may write that index and has
 * it start over afterwards (`worktreeBackgroundJobs.ts`).
 *
 * @module vcs/worktreeIndexRefresh
 */
import { stat } from "node:fs/promises";
import nodePath from "node:path";

import { Effect } from "effect";

import { readCheckoutGitDir } from "./gitCheckoutHead.ts";
import type { GitVcsDriverShape } from "./GitVcsDriver.ts";

/** Past the full second, for a file system whose clock trails the system's by a tick. */
const SETTLE_MS = 20;

/** How long to wait until an index rewritten then is a second newer than the checkout's files. */
export const indexRefreshDelayMs = (indexMtimeMs: number, nowMs: number): number => {
  const nextSecondMs = (Math.floor(indexMtimeMs / 1_000) + 1) * 1_000;
  // An index from the future (another machine's clock) is not waited for longer than usual.
  return Math.min(1_000 + SETTLE_MS, Math.max(0, nextSecondMs + SETTLE_MS - nowMs));
};

export const refreshNewWorktreeIndex = (input: {
  readonly worktreePath: string;
  readonly execute: GitVcsDriverShape["execute"];
}) =>
  Effect.gen(function* () {
    const gitDir = yield* readCheckoutGitDir(input.worktreePath);
    if (gitDir === null) return;
    const index = yield* Effect.promise(() =>
      stat(nodePath.join(gitDir, "index")).catch(() => null),
    );
    if (index === null) return;
    yield* Effect.sleep(indexRefreshDelayMs(index.mtimeMs, Date.now()));
    // Tracked files only: neither untracked files nor submodules have entries to settle.
    yield* input.execute({
      operation: "GitVcsDriver.refreshNewWorktreeIndex",
      cwd: input.worktreePath,
      args: ["status", "--porcelain", "--untracked-files=no", "--ignore-submodules=all"],
      allowNonZeroExit: true,
      timeoutMs: 120_000,
      // Lists every changed file of a busy checkout; only the index it writes matters.
      maxOutputBytes: 64 * 1024,
      truncateOutputAtMaxBytes: true,
    });
  });
