import { EventId, MessageId, ThreadId, type OrchestrationEvent } from "@ryco/contracts";
import { assert, it } from "@effect/vitest";
import { Deferred, Effect, Fiber, PubSub, Stream } from "effect";
import { TestClock } from "effect/testing";
import {
  makeSelectedThreadRefresh,
  type SelectedThreadRefresh,
} from "./SelectedThreadContentRefresh.ts";

const selected = ThreadId.make("fixture-selected");
const other = ThreadId.make("fixture-neighbor");
const date = "2026-12-22T04:55:00.000Z";
const message = (sequence: number, threadId: ThreadId): OrchestrationEvent => ({
  sequence,
  eventId: EventId.make(`fixture-${sequence}`),
  occurredAt: date,
  aggregateId: threadId,
  aggregateKind: "thread",
  metadata: {},
  commandId: null,
  causationEventId: null,
  correlationId: null,
  type: "thread.message-sent",
  payload: {
    threadId,
    messageId: MessageId.make(`fixture-message-${sequence}`),
    text: "THIS RAW EVENT CONTENT MUST NOT LEAVE THE NODE",
    role: "assistant",
    turnId: null,
    streaming: false,
    createdAt: date,
    updatedAt: date,
  },
});

it.effect("joins selected-thread live changes across the watermark and stops on revoke", () =>
  Effect.gen(function* () {
    const bus = yield* PubSub.bounded<OrchestrationEvent>(8);
    const refresh = yield* Deferred.make<void>();
    let authorized = true;
    const items: SelectedThreadRefresh[] = [];
    const engine = {
      subscribeDomainEvents: Effect.map(PubSub.subscribe(bus), Stream.fromSubscription),
    };
    const source = makeSelectedThreadRefresh({
      threadId: selected,
      engine,
      confirm: async (signal) => authorized && !signal.aborted,
      query: {
        getSnapshotSequence: () =>
          Effect.gen(function* () {
            // Simulate events committing after subscribe and during the snapshot watermark read.
            yield* PubSub.publish(bus, message(1, selected));
            yield* PubSub.publish(bus, message(2, other));
            yield* PubSub.publish(bus, message(3, selected));
            return { snapshotSequence: 1 };
          }),
      },
    });
    const running = yield* source.pipe(
      Stream.runForEach((item) =>
        Effect.gen(function* () {
          items.push(item);
          if (item.kind === "refresh") yield* Deferred.succeed(refresh, undefined);
        }),
      ),
      Effect.forkChild,
    );
    yield* Deferred.await(refresh);
    assert.deepEqual(items, [{ kind: "snapshot-required" }, { kind: "refresh" }]);
    // Idle revocation is caught independently of whether that thread receives another event.
    authorized = false;
    yield* TestClock.adjust("2 seconds");
    yield* Fiber.join(running);
    assert.deepEqual(items, [
      { kind: "snapshot-required" },
      { kind: "refresh" },
      { kind: "ended" },
    ]);
  }),
);

it.effect("refuses unauthorized refresh before it subscribes or reads the projector", () =>
  Effect.gen(function* () {
    const items = yield* Stream.runCollect(
      makeSelectedThreadRefresh({
        threadId: selected,
        engine: { subscribeDomainEvents: Effect.die("should not subscribe without grant") },
        query: { getSnapshotSequence: () => Effect.die("should not read without grant") },
        confirm: async () => false,
      }),
    );
    assert.deepEqual([...items], [{ kind: "ended" }]);
  }),
);
