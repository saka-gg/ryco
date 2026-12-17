import { useEffect, useState } from "react";
import type { DesktopBridge, DesktopLaunchAtLoginState } from "@ryco/contracts";
import { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";

import { useTranslation } from "../../i18n";
import { createVisibilityAwarePoller } from "../../lib/visibilityPolling";
import { webAppLifecycle } from "../../platform/appLifecycle";
import { Button } from "../ui/button";
import { Switch } from "../ui/switch";
import { desktopDeviceKind } from "./desktopKeepAwake.logic";
import {
  DESKTOP_LAUNCH_AT_LOGIN_ROW_ID,
  describeDesktopLaunchAtLogin,
  launchAtLoginRequestRefused,
} from "./desktopLaunchAtLogin.logic";
import { SettingsRow } from "./settingsLayout";

/**
 * The item can be turned off outside Ryco (System Settings, Task Manager, the desktop's startup
 * tool); reading it back is cheap, so re-read while the page is visible.
 */
const LAUNCH_AT_LOGIN_POLL_MS = 30_000;

/** Whether this desktop opens in the background when someone signs in to the machine. */
export function DesktopLaunchAtLoginRow({
  desktopBridge,
}: {
  readonly desktopBridge: Pick<
    DesktopBridge,
    "getLaunchAtLoginState" | "setLaunchAtLogin" | "openLaunchAtLoginSettings"
  >;
}) {
  const t = useTranslation(settingsComputerUseMessages);
  const [state, setState] = useState<DesktopLaunchAtLoginState | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const deviceKind = desktopDeviceKind(typeof navigator === "undefined" ? "" : navigator.platform);
  const read = desktopBridge.getLaunchAtLoginState;
  const write = desktopBridge.setLaunchAtLogin;
  const openSettings = desktopBridge.openLaunchAtLoginSettings;

  useEffect(() => {
    if (!read) return;
    const poller = createVisibilityAwarePoller({
      lifecycle: webAppLifecycle,
      run: async () => setState(await read()),
      resolveDelayMs: () => LAUNCH_AT_LOGIN_POLL_MS,
    });
    return () => poller.stop();
  }, [read]);

  const change = async (enabled: boolean) => {
    if (!write) return;
    setSaving(true);
    setError(null);
    // No try/finally: React Compiler cannot lower a `finally` clause.
    const next = await write(enabled).catch(() => null);
    setSaving(false);
    if (next === null) {
      setError(t("launchAtLogin.changeFailed"));
      return;
    }
    setState(next);
    if (launchAtLoginRequestRefused(enabled, next)) setError(t("launchAtLogin.notAccepted"));
  };

  // Hidden until the app answers, and for good where it cannot register (a development run).
  if (!read || !write || state === null || !state.supported) return null;

  const title = t("launchAtLogin.title");
  return (
    <SettingsRow
      id={DESKTOP_LAUNCH_AT_LOGIN_ROW_ID}
      title={title}
      description={describeDesktopLaunchAtLogin(state, deviceKind, t)}
      status={
        <>
          {error ? <span className="block text-destructive">{error}</span> : null}
          {state.requiresApproval && openSettings ? (
            <Button
              className="mt-2"
              size="xs"
              variant="outline"
              onClick={() => void openSettings().catch(() => undefined)}
            >
              {t("launchAtLogin.openSettings")}
            </Button>
          ) : null}
        </>
      }
      control={
        <Switch
          checked={state.enabled}
          disabled={saving}
          onCheckedChange={(checked) => void change(Boolean(checked))}
          aria-label={title}
        />
      }
    />
  );
}
