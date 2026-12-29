import type { DesktopHubOriginSource } from "@ryco/contracts";
import { DEFAULT_HOSTED_APP_ORIGIN } from "@ryco/shared/hostedApp";

import type { DesktopSettings } from "./desktopSettings.ts";
import { validateHubOrigin } from "./hubOrigin.ts";

/** Names another Hub for every launch it is set for (docs/hosted-hub-client.md). */
export const DESKTOP_HUB_ORIGIN_ENVIRONMENT = "RYCO_HUB_ORIGIN";

export interface DesktopHubAddress {
  /** The settings as this launch uses them: with the environment's address, if it names one. */
  readonly inUse: (settings: DesktopSettings) => DesktopSettings;
  /** The settings as they are written: with the saved address, never the environment's. */
  readonly stored: (settings: DesktopSettings) => DesktopSettings;
  readonly source: (settings: DesktopSettings) => DesktopHubOriginSource;
}

/**
 * Which Hub this desktop signs in to and connects to: app.ryco.space, or the
 * one the environment Ryco was started with names. An address an earlier
 * version saved from its settings field stays until the person drops it, so a
 * self-hosted Hub is not lost with an update.
 */
export function resolveDesktopHubAddress(input: {
  /** The variable's value at launch. */
  readonly environment: string | undefined;
  /** What the settings file holds. */
  readonly saved: string | null;
  readonly warn: (message: string) => void;
}): DesktopHubAddress {
  const named = input.environment?.trim() ?? "";
  const checked = named === "" ? null : validateHubOrigin(named);
  if (checked?.ok === false) {
    // Never the value: an address can carry credentials.
    input.warn(`${DESKTOP_HUB_ORIGIN_ENVIRONMENT} is ignored: ${checked.reason}`);
  }
  const environment = checked?.ok === true ? checked.origin : null;
  return {
    inUse: (settings) =>
      environment === null ? settings : { ...settings, hubOrigin: environment },
    stored: (settings) =>
      environment === null ? settings : { ...settings, hubOrigin: input.saved },
    source: (settings) =>
      environment !== null
        ? "environment"
        : settings.hubOrigin === null || settings.hubOrigin === DEFAULT_HOSTED_APP_ORIGIN
          ? "default"
          : "saved",
  };
}
