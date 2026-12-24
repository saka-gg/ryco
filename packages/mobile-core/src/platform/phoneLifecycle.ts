import type { AppLifecycleEvent, AppLifecycleService } from "@ryco/client-runtime/platform";

export interface PhoneNetwork {
  readonly online: boolean;
  /** Tells two networks apart (wifi, cellular, ...); null when the system does not say. */
  readonly path: string | null;
}

export interface PhoneLifecycle extends Pick<AppLifecycleService, "isOnline" | "subscribe"> {
  /** False only in the background, as reported by `reportPhase`. */
  readonly isForeground: () => boolean;
  /** The app's phase in the system's words. */
  readonly reportPhase: (phase: string) => void;
  readonly reportNetwork: (network: PhoneNetwork) => void;
}

/**
 * What a phone's phases and network paths mean to the runtime. The Expo app and
 * the native app report theirs here.
 *
 * iOS suspends sockets in the background and the runtime only models a return as
 * "resume" with the supervisor's heartbeat, so every return emits both
 * "foreground" and "resume": the supervisor checks and reconnects the socket the
 * system tore down.
 *
 * Only `background` means the system may suspend the process. `inactive` is also
 * what Notification Center, Control Center, the app switcher, system alerts and
 * call UI report while the process keeps running with its sockets open, and iOS
 * passes through it on the way back from the background. So neither entering nor
 * leaving it is an event, and leaving the background is only observed on `active`.
 *
 * `connect` starts the platform's own listeners with the first subscriber, given
 * whether the app is in the background right now, and returns what stops them
 * after the last. Without it the reports just arrive.
 */
export function createPhoneLifecycle(connect?: {
  readonly startsInBackground: () => boolean;
  readonly start: () => () => void;
}): PhoneLifecycle {
  // Online until the system says otherwise: the runtime would rather attempt a
  // connection than refuse one on an unknown state.
  let online = true;
  let path: string | null = null;
  let backgrounded = false;
  let stop: (() => void) | undefined;
  const listeners = new Set<(event: AppLifecycleEvent) => void>();
  const emit = (event: AppLifecycleEvent) => {
    for (const listener of listeners) listener(event);
  };

  return {
    isForeground: () => !backgrounded,
    isOnline: () => online,
    reportPhase: (phase) => {
      if (phase === "background" && !backgrounded) {
        backgrounded = true;
        emit("background");
      } else if (phase === "active" && backgrounded) {
        backgrounded = false;
        emit("foreground");
        emit("resume");
      }
    },
    reportNetwork: (next) => {
      const previousPath = path;
      path = next.online ? next.path : null;
      if (next.online !== online) {
        online = next.online;
        emit(online ? "online" : "offline");
        return;
      }
      // The first known path, or the first after an unknown one, is not a change.
      if (previousPath !== null && path !== null && path !== previousPath) emit("network-changed");
    },
    subscribe: (listener) => {
      // One source for every subscriber: with one each, the first would consume the
      // transition. Wrapped, so the same function may subscribe twice.
      const subscriber = (event: AppLifecycleEvent) => listener(event);
      listeners.add(subscriber);
      if (connect !== undefined && stop === undefined) {
        backgrounded = connect.startsInBackground();
        stop = connect.start();
      }
      return () => {
        listeners.delete(subscriber);
        if (listeners.size > 0 || stop === undefined) return;
        stop();
        stop = undefined;
        path = null;
      };
    },
  };
}
