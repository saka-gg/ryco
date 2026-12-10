/**
 * Build a service on its first use instead of at boot.
 *
 * Node evaluates a module's whole static import graph before the server starts, so a feature's
 * implementation that is imported statically costs every boot, used or not
 * (serverBundleBoundaries.test.ts). A deferred layer provides the feature's tag with a thin
 * stand-in whose methods run against the real service, which `onFirstUse` builds once: the module
 * is loaded with `import()` and built with the services the layer captured.
 *
 * @module onFirstUse
 */
import { Effect, Exit, Fiber, type Scope } from "effect";

/**
 * The value `build` produces, built once on the first run of the returned effect.
 *
 * The build runs in a fiber of the scope the returned effect is made in (the deferred layer's), so
 * resources it acquires there live as long as the layer, concurrent first callers wait for the
 * same build, and a caller that goes away (a closed socket) leaves it running for the next one. A
 * failed (or interrupted) build is retried by the next caller. Closing the scope interrupts a build
 * still running, and the callers waiting for it: shutdown never waits for a load.
 */
export const onFirstUse = <A, E>(
  build: Effect.Effect<A, E>,
): Effect.Effect<Effect.Effect<A, E>, never, Scope.Scope> =>
  Effect.map(Effect.scope, (scope) => {
    let pending: Fiber.Fiber<A, E> | null = null;
    let built: { readonly value: A } | null = null;
    const run = build.pipe(
      Effect.onExit((exit) =>
        Effect.sync(() => {
          if (Exit.isSuccess(exit)) built = { value: exit.value };
          else pending = null;
        }),
      ),
    );
    // Claiming and starting the build is uninterruptible, so a caller interrupted right after
    // claiming it cannot leave later callers waiting for a build that never started. Callers join
    // the build's fiber, which ends even when it is interrupted before it runs.
    const start = Effect.uninterruptibleMask((restore) =>
      Effect.suspend(() => {
        if (pending !== null) return restore(Fiber.join(pending));
        return Effect.forkIn(run, scope).pipe(
          Effect.flatMap((fiber) => {
            pending = fiber;
            return restore(Fiber.join(fiber));
          }),
        );
      }),
    );
    return Effect.suspend(() => (built !== null ? Effect.succeed(built.value) : start));
  });
