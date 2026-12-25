import { hostedHubStore } from "@ryco/client-runtime/authorization";
import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { wantedThreadAlertKinds } from "@ryco/client-runtime/state/settings";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import type { PhoneCore } from "../../../runtime.ts";
import { alertKindRows, withAlertKind } from "../../notifications/model/alertSettings.ts";
import { describeBackgroundAlerts } from "../../notifications/model/backgroundAlertsModel.ts";
import { notificationService } from "../../notifications/service.ts";
import {
  readLiveActivityStartOffered,
  subscribeLiveActivityPushToken,
} from "../../widgets/model/liveActivityTokenStore.ts";
import { widgetService } from "../../widgets/service.ts";
import { openRow, switchRow, type SettingsPage } from "../page.ts";

/** The switches that need the system's permission, and the preference each one is. */
const PERMITTED = {
  "thread-alerts": "threadAlerts",
  background: "backgroundAlerts",
} as const;
type Permitted = keyof typeof PERMITTED;

/** What alerts this phone. */
export function notificationsPage(core: PhoneCore): SettingsPage {
  const { preferences, platform } = core;
  const { device, backgroundAlerts } = notificationService(core);
  const { isCardAllowed, subscribeCardAllowed } = widgetService(core);
  const system = createCell<{
    /** Notifications are off for Ryco in the system's settings. */
    readonly blocked: boolean;
    readonly requesting: ReadonlySet<Permitted>;
  }>({ blocked: false, requesting: new Set() });
  const update = (patch: Partial<ReturnType<typeof system.read>>) =>
    system.write({ ...system.read(), ...patch });
  const setRequesting = (option: Permitted, isRequesting: boolean) => {
    const requesting = new Set(system.read().requesting);
    if (isRequesting) requesting.add(option);
    else requesting.delete(option);
    update({ requesting });
  };
  /** The last flip of a switch wins over a permission answer still on its way. */
  const flips: Record<Permitted, number> = { "thread-alerts": 0, background: 0 };

  const checkPermission = () => {
    const { threadAlerts } = preferences.getPreferencesSnapshot();
    if (!system.read().blocked && threadAlerts !== true) return;
    void device
      .readPermission()
      .then((granted) => update({ blocked: !granted }))
      .catch(() => undefined);
  };

  /** Turns on what needs the permission once it is there, and leaves it off when it is refused. */
  const setPermitted = (option: Permitted) => async (isOn: boolean) => {
    const flip = (flips[option] += 1);
    const name = PERMITTED[option];
    setRequesting(option, isOn);
    if (!isOn) {
      if (option === "thread-alerts") update({ blocked: false });
      preferences.updatePreferences({ [name]: false });
      return;
    }
    const granted = await device.requestPermission().catch(() => false);
    if (flip !== flips[option]) return;
    update({ blocked: !granted });
    if (granted) preferences.updatePreferences({ [name]: true });
    setRequesting(option, false);
  };

  return {
    read: () => {
      const t = i18n.translator(i18n.getSnapshot(), mobileSettingsMessages);
      const values = preferences.getPreferencesSnapshot();
      const { blocked, requesting } = system.read();
      const alertsOn = values.threadAlerts === true;
      const background = describeBackgroundAlerts(
        backgroundAlerts.getSnapshot(),
        (environmentId) =>
          hostedHubStore.getState().nodes.find((node) => node.environmentId === environmentId)
            ?.label ?? t("machines.unnamed"),
        t,
      );
      const isBackgroundOn = values.backgroundAlerts === true || requesting.has("background");
      const wanted = new Set(wantedThreadAlertKinds(values.mutedAlertKinds));
      return {
        title: t("list.notifications"),
        sections: [
          {
            id: "alerts",
            title: t("notifications.alerts"),
            rows: [
              switchRow({
                id: "thread-alerts",
                label: t("notifications.threadAlerts"),
                detail: blocked
                  ? t("notifications.blocked")
                  : t("notifications.threadAlertsDetail"),
                isOn: alertsOn || requesting.has("thread-alerts"),
                set: setPermitted("thread-alerts"),
              }),
              ...(blocked
                ? [
                    openRow({
                      id: "system-settings",
                      label: t("notifications.openSystemSettings"),
                      target: { kind: "system-notifications" },
                    }),
                  ]
                : []),
              ...(alertsOn
                ? [
                    switchRow({
                      id: "sound",
                      label: t("notifications.sound"),
                      isOn: values.threadAlertSound === true,
                      set: (threadAlertSound) =>
                        preferences.updatePreferences({ threadAlertSound }),
                    }),
                  ]
                : []),
              ...(alertsOn && background.visible
                ? [
                    switchRow({
                      id: "background",
                      label: t("notifications.background"),
                      detail: background.detail,
                      isOn: isBackgroundOn,
                      isEnabled: isBackgroundOn || background.canEnable,
                      set: setPermitted("background"),
                    }),
                  ]
                : []),
            ],
          },
          ...(alertsOn
            ? [
                {
                  id: "kinds",
                  title: t("notifications.kinds"),
                  rows: alertKindRows(t).map(({ kind, label, detail }) =>
                    switchRow({
                      id: kind,
                      label,
                      detail,
                      isOn: wanted.has(kind),
                      set: (isOn) =>
                        preferences.updatePreferences({
                          mutedAlertKinds: withAlertKind(
                            preferences.getPreferencesSnapshot().mutedAlertKinds,
                            kind,
                            isOn,
                          ),
                        }),
                    }),
                  ),
                },
              ]
            : []),
          {
            id: "lock-screen",
            title: t("notifications.lockScreen"),
            rows: [
              switchRow({
                id: "live-activity",
                label: t("notifications.liveActivity"),
                detail: isCardAllowed()
                  ? t("notifications.liveActivityDetail")
                  : t("notifications.liveActivityBlocked"),
                isOn: values.liveActivitiesEnabled === true && isCardAllowed(),
                isEnabled: isCardAllowed() || values.liveActivitiesEnabled === true,
                set: (liveActivitiesEnabled) =>
                  preferences.updatePreferences({ liveActivitiesEnabled }),
              }),
              ...(values.liveActivitiesEnabled === true &&
              isCardAllowed() &&
              readLiveActivityStartOffered()
                ? [
                    switchRow({
                      id: "live-activity-start",
                      label: t("notifications.liveActivityStart"),
                      detail: t("notifications.liveActivityStartDetail"),
                      isOn: values.liveActivityStartByPush === true,
                      set: (liveActivityStartByPush) =>
                        preferences.updatePreferences({ liveActivityStartByPush }),
                    }),
                  ]
                : []),
            ],
          },
        ],
      };
    },
    subscribe: (changed) => {
      checkPermission();
      // Reads the Hub's capability, nothing more.
      void backgroundAlerts.checkAvailability().catch(() => undefined);
      return subscribeAll(
        [
          system.subscribe,
          backgroundAlerts.subscribe,
          subscribeCardAllowed,
          subscribeLiveActivityPushToken,
          (listener) => hostedHubStore.subscribe(listener),
          // The permission can only change in the system's settings, outside the app.
          () =>
            platform.appLifecycle.subscribe((event) => {
              if (event === "foreground") checkPermission();
            }),
        ],
        changed,
      );
    },
  };
}
