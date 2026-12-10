/**
 * Build a service on its first use instead of at boot.
 *
 * Node evaluates a module's whole static import graph before the server starts, so a feature's
 * implementation that is imported statically costs every boot, used or not
 * (serverBundleBoundaries.test.ts). A deferred layer provides the feature's tag with a thin
 * stand-in whose methods run against the real service, which `onFirstUse` builds once: the module
 * is loaded with `import()` and built with the services the layer captured. Concurrent first
 * callers wait for the same build, and a failed load or build is retried by the next caller.
 *
 * @module onFirstUse
 */
import { Effect } from "effect";
import * as Semaphore from "effect/Semaphore";

/**
 * The value `build` produces, built once on the first run of the returned effect. `build` must
 * not need a scope: a service that holds resources belongs in a layer of its own.
 */
export const onFirstUse = <A, E>(build: Effect.Effect<A, E>) =>
  Effect.map(Semaphore.make(1), (lock) => {
    let built: { readonly value: A } | null = null;
    const buildOnce = lock.withPermits(1)(
      Effect.suspend(() =>
        built !== null
          ? Effect.succeed(built.value)
          : build.pipe(
              Effect.tap((value) =>
                Effect.sync(() => {
                  built = { value };
                }),
              ),
            ),
      ),
    );
    return Effect.suspend(() => (built !== null ? Effect.succeed(built.value) : buildOnce));
  });
