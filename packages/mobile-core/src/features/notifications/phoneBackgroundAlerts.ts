import { getHostedHubApi, hostedHubStore } from "@ryco/client-runtime/authorization";
import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import {
  createBackgroundAlerts,
  type BackgroundAlerts,
  type BackgroundAlertsAccount,
  type BackgroundAlertsConnection,
  type BackgroundAlertsPorts,
  type PushKeyStore,
} from "@ryco/client-runtime/notifications/push";
import type { KVService } from "@ryco/client-runtime/platform";
import type { NativePushEnvironment } from "@ryco/contracts/push-hub";

import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import {
  getMobileNativeE2eeEnrollmentState,
  subscribeMobileNativeE2eeEnrollment,
} from "../../hostedHub/e2eeEnrollment.ts";
import {
  resolveLaunchAccountStatus,
  subscribeHubLaunchState,
} from "../../hostedHub/retainedSessionAccess.ts";
import type { PreferencesStore } from "../../preferences/preferences.ts";
import { backgroundAlertsSupport } from "./model/backgroundAlertsModel.ts";
import {
  createEarlierInstallKeyMemo,
  createHubRemovalMarker,
  createNodeRegistrationsMemo,
} from "./model/pushMemos.ts";

const adapted = new WeakMap<EnvironmentConnection, BackgroundAlertsConnection>();

/** One stable view per connection: background alerts compare them by identity. */
function adaptConnection(connection: EnvironmentConnection): BackgroundAlertsConnection {
  let view = adapted.get(connection);
  if (view === undefined) {
    view = {
      environmentId: connection.environmentId,
      viaHub: connection.knownEnvironment.source === "hub-hosted",
      readReady: () => connection.shellSnapshotReadiness.read(),
      subscribeReady: (listener) => connection.shellSnapshotReadiness.subscribe(listener),
      push: connection.client.push,
    };
    adapted.set(connection, view);
  }
  return view;
}

function readAccount(): BackgroundAlertsAccount {
  const state = hostedHubStore.getState();
  // Until the launch check has answered, the store's starting `signed-out` is
  // no sign-out: what is owed to the account must not be dropped on it.
  if (resolveLaunchAccountStatus(state.accountStatus) === "signed-out") {
    return { status: "signed-out" };
  }
  if (state.accountStatus !== "authenticated" || state.account === null) {
    return { status: "pending" };
  }
  const enrollment = getMobileNativeE2eeEnrollmentState();
  return {
    status: "signed-in",
    accountId: state.account.id,
    enrollmentId:
      enrollment.status === "ready" ? (enrollment.ready?.enrollment.enrollmentId ?? null) : null,
  };
}

/** What background alerts need of the app they run in. */
export interface PhoneBackgroundAlertsPorts {
  readonly platform: string;
  /** Signed with a free Personal Team, which Apple gives no push. */
  readonly personalTeamBuild: boolean;
  /** Null without the bundle id, which is the APNs topic. */
  readonly topic: string | null;
  readonly apnsEnvironment: NativePushEnvironment;
  readonly pushKey: PushKeyStore;
  readonly kv: KVService;
  readonly preferences: Pick<PreferencesStore, "getPreferencesSnapshot" | "subscribePreferences">;
  readonly supervisor: () => Pick<
    PhoneConnectionRegistry["driver"]["supervisor"],
    "list" | "subscribe"
  >;
  readonly notifications: BackgroundAlertsPorts["notifications"];
  readonly liveActivity?: NonNullable<BackgroundAlertsPorts["liveActivity"]>;
  /**
   * The same test thread alerts use: whenever they would defer to push, the node must already
   * hear that the app is not in front. A Notification Center pull is no leaving.
   */
  readonly app: BackgroundAlertsPorts["app"];
  readonly now: () => number;
}

/**
 * Background alerts of a phone (`docs/push-alerts.md`), over the Hub account, the connections and
 * the preferences both phone apps share. The registration policy is `createBackgroundAlerts`.
 */
export function createPhoneBackgroundAlerts(ports: PhoneBackgroundAlertsPorts): BackgroundAlerts {
  return createBackgroundAlerts({
    support: backgroundAlertsSupport({
      platform: ports.platform,
      personalTeamBuild: ports.personalTeamBuild,
      keyStoreAvailable: ports.pushKey.available && ports.topic !== null,
    }),
    build: {
      platform: "ios",
      topic: ports.topic ?? "",
      apnsEnvironment: ports.apnsEnvironment,
    },
    preferences: {
      read: () => {
        const preferences = ports.preferences.getPreferencesSnapshot();
        return {
          enabled: preferences.threadAlerts === true && preferences.backgroundAlerts === true,
          sound: preferences.threadAlertSound === true,
          // The node sends only the rest (`effectivePushKinds`).
          mutedKinds: preferences.mutedAlertKinds ?? [],
          // A build without Live Activities asks for none, whatever a synced preference says.
          liveActivity:
            ports.liveActivity !== undefined && preferences.liveActivitiesEnabled === true,
          liveActivityStart:
            ports.liveActivity !== undefined && preferences.liveActivityStartByPush === true,
        };
      },
      subscribe: ports.preferences.subscribePreferences,
    },
    account: {
      read: readAccount,
      subscribe: (listener) => {
        const unsubscribeHub = hostedHubStore.subscribe(listener);
        const unsubscribeLaunch = subscribeHubLaunchState(listener);
        const unsubscribeEnrollment = subscribeMobileNativeE2eeEnrollment(listener);
        return () => {
          unsubscribeHub();
          unsubscribeLaunch();
          unsubscribeEnrollment();
        };
      },
    },
    hub: getHostedHubApi,
    connections: {
      list: () => ports.supervisor().list().map(adaptConnection),
      subscribe: (listener) => ports.supervisor().subscribe(listener),
    },
    pushKey: ports.pushKey,
    ...(ports.liveActivity === undefined ? {} : { liveActivity: ports.liveActivity }),
    hubRemoval: createHubRemovalMarker(ports.kv),
    earlierInstallKey: createEarlierInstallKeyMemo(ports.kv, ports.now),
    nodeRegistrations: createNodeRegistrationsMemo(ports.kv),
    notifications: ports.notifications,
    app: ports.app,
    timers: {
      setInterval: (callback, ms) => setInterval(callback, ms),
      clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
    },
    now: ports.now,
    onError: (context, error) => {
      console.warn(context, { error: error instanceof Error ? error.message : String(error) });
    },
  });
}
