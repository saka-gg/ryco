import type { ProviderRuntimeEvent, TurnId } from "@ryco/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as SubscriptionRef from "effect/SubscriptionRef";

type EventOfType<T extends ProviderRuntimeEvent["type"]> = Extract<
  ProviderRuntimeEvent,
  { type: T }
>;

/** Every event an adapter stream published so far, and a wait for one that has not come yet. */
export interface ProviderRuntimeEventLog {
  readonly events: Effect.Effect<ReadonlyArray<ProviderRuntimeEvent>>;
  /**
   * The first recorded event of `type` that matches `predicate`, waiting for it if it has not
   * arrived. It waits on the log's changes, not on a clock; the test's timeout bounds it.
   */
  readonly waitFor: <T extends ProviderRuntimeEvent["type"]>(
    type: T,
    predicate?: (event: EventOfType<T>) => boolean,
  ) => Effect.Effect<EventOfType<T>>;
  /** The log once it holds `turnId`'s `turn.completed`, so that turn's events are all in it. */
  readonly eventsThrough: (turnId: TurnId) => Effect.Effect<ReadonlyArray<ProviderRuntimeEvent>>;
}

/** Records `stream` for the rest of the scope. */
export const recordProviderRuntimeEvents = (
  stream: Stream.Stream<ProviderRuntimeEvent>,
): Effect.Effect<ProviderRuntimeEventLog, never, Scope.Scope> =>
  Effect.gen(function* () {
    const log = yield* SubscriptionRef.make<ReadonlyArray<ProviderRuntimeEvent>>([]);
    yield* Stream.runForEach(stream, (event) =>
      SubscriptionRef.update(log, (all) => [...all, event]),
    ).pipe(Effect.forkScoped);

    const waitFor = <T extends ProviderRuntimeEvent["type"]>(
      type: T,
      predicate: (event: EventOfType<T>) => boolean = () => true,
    ): Effect.Effect<EventOfType<T>> =>
      SubscriptionRef.changes(log).pipe(
        Stream.map((all) =>
          all.find(
            (event): event is EventOfType<T> =>
              event.type === type && predicate(event as EventOfType<T>),
          ),
        ),
        Stream.filter((event): event is EventOfType<T> => event !== undefined),
        Stream.runHead,
        Effect.flatMap(
          Option.match({
            onNone: () => Effect.die(new Error(`The event stream ended before a ${type} event.`)),
            onSome: Effect.succeed,
          }),
        ),
      );

    const eventsThrough = (turnId: TurnId) =>
      waitFor("turn.completed", (event) => event.turnId === turnId).pipe(
        Effect.andThen(SubscriptionRef.get(log)),
      );

    return { events: SubscriptionRef.get(log), waitFor, eventsThrough };
  });
