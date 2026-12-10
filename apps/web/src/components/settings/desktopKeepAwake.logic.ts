import type { DesktopKeepAwakeMode, DesktopKeepAwakeState } from "@ryco/contracts";
import type { settingsComputerUseMessages } from "@ryco/client-runtime/i18n/messages/settingsComputerUse";

import type { Translator } from "../../i18n";
import { isMacPlatform } from "../../lib/utils";

type ComputerUseTranslator = Translator<typeof settingsComputerUseMessages.source>;

/** The machine the row names: "this Mac" on macOS, "this computer" everywhere else. */
export type DesktopDeviceKind = "mac" | "computer";

export function desktopDeviceKind(platform: string): DesktopDeviceKind {
  return isMacPlatform(platform) ? "mac" : "computer";
}

/**
 * The row's element id: the settings search result jumps to it, because the row's title names
 * the device ("this Mac") and so never equals the search entry's title.
 */
export const DESKTOP_KEEP_AWAKE_ROW_ID = "desktop-keep-awake";

export const DESKTOP_KEEP_AWAKE_MODES = [
  "off",
  "reachable",
  "reachable-or-working",
] as const satisfies ReadonlyArray<DesktopKeepAwakeMode>;

export function desktopKeepAwakeModeOptions(t: ComputerUseTranslator): ReadonlyArray<{
  readonly value: DesktopKeepAwakeMode;
  readonly label: string;
}> {
  return DESKTOP_KEEP_AWAKE_MODES.map((value) => ({
    value,
    label: t(`keepAwake.mode.${value}`),
  }));
}

/** One sentence for the keep-awake row: what Ryco is doing right now, and why. */
export function describeDesktopKeepAwake(
  state: DesktopKeepAwakeState | null,
  kind: DesktopDeviceKind,
  t: ComputerUseTranslator,
): string {
  if (state === null) return t("keepAwake.loading");
  // The object form ("this Mac") fills every sentence but the first, whose subject it is.
  const device = t(`keepAwake.device.${kind}`);
  if (state.mode === "off") {
    return t("keepAwake.state.off", { device: t(`keepAwake.deviceSubject.${kind}`) });
  }
  const wanted = state.reachable || (state.mode === "reachable-or-working" && state.agentWorking);
  if (!wanted) {
    return state.mode === "reachable-or-working"
      ? t("keepAwake.state.waitingOrWorking", { device })
      : t("keepAwake.state.waiting", { device });
  }
  if (state.onBattery) return t("keepAwake.state.onBattery", { device });
  if (state.active && state.reachable) return t("keepAwake.state.reachable", { device });
  if (state.active) return t("keepAwake.state.working", { device });
  return t("keepAwake.state.pluggedIn", { device });
}
