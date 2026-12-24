import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";
import {
  makeSelectedThreadRefresh,
  type SelectedThreadRefresh,
} from "./SelectedThreadContentRefresh.ts";

it.effect("uses a fixed cadence across hidden tool completions and stops on revoke", () =>
  Effect.gen(function* () {
    const nodeEvents = yield* PubSub.bounded<{
      readonly kind: "tool.completed";
      readonly name: string;
    }>(8);
    const started = yield* Deferred.make<void>();
    let authorized = true;
    const items: SelectedThreadRefresh[] = [];
    const hiddenCompletion = { kind: "tool.completed", name: "fixture:unallowlisted" } as const;
    const source = makeSelectedThreadRefresh({
      confirm: async (signal) => authorized && !signal.aborted,
    });
    const running = yield* source.pipe(
      Stream.runForEach((item) =>
        Effect.gen(function* () {
          items.push(item);
          if (item.kind === "snapshot-required") yield* Deferred.succeed(started, undefined);
        }),
      ),
      Effect.forkChild,
    );
    yield* Deferred.await(started);
    yield* TestClock.adjust("1 second");
    yield* PubSub.publish(nodeEvents, hiddenCompletion);
    yield* TestClock.adjust("3999 millis");
    assert.deepEqual(items, [{ kind: "snapshot-required" }]);
    yield* TestClock.adjust("1 millis");
    assert.deepEqual(items, [{ kind: "snapshot-required" }, { kind: "refresh" }]);

    // An entirely idle interval has the same output, at the same cadence.
    yield* TestClock.adjust("5 seconds");
    assert.deepEqual(items, [
      { kind: "snapshot-required" },
      { kind: "refresh" },
      { kind: "refresh" },
    ]);

    authorized = false;
    yield* TestClock.adjust("5 seconds");
    yield* Fiber.join(running);
    assert.deepEqual(items, [
      { kind: "snapshot-required" },
      { kind: "refresh" },
      { kind: "refresh" },
      { kind: "ended" },
    ]);
  }),
);

it.effect("refuses an unauthorized refresh before emitting any snapshot hint", () =>
  Effect.gen(function* () {
    const items = yield* Stream.runCollect(
      makeSelectedThreadRefresh({ confirm: async () => false }),
    );
    assert.deepEqual([...items], [{ kind: "ended" }]);
  }),
);
