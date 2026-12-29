import type { BackgroundAlerts } from "@ryco/client-runtime/notifications/push";
import { createPushKeyStore } from "@ryco/mobile-core/features/notifications/model/pushKeyStore";
import { createPhoneBackgroundAlerts } from "@ryco/mobile-core/features/notifications/phoneBackgroundAlerts";
import * as Notifications from "expo-notifications";

import {
  readLiveActivityPushToken,
  readLiveActivityPushToStartToken,
  subscribeLiveActivityPushToken,
} from "@ryco/mobile-core/features/widgets/model/liveActivityTokenStore";
import { isAppInFront, subscribeAppInFront } from "../../platform/appInFront";
import { readMobileNativePlatform, readMobilePushBuild } from "../../platform/config";
import { mobileKV } from "../../platform/kv";
import { createMobileConnectionRegistry } from "../../runtime/bootstrap";
import { getPreferencesSnapshot, subscribePreferences } from "../../state/preferencesStore";
import { readThreadAlertPermission } from "../threadAlerts";
import { ensureMobilePushKeyCustody, readMobileRycoPush } from "./pushKeyCustody";

/** APNs answers a registration within seconds; past this the token counts as unavailable. */
const DEVICE_TOKEN_TIMEOUT_MS = 30_000;

async function readDeviceToken(): Promise<string> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const token = await Promise.race([
      Notifications.getDevicePushTokenAsync(),
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () => reject(new Error("APNs gave no device token in time.")),
          DEVICE_TOKEN_TIMEOUT_MS,
        );
      }),
    ]);
    if (typeof token.data !== "string") throw new Error("APNs gave no device token.");
    return token.data.toLowerCase();
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function createMobileBackgroundAlerts(): BackgroundAlerts {
  const build = readMobilePushBuild();
  return createPhoneBackgroundAlerts({
    platform: readMobileNativePlatform(),
    personalTeamBuild: build.personalTeamBuild,
    topic: build.topic,
    apnsEnvironment: build.apnsEnvironment,
    pushKey: createPushKeyStore(readMobileRycoPush(), ensureMobilePushKeyCustody),
    kv: mobileKV,
    preferences: { getPreferencesSnapshot, subscribePreferences },
    supervisor: () => createMobileConnectionRegistry().driver.supervisor,
    notifications: { readPermission: readThreadAlertPermission, readDeviceToken },
    liveActivity: {
      readToken: readLiveActivityPushToken,
      readStartToken: readLiveActivityPushToStartToken,
      subscribe: subscribeLiveActivityPushToken,
    },
    app: {
      isActive: isAppInFront,
      subscribe: (listener) => subscribeAppInFront(() => listener()),
    },
    now: Date.now,
  });
}

let instance: BackgroundAlerts | null = null;

/** The app's background alerts, created on first use. */
export function getMobileBackgroundAlerts(): BackgroundAlerts {
  return (instance ??= createMobileBackgroundAlerts());
}
