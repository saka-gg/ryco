/**
 * CheckpointStore - Repository interface for filesystem-backed workspace checkpoints.
 *
 * Owns hidden Git-ref checkpoint capture/restore and diff computation for a
 * workspace thread timeline. It does not store user-facing checkpoint metadata
 * and does not coordinate provider conversation rollback.
 *
 * Uses Effect `Context.Service` for dependency injection and exposes typed
 * domain errors for checkpoint storage operations.
 *
 * @module CheckpointStore
 */
import { Context } from "effect";
import type { Effect } from "effect";

import type { CheckpointStoreError } from "../Errors.ts";
import { CheckpointRef } from "@ryco/contracts";

export interface CaptureCheckpointInput {
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
}

export interface RestoreCheckpointInput {
  readonly cwd: string;
  readonly checkpointRef: CheckpointRef;
  readonly fallbackToHead?: boolean;
}

export interface DiffCheckpointsInput {
  readonly cwd: string;
  readonly fromCheckpointRef: CheckpointRef;
  readonly toCheckpointRef: CheckpointRef;
  readonly fallbackFromToHead?: boolean;
  readonly ignoreWhitespace: boolean;
}

export interface ResolveCheckpointCommitsInput {
  readonly cwd: string;
  readonly checkpointRefs: ReadonlyArray<CheckpointRef>;
}

export interface DiffCheckpointCommitsInput {
  readonly cwd: string;
  readonly fromCommitOid: string;
  readonly toCommitOid: string;
  readonly ignoreWhitespace: boolean;
}

export interface SameCheckpointTreeInput {
  readonly cwd: string;
  readonly leftRef: CheckpointRef;
  readonly rightRef: CheckpointRef;
}

export interface DeleteCheckpointRefsInput {
  readonly cwd: string;
  readonly checkpointRefs: ReadonlyArray<CheckpointRef>;
}

export interface ResolveCommitInput {
  readonly cwd: string;
  /** A ref, branch, tag or commit expression. Refused (null) when it looks like an option. */
  readonly ref: string;
}

export interface PinRefInput {
  readonly cwd: string;
  /** A Ryco-owned hidden ref, e.g. a fork pin ref. Overwritten when it exists. */
  readonly ref: CheckpointRef;
  /** A full commit id, as returned by `resolveCommit`. */
  readonly commit: string;
}

/**
 * CheckpointStoreShape - Service API for checkpoint capture/restore and diff access.
 */
export interface CheckpointStoreShape {
  /**
   * Check whether cwd is inside a Git worktree.
   */
  readonly isGitRepository: (cwd: string) => Effect.Effect<boolean, CheckpointStoreError>;

  /**
   * Notes a checkout Ryco has just created at HEAD that nothing has written into since (no setup
   * script ran there): its next capture records HEAD's tree without reading the working tree,
   * which a fresh checkout's index makes slow (every file is as new as the index). One capture
   * uses the note; it lapses after two minutes.
   */
  readonly noteFreshCheckout: (cwd: string) => Effect.Effect<void>;

  /**
   * Capture a checkpoint commit and store it at the provided checkpoint ref.
   *
   * Uses an isolated temporary Git index and writes a hidden ref.
   */
  readonly captureCheckpoint: (
    input: CaptureCheckpointInput,
  ) => Effect.Effect<void, CheckpointStoreError>;

  /**
   * Check whether the repository at cwd has a `HEAD` commit (false on an empty repository).
   */
  readonly hasHeadCommit: (cwd: string) => Effect.Effect<boolean, CheckpointStoreError>;

  /**
   * Check whether a checkpoint ref exists.
   */
  readonly hasCheckpointRef: (
    input: Omit<RestoreCheckpointInput, "fallbackToHead">,
  ) => Effect.Effect<boolean, CheckpointStoreError>;

  /**
   * Restore workspace/staging state to a checkpoint.
   *
   * Optionally falls back to current `HEAD` when the checkpoint ref is missing.
   */
  readonly restoreCheckpoint: (
    input: RestoreCheckpointInput,
  ) => Effect.Effect<boolean, CheckpointStoreError>;

  /**
   * Resolve checkpoint refs to their commit OIDs with one Git process, in input
   * order; `null` marks a ref that does not resolve to a commit.
   */
  readonly resolveCheckpointCommits: (
    input: ResolveCheckpointCommitsInput,
  ) => Effect.Effect<ReadonlyArray<string | null>, CheckpointStoreError>;

  /**
   * Whether two checkpoint refs hold the same files (the same tree), with one Git
   * process; false when either does not resolve.
   */
  readonly sameCheckpointTree: (
    input: SameCheckpointTreeInput,
  ) => Effect.Effect<boolean, CheckpointStoreError>;

  /**
   * Compute patch diff between two checkpoint refs.
   *
   * Can optionally treat missing "from" ref as `HEAD`.
   */
  readonly diffCheckpoints: (
    input: DiffCheckpointsInput,
  ) => Effect.Effect<string, CheckpointStoreError>;

  /**
   * Compute patch diff between two already-resolved checkpoint commits.
   */
  readonly diffCheckpointCommits: (
    input: DiffCheckpointCommitsInput,
  ) => Effect.Effect<string, CheckpointStoreError>;

  /**
   * Delete the provided checkpoint refs.
   *
   * Best-effort delete: missing refs are tolerated.
   */
  readonly deleteCheckpointRefs: (
    input: DeleteCheckpointRefsInput,
  ) => Effect.Effect<void, CheckpointStoreError>;

  /**
   * Resolve a ref to the full id of the commit it names, or null when it does not resolve.
   *
   * Refs are mutable (a revert deletes and reuses checkpoint refs), so callers that act later
   * resolve once and keep the commit id.
   */
  readonly resolveCommit: (
    input: ResolveCommitInput,
  ) => Effect.Effect<string | null, CheckpointStoreError>;

  /**
   * Point a Ryco-owned hidden ref at a commit, so Git keeps the commit while the ref exists.
   * Delete it with `deleteCheckpointRefs`.
   */
  readonly pinRef: (input: PinRefInput) => Effect.Effect<void, CheckpointStoreError>;
}

/**
 * CheckpointStore - Service tag for checkpoint persistence and restore operations.
 */
export class CheckpointStore extends Context.Service<CheckpointStore, CheckpointStoreShape>()(
  "ryco/checkpointing/Services/CheckpointStore",
) {}
