/**
 * The git side of a workspace carried with a conversation ("Continue on another computer",
 * docs/thread-forks.md#continue-on-another-computer), on the target node.
 *
 * The client exported the source checkout (`projects.exportStart`) and uploaded its commits
 * bundle and changes patch here as project copy transfers. This module turns them into two
 * pinned commits of the target project's repository, before the fork is recorded:
 *
 * - `base`: the commit the source checkout is at. Fetched from the commits bundle when one came
 *   (its prerequisites are commits the target's own `origin` has; it fetches `origin` once when
 *   they are missing), else found in the repository or, after one fetch, on `origin`.
 * - `checkpoint`: `base` with the changes patch applied, built in a temporary index, so neither
 *   the project's index nor any checkout changes. The fork's existing worktree step lays it over
 *   the new worktree (`restoreCheckpoint`), which leaves the changes uncommitted there, exactly as
 *   a fork from a turn's checkpoint does.
 * - `staged`: `base` with the staged patch applied, built the same way: what the source's index
 *   held. The worktree step reads it into the new worktree's index after the checkpoint, so a
 *   staged change arrives staged (a file only staged included) and the rest unstaged.
 *
 * Nothing here touches a working tree, a branch or the source: a refusal leaves at most the two
 * pin refs, which the caller deletes. Every git call names its arguments after `--` where git
 * takes paths, and the bundle and patch go to git by path, never as text.
 *
 * Pure apart from the injected git runner and file system calls, so it is tested against real
 * repositories without the server's services.
 *
 * @module carriedWorkspace
 */
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { Data, Effect } from "effect";

/** One git call; a nonzero exit is returned, never failed (`allowNonZeroExit`). */
export interface CarriedWorkspaceGitCommand {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
}

export interface CarriedWorkspaceGitResult {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
}

/** Git could not run, or a step that cannot fail on valid input failed. Retryable. */
export class CarriedWorkspaceGitFailure extends Data.TaggedError("CarriedWorkspaceGitFailure")<{
  readonly message: string;
  readonly cause?: unknown;
}> {}

/** Fails only when git could not run at all (spawn, timeout). */
export type CarriedWorkspaceGit = (
  command: CarriedWorkspaceGitCommand,
) => Effect.Effect<CarriedWorkspaceGitResult, Error>;

/** Why the workspace cannot start a worktree here. Nothing was changed but pin refs. */
export class CarriedWorkspaceRefusal extends Data.TaggedError("CarriedWorkspaceRefusal")<{
  readonly reason: "base-unavailable" | "bundle-invalid" | "changes-unappliable";
  readonly message: string;
}> {}

export interface PrepareCarriedWorkspaceInput {
  readonly git: CarriedWorkspaceGit;
  /** The target project's folder (its workspace root), in its repository or at its top. */
  readonly repositoryRoot: string;
  /** The commit the source checkout is at. */
  readonly commit: string;
  /** The claimed `commits-bundle` file, or null when no commit was unpushed. */
  readonly bundlePath: string | null;
  /** The claimed `changes-patch` file, or null when the checkout had no changes. */
  readonly patchPath: string | null;
  /** The claimed `staged-patch` file, or null when nothing was staged (or it did not come). */
  readonly stagedPatchPath?: string | null;
  readonly pins: { readonly base: string; readonly checkpoint: string; readonly staged: string };
  /** Fetches the target's own `origin` (its remote and credentials). Best effort. */
  readonly fetchOrigin: () => Effect.Effect<void, Error>;
  /** The source machine's name, for the checkpoint commit's message. */
  readonly sourceLabel: string;
}

export interface PreparedCarriedWorkspace {
  readonly baseCommit: string;
  /** Null when no changes came. */
  readonly checkpointCommit: string | null;
  /** The index to restore over the checkpoint; null when nothing was staged. */
  readonly stagedCommit: string | null;
}

const LOCAL_TIMEOUT_MS = 5 * 60 * 1000;
/** Fixed author of the checkpoint commit: it never becomes a commit of the user's branch. */
const CHECKPOINT_IDENTITY: NodeJS.ProcessEnv = {
  GIT_AUTHOR_NAME: "Ryco",
  GIT_AUTHOR_EMAIL: "ryco@localhost",
  GIT_COMMITTER_NAME: "Ryco",
  GIT_COMMITTER_EMAIL: "ryco@localhost",
};

