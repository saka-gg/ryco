import type { NativePushEnvironment } from "@ryco/contracts/push-hub";

import type { NotificationCategoryDefinition } from "../features/notifications/model/notificationActions.ts";
import type { RycoPushNativeModule } from "../features/notifications/model/pushKeyStore.ts";
import type { HostServices } from "./services.ts";

type Services = Pick<HostServices, "notifications" | "push-key">;

/** The push this build was signed for; null where it was signed without. */
export interface PushBuild {
  /** The bundle id, which is the APNs topic. */
  readonly topic: string;
  readonly environment: NativePushEnvironment;
}

/** The phone's notifications, as the core uses them. */
export interface NotificationDevice {
  readonly push: PushBuild | null;
  /** Shared with the notification service extension; null in a build without push. */
  readonly pushKey: RycoPushNativeModule | null;
  readonly readPermission: () => Promise<boolean>;
  readonly requestPermission: () => Promise<boolean>;
  readonly setCategories: (
    categories: ReadonlyArray<NotificationCategoryDefinition>,
  ) => Promise<void>;
  readonly present: (alert: Parameters<Services["notifications"]["present"]>[0]) => Promise<void>;
  /** The APNs token, hex. */
  readonly readDeviceToken: () => Promise<string>;
  readonly subscribeDeviceToken: (listener: () => void) => () => void;
  /** The plain badge, for a build without push. */
  readonly setBadge: (count: number) => Promise<void>;
}

/** The device over the host's services; `deviceTokenChanged` is what its signal calls. */
export function createNotificationDevice(
  services: Services,
  push: PushBuild | null,
): { readonly device: NotificationDevice; readonly deviceTokenChanged: () => void } {
  const { notifications, "push-key": key } = services;
  const tokenListeners = new Set<() => void>();
  return {
    deviceTokenChanged: () => {
      for (const listener of [...tokenListeners]) listener();
    },
    device: {
      push,
      pushKey:
        push === null
          ? null
          : {
              isAvailable: () => true,
              ensureKey: () => key.ensure({}),
              readKey: async () => (await key.read({})).key,
              setRegistration: async (enrollmentId, sound) =>
                void (await key.setRegistration({ enrollmentId, sound })),
              deleteKey: async () => void (await key.delete({})),
              readAlertExcerpt: async (environmentId, threadId) =>
                (await key.readExcerpt({ environmentId, threadId })).value,
              removeAlertExcerpt: async (environmentId, threadId) =>
                void (await key.removeExcerpt({ environmentId, threadId })),
              setBadgeCounts: async (live, listed) =>
                (await key.setBadgeCounts({ live, listed })).total,
              clearBadge: async () => void (await key.clearBadge({})),
            },
      readPermission: async () => (await notifications.readPermission({})).granted,
      requestPermission: async () => (await notifications.requestPermission({})).granted,
      setCategories: async (categories) =>
        void (await notifications.setCategories({
          categories: categories.map(({ identifier, actions }) => ({
            id: identifier,
            actions: actions.map((action) => ({
              id: action.identifier,
              title: action.buttonTitle,
              input: action.textInput
                ? {
                    buttonTitle: action.textInput.submitButtonTitle,
                    placeholder: action.textInput.placeholder,
                  }
                : null,
              authenticationRequired: action.options.isAuthenticationRequired === true,
              destructive: action.options.isDestructive === true,
            })),
          })),
        })),
      present: async (alert) => void (await notifications.present(alert)),
      readDeviceToken: async () => (await notifications.deviceToken({})).token.toLowerCase(),
      subscribeDeviceToken: (listener) => {
        tokenListeners.add(listener);
        return () => {
          tokenListeners.delete(listener);
        };
      },
      setBadge: async (count) => void (await notifications.setBadge({ count })),
    },
  };
}
