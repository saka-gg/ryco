import type { DesktopLaunchAtLoginState } from "@ryco/contracts";
import type { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";

import type { Translator } from "../../i18n";
import type { DesktopDeviceKind } from "./desktopKeepAwake.logic";

type ComputerUseTranslator = Translator<typeof settingsComputerUseMessages.source>;

/** The row's element id, which the settings search result jumps to. */
export const DESKTOP_LAUNCH_AT_LOGIN_ROW_ID = "desktop-launch-at-login";

/** One sentence for the row: what happens when someone signs in to this machine. */
export function describeDesktopLaunchAtLogin(
  state: DesktopLaunchAtLoginState | null,
  kind: DesktopDeviceKind,
  t: ComputerUseTranslator,
): string {
  if (state === null) return t("keepAwake.loading");
  if (state.requiresApproval) return t("launchAtLogin.state.needsApproval");
  const device = t(`keepAwake.device.${kind}`);
  return state.enabled
    ? t("launchAtLogin.state.on", { device })
    : t("launchAtLogin.state.off", { device });
}

/**
 * Whether the system ignored a request to turn the item on. A macOS item waiting for approval was
 * accepted: the row already says where to allow it.
 */
export function launchAtLoginRequestRefused(
  requested: boolean,
  result: DesktopLaunchAtLoginState,
): boolean {
  return requested && !result.enabled && !result.requiresApproval;
}
