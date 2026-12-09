import {
  hasThreadSystemNotifications,
  THREAD_NOTIFICATION_MODE_OPTIONS,
  threadNotificationModeOf,
  threadNotificationModePatch,
  type ThreadNotificationMode,
} from "@ryco/client-runtime/state/settings";
import { settingsMessages } from "@ryco/client-runtime/i18n/messages/settings";
import { DEFAULT_UNIFIED_SETTINGS } from "@ryco/contracts/settings";
import { useEffect, useState } from "react";

import { isElectron } from "../../env";
import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useTranslation } from "../../i18n";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { SettingResetButton, SettingsRow, SettingsSection } from "./settingsLayout";
import { SettingsSelect } from "./SettingsSelect";

const DEFAULT_MODE = threadNotificationModeOf(DEFAULT_UNIFIED_SETTINGS);

type BrowserNotificationPermission = NotificationPermission | "unsupported";

function readBrowserNotificationPermission(): BrowserNotificationPermission {
  return typeof Notification === "undefined" || !window.isSecureContext
    ? "unsupported"
    : Notification.permission;
}

/**
 * The browser's notification permission, read again when the user comes back
 * from its site settings. The desktop app shows its own notifications and
 * needs none.
 */
function useBrowserNotificationPermission() {
  const [permission, setPermission] = useState(readBrowserNotificationPermission);
  useEffect(() => {
    if (isElectron) return;
    const refresh = () => setPermission(readBrowserNotificationPermission());
    window.addEventListener("focus", refresh);
    return () => window.removeEventListener("focus", refresh);
  }, []);
  // Browsers only prompt from a user gesture, so callers run this from one.
  const request = () => {
    if (isElectron || readBrowserNotificationPermission() !== "default") return;
    Notification.requestPermission().then(setPermission, () =>
      setPermission(readBrowserNotificationPermission()),
    );
  };
  return { permission: isElectron ? null : permission, request };
}

const PERMISSION_NOTICE = {
  denied: "notifications.blocked",
  unsupported: "notifications.unsupported",
} as const satisfies Partial<Record<BrowserNotificationPermission, string>>;

function permissionNoticeKey(permission: BrowserNotificationPermission) {
  return permission === "denied" || permission === "unsupported"
    ? PERMISSION_NOTICE[permission]
    : null;
}

/** How thread alerts reach this device: the alert mode and in-app toasts. */
export function ThreadNotificationSettings({ scope }: { scope?: string }) {
  const t = useTranslation(settingsMessages);
  const mode = useSettings(threadNotificationModeOf);
  const toasts = useSettings((settings) => settings.threadNotificationToasts);
  const { updateSettings } = useUpdateSettings();
  const { permission, request } = useBrowserNotificationPermission();
  const wantsNotifications = hasThreadSystemNotifications(mode);
  const noticeKey = wantsNotifications && permission ? permissionNoticeKey(permission) : null;
  const permissionNotice = noticeKey ? t(noticeKey) : null;
  const modeOptions = THREAD_NOTIFICATION_MODE_OPTIONS.map((option) => ({
    value: option.value,
    label: t(`notifications.mode.${option.value}`),
  }));
  const alertsTitle = t("notifications.alertsTitle");
  const inAppTitle = t("notifications.inAppTitle");

  const changeMode = (next: ThreadNotificationMode) => {
    updateSettings(threadNotificationModePatch(next));
    if (hasThreadSystemNotifications(next)) request();
  };

  return (
    <SettingsSection title={t("notifications.title")} owner="client">
      <SettingsRow
        id="settings-thread-alerts"
        title={alertsTitle}
        description={t("notifications.alertsDescription")}
        owner="client"
        {...(scope ? { scope } : {})}
        status={permissionNotice ?? undefined}
        resetAction={
          mode !== DEFAULT_MODE ? (
            <SettingResetButton
              label={alertsTitle}
              onClick={() => updateSettings(threadNotificationModePatch(DEFAULT_MODE))}
            />
          ) : null
        }
        control={
          <>
            {wantsNotifications && permission === "default" ? (
              <Button type="button" size="xs" variant="outline" onClick={request}>
                {t("notifications.allow")}
              </Button>
            ) : null}
            <SettingsSelect
              value={mode}
              onValueChange={changeMode}
              options={modeOptions}
              ariaLabel={alertsTitle}
              width="lg"
            />
          </>
        }
      />
      <SettingsRow
        id="settings-in-app-alerts"
        title={inAppTitle}
        description={t("notifications.inAppDescription")}
        owner="client"
        {...(scope ? { scope } : {})}
        resetAction={
          toasts !== DEFAULT_UNIFIED_SETTINGS.threadNotificationToasts ? (
            <SettingResetButton
              label={inAppTitle}
              onClick={() =>
                updateSettings({
                  threadNotificationToasts: DEFAULT_UNIFIED_SETTINGS.threadNotificationToasts,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={toasts}
            onCheckedChange={(checked) =>
              updateSettings({ threadNotificationToasts: Boolean(checked) })
            }
            aria-label={t("notifications.inAppLabel")}
          />
        }
      />
    </SettingsSection>
  );
}
