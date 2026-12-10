import { assert, describe, it } from "@effect/vitest";
import { Effect, Fiber, Queue, Stream } from "effect";

import { makeConnectionVisibility } from "../connectionVisibility.ts";
import { holdLatestWhileBackground } from "./backgroundPacing.ts";

// A state stream (provider statuses) sent to a connection whose client goes to the background
// and back: nothing leaves while it is hidden, the latest state leaves the moment it returns.

describe("holdLatestWhileBackground", () => {
  it.effect("sends nothing while hidden and the latest state on return", () =>
    Effect.gen(function* () {
      const visibility = makeConnectionVisibility();
      const states = yield* Queue.unbounded<number>();
      const received: number[] = [];
      const fiber = yield* Stream.fromQueue(states).pipe(
        holdLatestWhileBackground(visibility),
        Stream.runForEach((state) => Effect.sync(() => received.push(state))),
        Effect.forkChild,
      );
      const settle = Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));

      yield* Queue.offer(states, 1);
      yield* settle;
      assert.deepStrictEqual(received, [1]);

      visibility.set("background");
      for (const state of [2, 3, 4]) yield* Queue.offer(states, state);
      yield* settle;
      assert.deepStrictEqual(received, [1]);

      visibility.set("foreground");
      yield* settle;
      assert.deepStrictEqual(received, [1, 4]);

      yield* Queue.offer(states, 5);
      yield* settle;
      assert.deepStrictEqual(received, [1, 4, 5]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("starts held when the client is already hidden", () =>
    Effect.gen(function* () {
      const visibility = makeConnectionVisibility();
      visibility.set("background");
      const received: number[] = [];
      const fiber = yield* Stream.make(1, 2).pipe(
        holdLatestWhileBackground(visibility),
        Stream.runForEach((state) => Effect.sync(() => received.push(state))),
        Effect.forkChild,
      );
      yield* Effect.yieldNow.pipe(Effect.repeat({ times: 20 }));
      assert.deepStrictEqual(received, []);
      visibility.set("foreground");
      yield* Fiber.join(fiber);
      assert.deepStrictEqual(received, [2]);
    }),
  );
});
