import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import type { PushAlertKind } from "@ryco/contracts/push";
import { wantedThreadAlertKinds } from "@ryco/client-runtime/state/settings";
import {
  startThreadNotificationFeed,
  threadTitleWhileSharing,
  type SharingPrivacy,
  type SidebarThreadOrStub,
  type ThreadNotificationCandidate,
  type ThreadNotificationFeed,
  type ThreadNotificationSource,
} from "@ryco/client-runtime/state/threads";
import { isThreadSnoozed } from "@ryco/shared/threadSnooze";

import type { Preferences } from "../../../preferences/preferences.ts";
import type { NotificationRoute } from "./notificationActions.ts";
import {
  clearPendingNotificationActions,
  setPendingNotificationAction,
} from "./pendingNotificationActions.ts";
import {
  planMobileThreadAlert,
  threadAlertModeOf,
  type MobileThreadAlert,
} from "./threadAlerts.ts";

/** What thread alerts read from the app. */
export interface MobileThreadAlertsDeps {
  readonly source: ThreadNotificationSource;
  readonly readEnvironmentThreads: (
    environmentId: EnvironmentId,
  ) => ReadonlyArray<SidebarThreadOrStub>;
  readonly readPreferences: () => Preferences;
  readonly subscribePreferences: (listener: () => void) => () => void;
  readonly readVisibleThread: () => ScopedThreadRef | null;
  /**
   * Background push brings this environment's alerts of this kind while the
   * app is in the background, so the app does not post its own.
   */
  readonly isBackgroundPushActive?: (environmentId: EnvironmentId, kind: PushAlertKind) => boolean;
  /** Sharing mode now: a private thread's alerts say "Private thread" instead of its title. */
  readonly readSharingPrivacy?: () => SharingPrivacy;
}

/** The native notification APIs alerts use; tests replace them. */
export interface MobileThreadAlertsPlatform {
  /** The app is in front. */
  readonly isAppActive: () => boolean;
  /** Readies the platform to post; every alert waits for it. */
  readonly prepare: () => Promise<void>;
  readonly present: (alert: MobileThreadAlert) => Promise<void>;
  /** Shows alerts while the app is in front; the returned function stops that. */
  readonly presentInForeground: () => () => void;
  /**
   * Calls back once with each notification response that names a thread: a tap or one of its
   * actions, the one that launched the app included.
   */
  readonly subscribeOpened: (listener: (route: NotificationRoute) => void) => () => void;
  readonly openThread: (ref: ScopedThreadRef) => void;
}

export interface MobileThreadAlerts {
  readonly stop: () => void;
}

/**
 * Turns notification candidates into local notifications while the app runs:
 * one per thread, a newer alert replacing the older one, with the system sound
 * when that is on. The feed runs while alerts are on, so turning them back on
 * starts from a silent baseline. Opening a notification opens its thread for as
 * long as this runs, alerts on or off.
 */
export function startMobileThreadAlerts(
  deps: MobileThreadAlertsDeps,
  platform: MobileThreadAlertsPlatform,
): MobileThreadAlerts {
  let feed: ThreadNotificationFeed | null = null;
  let stopped = false;

  const deliver = (candidate: ThreadNotificationCandidate) => {
    const appActive = platform.isAppActive();
    const preferences = deps.readPreferences();
    const alert = planMobileThreadAlert({
      candidate,
      mode: threadAlertModeOf(preferences),
      wantedKinds: wantedThreadAlertKinds(preferences.mutedAlertKinds),
      appActive,
      visibleThread: deps.readVisibleThread(),
      pushCovers:
        !appActive &&
        deps.isBackgroundPushActive?.(candidate.event.ref.environmentId, candidate.event.kind) ===
          true,
    });
    if (stopped || alert === null) return;
    void platform
      .prepare()
      .then(() => {
        if (stopped || feed?.isCurrent(candidate.event) !== true) return;
        return platform.present(alert);
      })
      .catch((error: unknown) => {
        console.warn("Thread alert failed", {
          error: error instanceof Error ? error.message : String(error),
        });
      });
  };

  const syncPreferences = () => {
    if (stopped) return;
    if (threadAlertModeOf(deps.readPreferences()) === "off") {
      feed?.stop();
      feed = null;
      return;
    }
    feed ??= startThreadNotificationFeed({
      source: deps.source,
      readEnvironmentThreads: deps.readEnvironmentThreads,
      isSnoozed: isThreadSnoozed,
      presentTitle: (thread) => {
        const privacy = deps.readSharingPrivacy?.();
        return privacy ? threadTitleWhileSharing(thread, privacy) : thread.title;
      },
      now: Date.now,
      onCandidate: deliver,
    });
  };

  // The categories also serve the alerts push brings while Ryco is closed.
  void platform.prepare().catch((error: unknown) => {
    console.warn("Thread alert actions were not registered", {
      error: error instanceof Error ? error.message : String(error),
    });
  });
  const stopForeground = platform.presentInForeground();
  const unsubscribeOpened = platform.subscribeOpened((route) => {
    // The thread's screen carries the action out once its connection is ready for it.
    if (route.action !== null) setPendingNotificationAction(route.ref, route.action, Date.now());
    platform.openThread(route.ref);
  });
  const unsubscribePreferences = deps.subscribePreferences(syncPreferences);
  syncPreferences();

  return {
    stop: () => {
      if (stopped) return;
      stopped = true;
      unsubscribePreferences();
      unsubscribeOpened();
      stopForeground();
      feed?.stop();
      feed = null;
      // Signed out or locked: what was tapped for this session never runs in the next one.
      clearPendingNotificationActions();
    },
  };
}
