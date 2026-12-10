/**
 * The dependency reuse running for each new worktree, by canonical checkout path (see
 * `worktreeDependencyReuse.ts`). Creating a worktree starts it without waiting; the setup script
 * waits for it before its command runs (so `bun install` finds the tree in place), and removing
 * the worktree stops it first. Small on purpose: the setup runner and `removeWorktree` import it
 * without loading the reuse module.
 *
 * Process-wide like the destination locks: every connection's driver creates worktrees in the
 * same directories.
 *
 * @module vcs/worktreeDependencyReuseRegistry
 */
import { Deferred, Effect, Fiber, Option } from "effect";

import { canonicalizeWorktreePath } from "../project/worktreeRoot.ts";

interface RunningReuse {
  readonly settled: Deferred.Deferred<void>;
  fiber: Fiber.Fiber<unknown, unknown> | null;
}

const running = new Map<string, RunningReuse>();

const canonical = (worktreePath: string) =>
  Effect.promise(() => canonicalizeWorktreePath(worktreePath).catch(() => worktreePath));

/**
 * Runs `job` detached for the checkout at `worktreePath` (already canonical). A reuse already
 * running there wins; the new one is not started.
 */
export const startWorktreeDependencyReuse = (
  worktreePath: string,
  job: Effect.Effect<unknown>,
): Effect.Effect<void> =>
  Effect.gen(function* () {
    if (running.has(worktreePath)) return;
    const entry: RunningReuse = { settled: yield* Deferred.make<void>(), fiber: null };
    // Registered before the fork, so a lookup right after this returns always finds it.
    running.set(worktreePath, entry);
    entry.fiber = yield* job.pipe(
      Effect.ignoreCause({ log: true }),
      Effect.ensuring(
        Effect.suspend(() => {
          if (running.get(worktreePath) === entry) running.delete(worktreePath);
          return Deferred.succeed(entry.settled, undefined);
        }),
      ),
      Effect.forkDetach,
    );
  });

/** Waits for the reuse running for this checkout, if any; `Option.none()` when there is none. */
export const pendingWorktreeDependencyReuse = (
  worktreePath: string,
): Effect.Effect<Option.Option<Effect.Effect<void>>> =>
  canonical(worktreePath).pipe(
    Effect.map((key) => {
      const entry = running.get(key);
      return entry ? Option.some(Deferred.await(entry.settled)) : Option.none();
    }),
  );

/** Stops the reuse running for this checkout and waits until it has let go of the checkout. */
export const cancelWorktreeDependencyReuse = (worktreePath: string): Effect.Effect<void> =>
  canonical(worktreePath).pipe(
    Effect.flatMap((key) => {
      const entry = running.get(key);
      if (!entry) return Effect.void;
      return (entry.fiber ? Fiber.interrupt(entry.fiber) : Effect.void).pipe(
        Effect.andThen(Deferred.await(entry.settled)),
      );
    }),
  );
