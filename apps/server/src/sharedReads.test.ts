import { assert, describe, it } from "@effect/vitest";
import { Deferred, Effect, Fiber } from "effect";

import { credentialReadKey, makeSharedReads } from "./sharedReads.ts";

describe("shared reads", () => {
  it.effect("a write detaches older reads, and their completion cannot drop a newer read", () =>
    Effect.gen(function* () {
      const reads = makeSharedReads();
      const old = yield* Deferred.make<string>();
      const fresh = yield* Deferred.make<string>();
      const start = (gate: Deferred.Deferred<string>) =>
        Effect.forkChild(reads.read("key", Deferred.await(gate)), { startImmediately: true });
      const before = yield* start(old);
      yield* reads.clear;
      const after = yield* start(fresh);
      yield* Deferred.succeed(old, "old");
      assert.equal(yield* Fiber.join(before), "old");
      const follower = yield* start(old);
      yield* Deferred.succeed(fresh, "fresh");
      assert.equal(yield* Fiber.join(after), "fresh");
      assert.equal(yield* Fiber.join(follower), "fresh");
      assert.equal(reads.started, 2);
    }),
  );

  it.effect(
    "releases a caller interrupted during verification and stops work after the last waiter",
    () =>
      Effect.gen(function* () {
        const reads = makeSharedReads();
        const started = yield* Deferred.make<void>();
        const verifying = yield* Deferred.make<void>();
        const cancelled = yield* Deferred.make<void>();
        const pending = Deferred.succeed(started, undefined).pipe(
          Effect.andThen(Effect.never),
          Effect.onInterrupt(() => Deferred.succeed(cancelled, undefined)),
        );
        const owner = yield* Effect.forkChild(reads.read("key", pending));
        yield* Deferred.await(started);
        const joining = yield* Effect.forkChild(
          reads.read(
            "key",
            pending,
            Deferred.succeed(verifying, undefined).pipe(Effect.andThen(Effect.never)),
          ),
        );
        yield* Deferred.await(verifying);
        yield* Fiber.interrupt(owner);
        assert.isFalse(yield* Deferred.isDone(cancelled));
        yield* Fiber.interrupt(joining);
        assert.isTrue(yield* Deferred.isDone(cancelled));
        assert.strictEqual(yield* reads.read("key", Effect.succeed("new")), "new");
      }),
  );

  it.effect("a failed identity check never exposes the first caller's failure", () =>
    Effect.gen(function* () {
      const reads = makeSharedReads();
      const failure = yield* Deferred.make<string, string>();
      const owner = yield* Effect.forkChild(
        Effect.flip(reads.read("key", Deferred.await(failure))),
        { startImmediately: true },
      );
      const follower = yield* Effect.forkChild(
        reads.read("key", Effect.succeed("own read"), Effect.succeed(false)),
        { startImmediately: true },
      );
      yield* Deferred.fail(failure, "private");
      assert.strictEqual(yield* Fiber.join(owner), "private");
      assert.strictEqual(yield* Fiber.join(follower), "own read");
      assert.strictEqual(reads.started, 2);
    }),
  );

  it.effect("bypasses oversized and excess keys without displacing live loads", () =>
    Effect.gen(function* () {
      const reads = makeSharedReads({ capacity: 1, maxKeyLength: 3 });
      const gate = yield* Deferred.make<string>();
      const start = (key: string) =>
        Effect.forkChild(reads.read(key, Deferred.await(gate)), { startImmediately: true });
      const all = [
        yield* start("long"),
        yield* start("long"),
        yield* start("a"),
        yield* start("b"),
        yield* start("b"),
        yield* start("a"),
      ];
      assert.equal(reads.started, 5);
      yield* Deferred.succeed(gate, "done");
      for (const fiber of all) assert.equal(yield* Fiber.join(fiber), "done");
    }),
  );

  it("uses fixed-length credential-bound keys without retaining request text", () => {
    const key = credentialReadKey("secret", "a", "private query");
    assert.match(key, /^[0-9a-f]{64}$/);
    assert.notEqual(key, credentialReadKey("rotated", "a", "private query"));
    assert.notEqual(key, credentialReadKey("secret", "a private", "query"));
  });
});
