import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import {
  NOTIFICATION_CATEGORIES,
  notificationCategoryForKind,
  notificationRouteOf,
} from "@ryco/mobile-core/features/notifications/model/notificationActions";
import type { MobileThreadAlertsPlatform } from "@ryco/mobile-core/features/notifications/model/threadAlertDelivery";
import {
  presentsInForeground,
  threadAlertLinkPath,
} from "@ryco/mobile-core/features/notifications/model/threadAlerts";
import * as Linking from "expo-linking";
import * as Notifications from "expo-notifications";
import { Platform } from "react-native";

import { requestSavedThreadBody } from "@ryco/mobile-core/persistence/savedThreadBodies";
import { isAppInFront } from "../platform/appInFront";

export { startMobileThreadAlerts } from "@ryco/mobile-core/features/notifications/model/threadAlertDelivery";

const THREAD_ALERT_CHANNEL_ID = "thread-alerts";

let threadAlertChannel: Promise<void> | null = null;
let threadAlertCategories: Promise<void> | null = null;

/**
 * Registers the alert categories and their actions (`notificationActions.ts`). iOS keeps them
 * across launches; the push extension sets the same identifiers on the alerts it opens.
 */
function ensureThreadAlertCategories(): Promise<void> {
  threadAlertCategories ??= (async () => {
    // One at a time: each call reads iOS's category set and writes it back with its own, so
    // calls in parallel keep only the last one.
    for (const category of NOTIFICATION_CATEGORIES) {
      await Notifications.setNotificationCategoryAsync(
        category.identifier,
        category.actions.map((action) => ({
          ...action,
          options: { ...action.options },
          ...(action.textInput ? { textInput: { ...action.textInput } } : {}),
        })),
      );
    }
  })().catch((error: unknown) => {
    threadAlertCategories = null;
    throw error;
  });
  return threadAlertCategories;
}

/** Android posts through a channel, which must exist before it may ask to notify. */
function ensureThreadAlertChannel(): Promise<void> {
  if (Platform.OS !== "android") return Promise.resolve();
  threadAlertChannel ??= Notifications.setNotificationChannelAsync(THREAD_ALERT_CHANNEL_ID, {
    name: "Thread alerts",
    importance: Notifications.AndroidImportance.HIGH,
  }).then(
    () => undefined,
    (error: unknown) => {
      threadAlertChannel = null;
      throw error;
    },
  );
  return threadAlertChannel;
}

export function createExpoThreadAlertsPlatform(
  options: {
    /** The app holds a live connection to this machine. */
    readonly isEnvironmentLive?: (environmentId: EnvironmentId) => boolean;
    /** The thread on screen: an alert for it stays quiet while the app is in front. */
    readonly readVisibleThread?: () => ScopedThreadRef | null;
  } = {},
): MobileThreadAlertsPlatform {
  /** Responses already routed: the one that launched the app also arrives as an event. */
  const routed = new Set<string>();
  return {
    // The test push presence uses (`isAppInFront`), so the two never disagree.
    isAppActive: isAppInFront,
    prepare: () =>
      Promise.all([ensureThreadAlertChannel(), ensureThreadAlertCategories()]).then(
        () => undefined,
      ),
    present: async (alert) => {
      await Notifications.scheduleNotificationAsync({
        identifier: alert.identifier,
        content: {
          title: alert.title,
          // iOS shows it between the title and the body; Android as the notification's subtext.
          ...(alert.subtitle === null ? {} : { subtitle: alert.subtitle }),
          body: alert.body,
          // Always set: left out, the default sound plays.
          sound: alert.sound,
          categoryIdentifier: notificationCategoryForKind(alert.kind),
          data: {
            environmentId: alert.ref.environmentId,
            threadId: alert.ref.threadId,
            kind: alert.kind,
            ...(alert.turnId === null ? {} : { turnId: alert.turnId }),
            // The approval an Approve or Deny on this alert answers, and no other.
            ...(alert.approvalRequestId === null ? {} : { requestId: alert.approvalRequestId }),
          },
        },
        trigger: Platform.OS === "android" ? { channelId: THREAD_ALERT_CHANNEL_ID } : null,
      });
    },
    presentInForeground: () => {
      Notifications.setNotificationHandler({
        // The notification's own sound setting decides; refusing sound here
        // would also hide the banner on Android.
        handleNotification: async (notification) => {
          // Typed as a trigger input; a delivered push carries `{ type: "push" }`.
          const trigger: unknown = notification.request.trigger;
          const show = presentsInForeground({
            remote:
              typeof trigger === "object" &&
              trigger !== null &&
              (trigger as { readonly type?: unknown }).type === "push",
            data: notification.request.content.data,
            isEnvironmentLive: options.isEnvironmentLive ?? (() => false),
            visibleThread: options.readVisibleThread?.() ?? null,
          });
          return {
            shouldShowBanner: show,
            shouldShowList: show,
            shouldPlaySound: show,
            shouldSetBadge: false,
          };
        },
      });
      return () => Notifications.setNotificationHandler(null);
    },
    subscribeOpened: (listener) => {
      const open = (response: Notifications.NotificationResponse | null) => {
        if (response === null) return;
        const route = notificationRouteOf(response);
        if (route === null || routed.has(route.responseKey)) return;
        routed.add(route.responseKey);
        Notifications.clearLastNotificationResponse();
        listener(route);
      };
      open(Notifications.getLastNotificationResponse());
      const subscription = Notifications.addNotificationResponseReceivedListener(open);
      return () => subscription.remove();
    },
    openThread: (ref) => {
      // The thread's saved body (text, open cards) is read while it opens.
      requestSavedThreadBody(ref.environmentId, ref.threadId);
      // Alerts run outside the workspace navigator; the app's own deep link
      // reaches it, through the access gate when that locked meanwhile.
      void Linking.openURL(Linking.createURL(threadAlertLinkPath(ref))).catch(() => undefined);
    },
  };
}

/** Whether this device lets Ryco post notifications. */
export async function readThreadAlertPermission(): Promise<boolean> {
  return (await Notifications.getPermissionsAsync()).granted;
}

/**
 * Asks to post notifications, from the switch that turns alerts on. A
 * notification tapped while alerts were off is forgotten first, so turning
 * them on does not open its thread now.
 */
export async function requestThreadAlertPermission(): Promise<boolean> {
  Notifications.clearLastNotificationResponse();
  await ensureThreadAlertChannel();
  const permission = await Notifications.requestPermissionsAsync({
    // The badge counts what needs the person (`badge/AppBadgeFeed`).
    ios: { allowAlert: true, allowSound: true, allowBadge: true },
  });
  return permission.granted;
}