const detail = (result: CarriedWorkspaceGitResult) =>
  (result.stderr.trim() || result.stdout.trim() || `git exited with ${result.exitCode}`).slice(
    0,
    400,
  );

/**
 * Pins the carried base commit and, when changes came, the checkpoint built from them. Fails
 * with `CarriedWorkspaceRefusal` when the workspace cannot start here; any other failure is git
 * or the file system failing to run, which a retry can get past.
 */
export const prepareCarriedWorkspace = (input: PrepareCarriedWorkspaceInput) =>
  Effect.gen(function* () {
    const { git, commit } = input;
    // Every call runs at the repository's top level: `git apply` from a subfolder (a project
    // that is one folder of its repository) would skip the patch's paths outside it.
    const topLevel = yield* git({
      operation: "carriedWorkspace.topLevel",
      cwd: input.repositoryRoot,
      args: ["rev-parse", "--show-toplevel"],
      timeoutMs: LOCAL_TIMEOUT_MS,
    });
    if (topLevel.exitCode !== 0 || topLevel.stdout.trim().length === 0) {
      return yield* new CarriedWorkspaceGitFailure({
        message: `git rev-parse --show-toplevel failed: ${detail(topLevel)}`,
      });
    }
    const cwd = topLevel.stdout.trim();
    const run = (operation: string, args: ReadonlyArray<string>, env?: NodeJS.ProcessEnv) =>
      git({
        operation: `carriedWorkspace.${operation}`,
        cwd,
        args,
        ...(env === undefined ? {} : { env }),
        timeoutMs: LOCAL_TIMEOUT_MS,
      });
    const hasCommit = (oid: string) =>
      run("hasCommit", ["cat-file", "-e", `${oid}^{commit}`]).pipe(
        Effect.map((result) => result.exitCode === 0),
      );
    // One fetch of origin at most: the commits the bundle builds on, or the commit itself.
    let fetched = false;
    const fetchOriginOnce = Effect.suspend(() => {
      if (fetched) return Effect.void;
      fetched = true;
      return input
        .fetchOrigin()
        .pipe(
          Effect.catch((cause) =>
            Effect.logWarning("carried workspace: fetching origin failed", { cause }),
          ),
        );
    });

    if (input.bundlePath !== null) {
      const bundle = input.bundlePath;
      let verify = yield* run("verifyBundle", ["bundle", "verify", "--quiet", "--", bundle]);
      if (verify.exitCode !== 0) {
        yield* fetchOriginOnce;
        verify = yield* run("verifyBundle", ["bundle", "verify", "--quiet", "--", bundle]);
      }
      if (verify.exitCode !== 0) {
        return yield* new CarriedWorkspaceRefusal({
          reason: "base-unavailable",
          message: `This machine's copy of the repository lacks the commits the unpushed commits build on, even after fetching origin (${detail(verify)}). Check both machines use the same origin, then try again.`,
        });
      }
      const fetch = yield* run("fetchBundle", [
        "fetch",
        "--no-tags",
        "--no-write-fetch-head",
        "--",
        bundle,
        `+HEAD:${input.pins.base}`,
      ]);
      if (fetch.exitCode !== 0) {
        return yield* new CarriedWorkspaceRefusal({
          reason: "bundle-invalid",
          message: `The unpushed commits could not be read (${detail(fetch)}).`,
        });
      }
      const head = yield* run("resolveBundleHead", [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        `${input.pins.base}^{commit}`,
      ]);
      if (head.exitCode !== 0 || head.stdout.trim() !== commit) {
        return yield* new CarriedWorkspaceRefusal({
          reason: "bundle-invalid",
          message: `The unpushed commits do not end at ${commit.slice(0, 12)}, the commit the original checkout is at. Try again.`,
        });
      }
    } else if (!(yield* hasCommit(commit))) {
      yield* fetchOriginOnce;
      if (!(yield* hasCommit(commit))) {
        return yield* new CarriedWorkspaceRefusal({
          reason: "base-unavailable",
          message: `${commit.slice(0, 12)}, the commit the original checkout is at, is not on this machine or its origin. Check both machines use the same origin, then try again.`,
        });
      }
    }
    if (input.bundlePath === null) {
      // Kept while the fork is prepared; the fork's own planning pins the same ref again.
      const pinned = yield* run("pinBase", ["update-ref", input.pins.base, commit]);
      if (pinned.exitCode !== 0) {
        return yield* new CarriedWorkspaceGitFailure({
          message: `git update-ref failed: ${detail(pinned)}`,
        });
      }
    }
    if (input.patchPath === null) {
      return {
        baseCommit: commit,
        checkpointCommit: null,
        stagedCommit: null,
      } satisfies PreparedCarriedWorkspace;
    }

    /** `base` with a patch applied, in a temporary index; a pinned commit of its tree. */
    const commitWithPatch = (patchPath: string, message: string, pin: string, what: string) =>
      Effect.gen(function* () {
        const built = yield* Effect.acquireUseRelease(
          Effect.promise(() => mkdtemp(nodePath.join(tmpdir(), "ryco-carried-index-"))),
          (directory) => applyInTemporaryIndex(directory, patchPath, message, what),
          (directory) =>
            Effect.promise(() => rm(directory, { recursive: true, force: true })).pipe(
              Effect.ignore,
            ),
        );
        const pinned = yield* run("pinCheckpoint", ["update-ref", pin, built]);
        if (pinned.exitCode !== 0) {
          return yield* new CarriedWorkspaceGitFailure({
            message: `git update-ref failed: ${detail(pinned)}`,
          });
        }
        return built;
      });
    const applyInTemporaryIndex = (
      directory: string,
      patchPath: string,
      message: string,
      what: string,
    ) =>
      Effect.gen(function* () {
        const env: NodeJS.ProcessEnv = {
          GIT_INDEX_FILE: nodePath.join(directory, "index"),
          ...CHECKPOINT_IDENTITY,
        };
        const readTree = yield* run("readTree", ["read-tree", commit], env);
        if (readTree.exitCode !== 0) {
          return yield* new CarriedWorkspaceGitFailure({
            message: `git read-tree failed: ${detail(readTree)}`,
          });
        }
        // Index only (`--cached`): no working tree is read or written, and the index starts
        // at exactly the commit the patch was made against.
        const apply = yield* run(
          "applyChanges",
          ["apply", "--cached", "--binary", "--whitespace=nowarn", "--", patchPath],
          env,
        );
        if (apply.exitCode !== 0) {
          return yield* new CarriedWorkspaceRefusal({
            reason: "changes-unappliable",
            message: `${what} could not be laid over ${commit.slice(0, 12)} here (${detail(apply)}). Nothing was changed on either machine.`,
          });
        }
        const tree = yield* run("writeTree", ["write-tree"], env);
        if (tree.exitCode !== 0) {
          return yield* new CarriedWorkspaceGitFailure({
            message: `git write-tree failed: ${detail(tree)}`,
          });
        }
        const created = yield* run(
          "commitTree",
          ["commit-tree", tree.stdout.trim(), "-p", commit, "-m", message],
          env,
        );
        if (created.exitCode !== 0) {
          return yield* new CarriedWorkspaceGitFailure({
            message: `git commit-tree failed: ${detail(created)}`,
          });
        }
        return created.stdout.trim();
      });

    const checkpointCommit = yield* commitWithPatch(
      input.patchPath,
      `Uncommitted changes carried from ${input.sourceLabel}`,
      input.pins.checkpoint,
      "The uncommitted changes",
    );
    const stagedCommit =
      input.stagedPatchPath === null || input.stagedPatchPath === undefined
        ? null
        : yield* commitWithPatch(
            input.stagedPatchPath,
            `Staged changes carried from ${input.sourceLabel}`,
            input.pins.staged,
            "The staged changes",
          );
    return {
      baseCommit: commit,
      checkpointCommit,
      stagedCommit,
    } satisfies PreparedCarriedWorkspace;
  });

/**
 * The claim id of a carried fork's transfers: a UUID (v4 shaped, as claims require) derived from
 * the fork's key hash, so a retry of the same fork claims the same files again.
 */
export function carriedWorkspaceClaimId(keyHash: string): string {
  const hex = keyHash.padEnd(32, "0").slice(0, 32);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
