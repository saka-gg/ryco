import { getQueuedThreadKeys } from "@ryco/client-runtime/state/message-queue";
import { selectEnvironmentState, useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";

import { derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import { appAccessSource } from "../access/source.ts";
import { workspaceSource } from "../chats/sources.ts";
import {
  readLiveActivityPushToken,
  readLiveActivityPushToStartToken,
  subscribeLiveActivityPushToken,
} from "../widgets/model/liveActivityTokenStore.ts";
import { createActionRunner } from "./actionRunner.ts";
import { createAppBadge } from "./model/appBadge.ts";
import { appBadgeCounts } from "./model/appBadgeModel.ts";
import {
  APPROVAL_REVIEW_CATEGORY,
  NOTIFICATION_CATEGORIES,
  NOTIFICATION_CATEGORY_IDS,
  notificationCategoryForKind,
  type NotificationRoute,
} from "./model/notificationActions.ts";
import { setPendingNotificationAction } from "./model/pendingNotificationActions.ts";
import { checkPushKeyAtLaunch, createPushKeyCustody } from "./model/pushKeyCustody.ts";
import { createPushKeyStore } from "./model/pushKeyStore.ts";
import {
  startMobileThreadAlerts,
  type MobileThreadAlerts,
  type MobileThreadAlertsPlatform,
} from "./model/threadAlertDelivery.ts";
import { presentsInForeground, threadAlertLinkPath } from "./model/threadAlerts.ts";
import { createPhoneBackgroundAlerts } from "./phoneBackgroundAlerts.ts";

/** How often a result's 15 minutes and a snooze's end are looked at again. */
const BADGE_CLOCK_MS = 60_000;
/** Streamed text changes the store every frame; the badge counts chats. */
const BADGE_DELAY_MS = 250;
/** iOS names a response once; this only covers an app that hands one over twice. */
const MAX_RESPONSES = 64;

/**
 * The phone's notifications: the app's own alerts, push through the Hub, what a tap on one does,
 * and the badge. It runs from launch until the core stops.
 *
 * The app's own alerts, tapped actions and the badge belong to the open workspace, so they end
 * when it locks. The push registration does not: only it can delete the key of an account that
 * signed out.
 */
function createNotificationService(core: PhoneCore) {
  const { platform, preferences, registry } = core;
  const { appLifecycle, kv, notifications: device } = platform;
  const supervisor = () => registry.driver.supervisor;
  const access = appAccessSource(core);
  const runner = createActionRunner(core);

  const custody =
    device.pushKey === null
      ? () => Promise.resolve()
      : createPushKeyCustody(device.pushKey, kv, Date.now);
  const backgroundAlerts = createPhoneBackgroundAlerts({
    platform: "ios",
    personalTeamBuild: false,
    topic: device.push?.topic ?? null,
    apnsEnvironment: device.push?.environment ?? "production",
    pushKey: createPushKeyStore(device.pushKey, custody),
    kv,
    preferences,
    supervisor,
    notifications: {
      readPermission: device.readPermission,
      readDeviceToken: device.readDeviceToken,
      subscribeDeviceToken: device.subscribeDeviceToken,
    },
    liveActivity: {
      readToken: readLiveActivityPushToken,
      readStartToken: readLiveActivityPushToStartToken,
      subscribe: subscribeLiveActivityPushToken,
    },
    app: { isActive: appLifecycle.isForeground, subscribe: subscribeInFront },
    now: Date.now,
  });

  function subscribeInFront(listener: () => void) {
    return appLifecycle.subscribe((event) => {
      if (event === "foreground" || event === "background") listener();
    });
  }

  const report = (what: string) => (error: unknown) =>
    console.warn(what, { error: error instanceof Error ? error.message : String(error) });

  // --- The app's own alerts --------------------------------------------------

  let visibleChat: ScopedThreadRef | null = null;
  const isEnvironmentLive = (environmentId: EnvironmentId) =>
    supervisor().read(environmentId)?.shellSnapshotReadiness.read() != null;

  let categories: Promise<void> | null = null;
  const alertPlatform: MobileThreadAlertsPlatform = {
    isAppActive: appLifecycle.isForeground,
    // iOS keeps them, and the extension names them on the alerts push brings.
    prepare: () =>
      (categories ??= device
        .setCategories([...NOTIFICATION_CATEGORIES, APPROVAL_REVIEW_CATEGORY])
        .catch((error: unknown) => {
          categories = null;
          throw error;
        })),
    present: ({ identifier, ref, kind, approvalRequestId, ...alert }) =>
      device.present({
        ...ref,
        ...alert,
        id: identifier,
        kind,
        requestId: approvalRequestId,
        // The app's own alerts name the chat, never the command: nobody can approve it there.
        categoryId:
          kind === "approval"
            ? NOTIFICATION_CATEGORY_IDS.approvalReview
            : notificationCategoryForKind(kind),
      }),
    // iOS asks the app, and the app asks `showsInFront` and `respond`.
    presentInForeground: () => () => undefined,
    subscribeOpened: () => () => undefined,
    openThread: () => undefined,
  };

  let alerts: MobileThreadAlerts | null = null;
  /** Follows the gate and the switch. While the gate still decides, what runs keeps running. */
  const followAlerts = () => {
    const status = access.read();
    if (status === "locked") {
      alerts?.stop();
      alerts = null;
      runner.dropAll();
    } else if (status === "unlocked" && preferences.getPreferencesSnapshot().threadAlerts != null) {
      alerts ??= startMobileThreadAlerts(
        {
          source: supervisor(),
          readEnvironmentThreads: (environmentId) =>
            Object.values(
              selectEnvironmentState(useStore.getState(), environmentId).sidebarThreadSummaryById,
            ),
          readPreferences: preferences.getPreferencesSnapshot,
          subscribePreferences: preferences.subscribePreferences,
          readVisibleThread: () => visibleChat,
          isBackgroundPushActive: backgroundAlerts.isConfirmed,
        },
        alertPlatform,
      );
    }
  };

  // --- The badge -------------------------------------------------------------

  const { setBadgeCounts, clearBadge } = device.pushKey ?? {};
  const badge = createAppBadge({
    native: setBadgeCounts && clearBadge ? { setBadgeCounts, clearBadge } : null,
    setBadgeCount: device.setBadge,
    onError: report("The app badge was not updated."),
  });
  const workspace = workspaceSource(core);
  const { queueStore } = core.composer.services;
  const badgeCounts = derived(appBadgeCounts);
  const queuedKeys = derived(
    ({ queues }: { readonly queues: Parameters<typeof getQueuedThreadKeys>[0] }) =>
      getQueuedThreadKeys(queues),
  );
  /** Null until this run first showed or cleared a badge. */
  let badgeShown: boolean | null = null;
  let badgeClock = Date.now();
  const followBadge = () => {
    const status = access.read();
    const { threadAlerts, sidebarAutoSettleAfterDays } = preferences.getPreferencesSnapshot();
    if (status === "hydrating" || threadAlerts === undefined) return;
    if (status === "locked" || threadAlerts !== true) {
      if (badgeShown !== false) void badge.clear();
      badgeShown = false;
      return;
    }
    badgeShown = true;
    badge.update(
      badgeCounts({
        source: {
          ...workspace.read(),
          localQueuedThreadIds: queuedKeys({ queues: queueStore.getState().queuesByThreadKey }),
          wokeSeenAtByThreadKey: core.wokeSeen.read(),
        },
        autoSettleAfterDays: sidebarAutoSettleAfterDays,
        nowMs: badgeClock,
      }),
    );
  };
  const startBadge = () => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const stop = subscribeAll(
      [
        access.subscribe,
        preferences.subscribePreferences,
        workspace.subscribe,
        core.wokeSeen.subscribe,
        (changed) => queueStore.subscribe(changed),
        (changed) =>
          every(BADGE_CLOCK_MS)(() => {
            badgeClock = Date.now();
            changed();
          }),
      ],
      () => {
        timer ??= setTimeout(() => {
          timer = null;
          followBadge();
        }, BADGE_DELAY_MS);
      },
    );
    followBadge();
    return () => {
      stop();
      if (timer !== null) clearTimeout(timer);
    };
  };

  // --- Push ------------------------------------------------------------------

  const startPush = () => {
    if (device.push === null) return () => undefined;
    let stop: (() => void) | null = null;
    let over = false;
    const run = () => {
      if (!over) stop ??= backgroundAlerts.start();
    };
    // Its switch was touched at some time: also turned off, there may be something to remove.
    const follow = () => {
      if (preferences.getPreferencesSnapshot().backgroundAlerts !== undefined) run();
    };
    const unsubscribe = preferences.subscribePreferences(follow);
    follow();
    void checkPushKeyAtLaunch({ custody, kv })
      .then(({ retireEarlierKey }) => {
        if (retireEarlierKey) run();
      })
      .catch(report("The push key install check failed."));
    return () => {
      over = true;
      unsubscribe();
      stop?.();
    };
  };

  // --- Responses -------------------------------------------------------------

  const responses = new Set<string>();

  return {
    device,
    backgroundAlerts,
    start: (): (() => void) => {
      const stops = [
        subscribeAll([access.subscribe, preferences.subscribePreferences], followAlerts),
        startBadge(),
        startPush(),
      ];
      followAlerts();
      return () => {
        for (const stop of stops) stop();
        alerts?.stop();
        alerts = null;
        runner.dropAll();
      };
    },
    /** The chat in front, or null. Its alerts stay quiet. */
    showChat: (ref: ScopedThreadRef | null): void => {
      visibleChat = ref;
    },
    /** Whether an alert that arrives while the app is in front shows. */
    showsInFront: (input: { readonly remote: boolean; readonly data: unknown }): boolean =>
      presentsInForeground({ ...input, isEnvironmentLive, visibleThread: visibleChat }),
    /**
     * Takes one response to a notification: starts its action, and answers with the link to the
     * chat it names. Null for one that was taken before.
     */
    respond: (route: NotificationRoute): string | null => {
      if (responses.has(route.responseKey)) return null;
      responses.add(route.responseKey);
      if (responses.size > MAX_RESPONSES) responses.delete(responses.values().next().value!);
      // Behind a locked gate the link waits for a sign-in; what was tapped does not.
      if (route.action !== null && access.read() !== "locked") {
        setPendingNotificationAction(route.ref, route.action, Date.now());
        runner.run(route.ref);
      }
      return threadAlertLinkPath(route.ref);
    },
  };
}

export type NotificationService = ReturnType<typeof createNotificationService>;

const serviceOf = new WeakMap<PhoneCore, NotificationService>();

/** The core's one notification service. */
export function notificationService(core: PhoneCore): NotificationService {
  const known = serviceOf.get(core);
  if (known !== undefined) return known;
  const service = createNotificationService(core);
  serviceOf.set(core, service);
  return service;
}
