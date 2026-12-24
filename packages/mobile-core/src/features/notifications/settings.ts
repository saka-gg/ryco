import { hostedHubStore } from "@ryco/client-runtime/authorization";
import { wantedThreadAlertKinds } from "@ryco/client-runtime/state/settings";
import type { PushAlertKind } from "@ryco/contracts/push";

import type { TopicSource } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { notificationsContract } from "./contract.ts";
import {
  ALERT_KIND_ROWS,
  ALERT_SOUND_LABEL,
  ALERTS_BLOCKED_DETAIL,
  BACKGROUND_ALERTS_LABEL,
  THREAD_ALERTS_DETAIL,
  THREAD_ALERTS_LABEL,
  withAlertKind,
} from "./model/alertSettings.ts";
import { describeBackgroundAlerts } from "./model/backgroundAlertsModel.ts";
import type { NotificationService } from "./service.ts";

/** The switches; a kind of alert goes by its own name. */
export const ALERT_OPTIONS = [
  "thread-alerts",
  "sound",
  "background",
  "approval",
  "input",
  "plan-ready",
  "completed",
  "failed",
  "stopped",
] as const;
export type AlertOption = (typeof ALERT_OPTIONS)[number];

type SettingsTopic = (typeof notificationsContract)["topics"]["settings"];

/** The switches that need the system's permission, and the preference each one is. */
const PERMITTED = {
  "thread-alerts": "threadAlerts",
  background: "backgroundAlerts",
} as const;
type Permitted = keyof typeof PERMITTED;

export function createAlertSettings(core: PhoneCore, service: NotificationService) {
  const { preferences, platform } = core;
  const { device, backgroundAlerts } = service;
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };

  /** Notifications are off for Ryco in the system's settings. */
  let blocked = false;
  const requesting = new Set<Permitted>();
  /** The last flip of a switch wins over a permission answer still on its way. */
  const flips: Record<Permitted, number> = { "thread-alerts": 0, background: 0 };

  const checkPermission = () => {
    if (!blocked && preferences.getPreferencesSnapshot().threadAlerts !== true) return;
    void device
      .readPermission()
      .then((granted) => {
        blocked = !granted;
        changed();
      })
      .catch(() => undefined);
  };

  /** Turns on what needs the permission once it is there, and leaves it off when it is refused. */
  const setPermitted = async (option: Permitted, isOn: boolean): Promise<void> => {
    const flip = (flips[option] += 1);
    const name = PERMITTED[option];
    if (!isOn) {
      requesting.delete(option);
      if (option === "thread-alerts") blocked = false;
      preferences.updatePreferences({ [name]: false });
      changed();
      return;
    }
    requesting.add(option);
    changed();
    const granted = await device.requestPermission().catch(() => false);
    if (flip !== flips[option]) return;
    requesting.delete(option);
    blocked = !granted;
    if (granted) preferences.updatePreferences({ [name]: true });
    changed();
  };

  const setOption = async (option: AlertOption, isOn: boolean): Promise<void> => {
    if (option === "thread-alerts" || option === "background") {
      return await setPermitted(option, isOn);
    }
    if (option === "sound") {
      preferences.updatePreferences({ threadAlertSound: isOn });
      return;
    }
    const { mutedAlertKinds } = preferences.getPreferencesSnapshot();
    preferences.updatePreferences({
      mutedAlertKinds: withAlertKind(mutedAlertKinds, option satisfies PushAlertKind, isOn),
    });
  };

  const topic = (): TopicSource<SettingsTopic> => ({
    read: () => {
      const values = preferences.getPreferencesSnapshot();
      const alertsOn = values.threadAlerts === true;
      const sections = [
        {
          id: "alerts",
          title: "Alerts",
          rows: [
            {
              id: "thread-alerts" as AlertOption,
              title: THREAD_ALERTS_LABEL,
              detail: blocked ? ALERTS_BLOCKED_DETAIL : (THREAD_ALERTS_DETAIL as string | null),
              isOn: alertsOn || requesting.has("thread-alerts"),
              enabled: true,
            },
          ],
        },
      ];
      if (alertsOn) {
        const { rows } = sections[0]!;
        rows.push({
          id: "sound",
          title: ALERT_SOUND_LABEL,
          detail: null,
          isOn: values.threadAlertSound === true,
          enabled: true,
        });
        const { nodes } = hostedHubStore.getState();
        const row = describeBackgroundAlerts(
          backgroundAlerts.getSnapshot(),
          (environmentId) =>
            nodes.find((node) => node.environmentId === environmentId)?.label ?? "a machine",
        );
        const isOn = values.backgroundAlerts === true || requesting.has("background");
        if (row.visible) {
          rows.push({
            id: "background",
            title: BACKGROUND_ALERTS_LABEL,
            detail: row.detail,
            isOn,
            enabled: isOn || row.canEnable,
          });
        }
        const wanted = new Set(wantedThreadAlertKinds(values.mutedAlertKinds));
        sections.push({
          id: "kinds",
          title: "Alert me about",
          rows: ALERT_KIND_ROWS.map(({ kind, label, detail }) => ({
            id: kind,
            title: label,
            detail,
            isOn: wanted.has(kind),
            enabled: true,
          })),
        });
      }
      return {
        state: { openSettingsLabel: blocked ? "Open iOS Settings" : null },
        lists: { sections },
      };
    },
    subscribe: (onChange) => {
      checkPermission();
      // Reads the Hub's capability, nothing more.
      void backgroundAlerts.checkAvailability().catch(() => undefined);
      return subscribeAll(
        [
          preferences.subscribePreferences,
          backgroundAlerts.subscribe,
          (listener) => hostedHubStore.subscribe(listener),
          // The permission can only change in the system's settings, outside the app.
          (_listener) =>
            platform.appLifecycle.subscribe((event) => {
              if (event === "foreground") checkPermission();
            }),
          (listener) => {
            listeners.add(listener);
            return () => {
              listeners.delete(listener);
            };
          },
        ],
        onChange,
      );
    },
  });

  return { topic, setOption };
}
