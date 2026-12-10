import { Clock, Effect, Latch, Queue, Ref, type Scope, Stream } from "effect";

import type { ConnectionVisibility } from "../connectionVisibility.ts";

/**
 * How one subscription paces its live frames by the visibility its connection reports
 * (`server.setConnectionVisibility`). In the foreground nothing changes. While the client is in
 * the background (a hidden tab, a minimized window, a phone about to suspend) the live feed sends
 * at most one frame per `ORCHESTRATION_BACKGROUND_FRAME_INTERVAL_MS`: the first frame after a quiet
 * spell goes out at once, what follows waits in the subscription's queue and leaves as one batch,
 * and coalescable frames (shell rows, progress) collapse over the same interval. Nothing is
 * dropped or reordered; only frames are fewer. The moment the client returns to the foreground
 * every wait ends and whatever is held goes out.
 *
 * @module backgroundPacing
 */
export interface BackgroundPacing {
  readonly isBackground: () => boolean;
  /** `foregroundMs` in the foreground; at least the background interval in the background. */
  readonly windowMs: (foregroundMs: number) => number;
  /** Sleeps `ms`; while in the background, wakes early when the client returns. */
  readonly sleep: (ms: number) => Effect.Effect<void>;
}

/** A subscription whose connection says nothing about visibility: always foreground. */
export const foregroundPacing: BackgroundPacing = {
  isBackground: () => false,
  windowMs: (foregroundMs) => foregroundMs,
  sleep: (ms) => Effect.sleep(ms),
};

export const makeBackgroundPacing = (
  visibility: ConnectionVisibility | undefined,
  backgroundIntervalMs: number,
): Effect.Effect<BackgroundPacing, never, Scope.Scope> =>
  visibility === undefined
    ? Effect.succeed(foregroundPacing)
    : Effect.gen(function* () {
        // Open while in the foreground: a background wait races it.
        const foreground = Latch.makeUnsafe(!visibility.isBackground());
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            visibility.subscribe((background) => {
              if (background) foreground.closeUnsafe();
              else foreground.openUnsafe();
            }),
          ),
          (unsubscribe) => Effect.sync(unsubscribe),
        );
        return {
          isBackground: visibility.isBackground,
          windowMs: (foregroundMs) =>
            visibility.isBackground() ? Math.max(foregroundMs, backgroundIntervalMs) : foregroundMs,
          sleep: (ms) =>
            Effect.suspend(() =>
              visibility.isBackground()
                ? Effect.raceFirst(Effect.sleep(ms), foreground.await)
                : Effect.sleep(ms),
            ),
        };
      });

/**
 * Paces the pulls of a live queue's stream: in the background, a pull waits until the interval
 * since the last delivered batch has passed (or the client returns), so everything queued
 * meanwhile leaves in one batch. It never waits while the queue is past a quarter of its event or
 * byte budget, so pacing can never be what overflows a subscription into a resync.
 */
export const paceLivePulls =
  <A>(input: {
    readonly pacing: BackgroundPacing;
    readonly intervalMs: number;
    readonly queue: Queue.Dequeue<A, unknown>;
    readonly maxQueuedEvents: number;
    readonly queuedBytesRef: Ref.Ref<number>;
    readonly maxQueuedBytes: number;
  }) =>
  <E, R>(stream: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> => {
    if (input.pacing === foregroundPacing) return stream;
    let lastDeliveredAt = Number.NEGATIVE_INFINITY;
    const waitForTurn = Effect.gen(function* () {
      if (!input.pacing.isBackground()) return;
      const waitMs = lastDeliveredAt + input.intervalMs - (yield* Clock.currentTimeMillis);
      if (waitMs <= 0) return;
      if (Queue.sizeUnsafe(input.queue) * 4 >= input.maxQueuedEvents) return;
      if ((yield* Ref.get(input.queuedBytesRef)) * 4 >= input.maxQueuedBytes) return;
      yield* input.pacing.sleep(waitMs);
    });
    return Stream.transformPull(stream, (pull) =>
      Effect.succeed(
        waitForTurn.pipe(
          Effect.andThen(pull),
          Effect.tap(() =>
            Effect.map(Clock.currentTimeMillis, (now) => {
              lastDeliveredAt = now;
            }),
          ),
        ),
      ),
    );
  };

/**
 * For a stream of whole states (each element replaces the one before, like a provider list):
 * while the connection's client is in the background nothing is sent, and when it returns the
 * latest state held meanwhile goes out at once. In the foreground elements pass unchanged.
 */
export const holdLatestWhileBackground =
  (visibility: ConnectionVisibility | undefined) =>
  <A, E, R>(stream: Stream.Stream<A, E, R>): Stream.Stream<A, E, R> =>
    visibility === undefined
      ? stream
      : Stream.suspend(() => {
          const foreground = Latch.makeUnsafe(!visibility.isBackground());
          const unsubscribe = visibility.subscribe((background) => {
            if (background) foreground.closeUnsafe();
            else foreground.openUnsafe();
          });
          return stream.pipe(
            // A newer state interrupts the wait of the one before, so only the latest is held.
            Stream.switchMap((value) => Stream.fromEffect(Effect.as(foreground.await, value))),
            Stream.ensuring(Effect.sync(unsubscribe)),
          );
        });
