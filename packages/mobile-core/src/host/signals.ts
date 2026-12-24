import * as Schema from "effect/Schema";
import type { AppLifecycleEvent, AppLifecycleService } from "@ryco/client-runtime/platform";

import type { WireSchema } from "../bridge/define.ts";

/** What the host tells the core without being asked. */
export const HOST_SIGNALS = {
  "app-phase": Schema.Struct({
    phase: Schema.Literals(["active", "inactive", "background"]).annotate({
      identifier: "AppPhase",
    }),
  }),
  "network-path": Schema.Struct({
    online: Schema.Boolean,
    /** Tells two networks apart; null while offline or when the system does not say. */
    path: Schema.NullOr(
      Schema.Literals(["wifi", "cellular", "wired", "other"]).annotate({
        identifier: "NetworkPathKind",
      }),
    ),
  }),
} as const satisfies Readonly<Record<string, WireSchema>>;

type SignalPayload<Name extends keyof typeof HOST_SIGNALS> = (typeof HOST_SIGNALS)[Name]["Type"];

/**
 * `AppLifecycleService` from the host's signals. iOS suspends sockets in the
 * background, so every return emits both "foreground" and "resume" and the
 * supervisor checks and reconnects.
 *
 * Only `background` counts as leaving: `inactive` is also what Notification
 * Center, the app switcher and call UI report while the process keeps running,
 * and iOS passes through it on the way back from the background.
 */
export function createHostAppLifecycle(): {
  readonly lifecycle: AppLifecycleService;
  readonly receive: (name: string, payload: unknown) => void;
} {
  // Online until the system says otherwise: the runtime would rather attempt a
  // connection than refuse one on an unknown state.
  let online = true;
  let path: SignalPayload<"network-path">["path"] = null;
  let backgrounded = false;
  const listeners = new Set<(event: AppLifecycleEvent) => void>();
  const emit = (event: AppLifecycleEvent) => {
    for (const listener of [...listeners]) listener(event);
  };

  const onPhase = ({ phase }: SignalPayload<"app-phase">) => {
    if (phase === "background" && !backgrounded) {
      backgrounded = true;
      emit("background");
    } else if (phase === "active" && backgrounded) {
      backgrounded = false;
      emit("foreground");
      emit("resume");
    }
  };

  const onPath = (next: SignalPayload<"network-path">) => {
    const previousPath = path;
    path = next.online ? next.path : null;
    if (next.online !== online) {
      online = next.online;
      emit(online ? "online" : "offline");
      return;
    }
    // The first known path, or the first after an unknown one, is not a change.
    if (previousPath !== null && path !== null && path !== previousPath) emit("network-changed");
  };

  return {
    lifecycle: {
      isForeground: () => !backgrounded,
      isOnline: () => online,
      subscribe: (listener) => {
        const subscriber = (event: AppLifecycleEvent) => listener(event);
        listeners.add(subscriber);
        return () => listeners.delete(subscriber);
      },
    },
    receive: (name, payload) => {
      switch (name) {
        case "app-phase":
          onPhase(Schema.decodeUnknownSync(HOST_SIGNALS["app-phase"])(payload));
          return;
        case "network-path":
          onPath(Schema.decodeUnknownSync(HOST_SIGNALS["network-path"])(payload));
          return;
        default:
          throw new Error(`Unknown host signal ${name}.`);
      }
    },
  };
}
