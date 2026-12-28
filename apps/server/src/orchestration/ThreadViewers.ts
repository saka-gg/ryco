/**
 * ThreadViewersService - in-memory count of the clients viewing each thread.
 *
 * A thread subscription whose history recovery is active has a view attached
 * (a client shows the thread, or an older client or the CLI follows it); a
 * passive one (a sidebar prewarm, a retained idle thread) does not. Every
 * active subscription, on any connection, holds one lease here while it is
 * active. The provider session reaper keeps an idle session alive while its
 * thread is viewed, so returning to the open thread does not pay a cold start, and a temporary
 * chat that is deleted when closed (`Layers/TemporaryThreads.ts`) is open while it is viewed.
 *
 * Process-local and unpersisted: after a restart no thread is viewed until its
 * clients subscribe again.
 *
 * @module ThreadViewersService
 */
import type { ThreadId } from "@ryco/contracts";
import { Context, Effect, Layer } from "effect";

export class ThreadViewersService extends Context.Service<
  ThreadViewersService,
  {
    /** Counts one viewer of the thread until the returned release runs (idempotent). */
    readonly retain: (threadId: ThreadId) => Effect.Effect<Effect.Effect<void>>;
    readonly isViewed: (threadId: ThreadId) => boolean;
    /**
     * A client says it left the thread, right before that view's release. A view that ends without
     * it went with its connection: a closed window, a crash, a lost network.
     */
    readonly noteLeft: (threadId: ThreadId) => Effect.Effect<void>;
    /** Told when a thread's first view opens and when its last one ends. Returns the unsubscribe. */
    readonly onChange: (listener: (change: ThreadViewChange) => void) => () => void;
  }
>()("ryco/orchestration/ThreadViewersService") {}

export interface ThreadViewChange {
  readonly threadId: ThreadId;
  readonly viewed: boolean;
  /** The last view ended because its client left the thread. */
  readonly left: boolean;
}

export function make(): ThreadViewersService["Service"] {
  // Only viewed threads have an entry, so the map is bounded by open subscriptions.
  const viewers = new Map<ThreadId, number>();
  // Threads a client just said it left; the release that follows takes the entry.
  const leaving = new Set<ThreadId>();
  const listeners = new Set<(change: ThreadViewChange) => void>();
  const announce = (change: ThreadViewChange) => {
    for (const listener of listeners) listener(change);
  };
  return {
    retain: (threadId) =>
      Effect.sync(() => {
        const before = viewers.get(threadId) ?? 0;
        viewers.set(threadId, before + 1);
        if (before === 0) announce({ threadId, viewed: true, left: false });
        let released = false;
        return Effect.sync(() => {
          if (released) return;
          released = true;
          const left = leaving.delete(threadId);
          const remaining = (viewers.get(threadId) ?? 1) - 1;
          if (remaining > 0) {
            viewers.set(threadId, remaining);
            return;
          }
          viewers.delete(threadId);
          announce({ threadId, viewed: false, left });
        });
      }),
    isViewed: (threadId) => viewers.has(threadId),
    noteLeft: (threadId) =>
      Effect.sync(() => {
        if (viewers.has(threadId)) leaving.add(threadId);
      }),
    onChange: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
  };
}

export const layer = Layer.effect(ThreadViewersService, Effect.sync(make));
