import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber, Scope } from "effect";

import { onFirstUse } from "./onFirstUse.ts";

const settle = Effect.gen(function* () {
  for (let index = 0; index < 25; index += 1) yield* Effect.yieldNow;
});

/** A build that counts its runs and finishes when `gate` opens (the first `failures` fail). */
const countingBuild = (gate: Deferred.Deferred<void>, failures = 0) => {
  let runs = 0;
  const build = Effect.suspend(() => {
    runs += 1;
    const run = runs;
    return Deferred.await(gate).pipe(
      Effect.andThen(
        run <= failures ? Effect.fail(`failed ${run}`) : Effect.succeed(`built ${run}`),
      ),
    );
  });
  return { build, runs: () => runs };
};

describe("onFirstUse", () => {
  it.effect("builds nothing until the first use, then once for concurrent callers", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const gate = yield* Deferred.make<void>();
      const counter = countingBuild(gate);
      const service = yield* onFirstUse(counter.build).pipe(Scope.provide(scope));
      yield* settle;
      assert.strictEqual(counter.runs(), 0);

      const callers = yield* Effect.forkChild(
        Effect.all([service, service, service], { concurrency: "unbounded" }),
      );
      yield* settle;
      yield* Deferred.succeed(gate, undefined);
      assert.deepStrictEqual(yield* Fiber.join(callers), ["built 1", "built 1", "built 1"]);
      assert.strictEqual(yield* service, "built 1");
      assert.strictEqual(counter.runs(), 1);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("keeps a build going for the next caller when its first caller goes away", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const gate = yield* Deferred.make<void>();
      const counter = countingBuild(gate);
      const service = yield* onFirstUse(counter.build).pipe(Scope.provide(scope));

      const first = yield* Effect.forkChild(service);
      yield* settle;
      yield* Fiber.interrupt(first);
      const second = yield* Effect.forkChild(service);
      yield* Deferred.succeed(gate, undefined);
      assert.strictEqual(yield* Fiber.join(second), "built 1");
      assert.strictEqual(counter.runs(), 1);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("fails the callers of a failed build and builds again for the next one", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const gate = yield* Deferred.make<void>();
      yield* Deferred.succeed(gate, undefined);
      const counter = countingBuild(gate, 1);
      const service = yield* onFirstUse(counter.build).pipe(Scope.provide(scope));

      const failed = yield* Effect.exit(service);
      assert.deepStrictEqual(failed, Exit.fail("failed 1"));
      assert.strictEqual(yield* service, "built 2");
      assert.strictEqual(yield* service, "built 2");
      assert.strictEqual(counter.runs(), 2);
      yield* Scope.close(scope, Exit.void);
    }),
  );

  it.effect("interrupts a build still running, and its callers, when the scope closes", () =>
    Effect.gen(function* () {
      const scope = yield* Scope.make();
      const gate = yield* Deferred.make<void>();
      const counter = countingBuild(gate);
      const service = yield* onFirstUse(counter.build).pipe(Scope.provide(scope));

      const waiting = yield* Effect.forkChild(service);
      yield* settle;
      // Closing does not wait for the build: the gate never opens.
      yield* Scope.close(scope, Exit.void);
      const exit = yield* Fiber.await(waiting);
      assert.isTrue(Exit.isFailure(exit) && Exit.hasInterrupts(exit));
    }),
  );
});
