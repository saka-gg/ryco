/**
 * ProviderSessionHolds - in-memory set of provider runtimes an owner with its own deadline holds.
 *
 * The session prewarm pool starts runtimes no orchestration thread is bound to yet and stops them
 * on its own schedule (an idle deadline that typing renews, a release grace, a claim by the turn
 * start). While it holds one, the idle reaper leaves it alone: the reaper measures idleness from
 * the binding's last activity, which a prewarm renewal does not touch, so without the hold a
 * draft typed for longer than the reaper's threshold would lose its warm session just before the
 * send. Holds name the exact runtime, so a successor bound since is reaped normally.
 *
 * Process-local and unpersisted: after a restart nothing is held.
 *
 * @module ProviderSessionHolds
 */
import type { RuntimeSessionId, ThreadId } from "@ryco/contracts";
import { Context, Effect, Layer } from "effect";

export interface ProviderSessionHold {
  readonly threadId: ThreadId;
  readonly runtimeSessionId: RuntimeSessionId;
}

export class ProviderSessionHolds extends Context.Service<
  ProviderSessionHolds,
  {
    /** Holds the runtime until the returned release runs (idempotent). */
    readonly hold: (hold: ProviderSessionHold) => Effect.Effect<Effect.Effect<void>>;
    readonly isHeld: (hold: ProviderSessionHold) => boolean;
  }
>()("ryco/provider/ProviderSessionHolds") {}

const holdKey = (hold: ProviderSessionHold) => `${hold.threadId}\u0000${hold.runtimeSessionId}`;

export function make(): ProviderSessionHolds["Service"] {
  // Only held runtimes have an entry, so the map is bounded by the prewarm pool.
  const holds = new Map<string, number>();
  return {
    hold: (hold) =>
      Effect.sync(() => {
        const key = holdKey(hold);
        holds.set(key, (holds.get(key) ?? 0) + 1);
        let released = false;
        return Effect.sync(() => {
          if (released) return;
          released = true;
          const remaining = (holds.get(key) ?? 1) - 1;
          if (remaining > 0) holds.set(key, remaining);
          else holds.delete(key);
        });
      }),
    isHeld: (hold) => holds.has(holdKey(hold)),
  };
}

export const layer = Layer.effect(ProviderSessionHolds, Effect.sync(make));
