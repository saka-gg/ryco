/**
 * The background jobs running for each new worktree, by canonical checkout path: the dependency
 * reuse (`worktreeDependencyReuse.ts`) and the index refresh (`worktreeIndexRefresh.ts`).
 * Creating a worktree starts them without waiting; the setup script waits for the dependency
 * reuse before its command runs (so `bun install` finds the tree in place), and removing the
 * worktree stops both first. Small on purpose: the setup runner and `removeWorktree` import it
 * without loading the reuse module.
 *
 * Process-wide like the destination locks: every connection's driver creates worktrees in the
 * same directories.
 *
 * @module vcs/worktreeBackgroundJobs
 */
import { Deferred, Effect, Fiber, Option } from "effect";

import { canonicalizeWorktreePath } from "../project/worktreeRoot.ts";

interface RunningJob {
  readonly settled: Deferred.Deferred<void>;
  fiber: Fiber.Fiber<unknown, unknown> | null;
}

const canonical = (worktreePath: string) =>
  Effect.promise(() => canonicalizeWorktreePath(worktreePath).catch(() => worktreePath));

/** One kind of job, at most one of it per checkout. */
const makeWorktreeJobs = () => {
  const running = new Map<string, RunningJob>();

  /**
   * Runs `job` detached for the checkout at `worktreePath` (already canonical). A job of this
   * kind already running there wins; the new one is not started.
   */
  const start = <E>(worktreePath: string, job: Effect.Effect<unknown, E>): Effect.Effect<void> =>
    Effect.gen(function* () {
      if (running.has(worktreePath)) return;
      const entry: RunningJob = { settled: yield* Deferred.make<void>(), fiber: null };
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

  /** Waits for the job running for this checkout, if any; `Option.none()` when there is none. */
  const pending = (worktreePath: string): Effect.Effect<Option.Option<Effect.Effect<void>>> =>
    canonical(worktreePath).pipe(
      Effect.map((key) => {
        const entry = running.get(key);
        return entry ? Option.some(Deferred.await(entry.settled)) : Option.none();
      }),
    );

  /**
   * Stops the job running for this checkout and waits until it has let go of the checkout.
   * Answers the checkout's canonical path when there was one.
   */
  const cancel = (worktreePath: string): Effect.Effect<Option.Option<string>> =>
    Effect.suspend(() => {
      // Nearly always: no job of this kind runs anywhere, so there is no path to resolve.
      if (running.size === 0) return Effect.succeedNone;
      return canonical(worktreePath).pipe(
        Effect.flatMap((key) => {
          const entry = running.get(key);
          if (!entry) return Effect.succeedNone;
          return (entry.fiber ? Fiber.interrupt(entry.fiber) : Effect.void).pipe(
            Effect.andThen(Deferred.await(entry.settled)),
            Effect.as(Option.some(key)),
          );
        }),
      );
    });

  return { start, pending, cancel };
};

const dependencyReuse = makeWorktreeJobs();
export const startWorktreeDependencyReuse = dependencyReuse.start;
export const pendingWorktreeDependencyReuse = dependencyReuse.pending;

const indexRefresh = makeWorktreeJobs();
export const startWorktreeIndexRefresh = indexRefresh.start;
export const pendingWorktreeIndexRefresh = indexRefresh.pending;
export const cancelWorktreeIndexRefresh = indexRefresh.cancel;

/** Stops every job of a checkout that is about to be removed. */
export const cancelWorktreeBackgroundJobs = (worktreePath: string): Effect.Effect<void> =>
  Effect.all([dependencyReuse.cancel(worktreePath), indexRefresh.cancel(worktreePath)], {
    concurrency: "unbounded",
    discard: true,
  });
