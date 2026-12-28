/**
 * Token saving: one switch over Ryco's token modes and the plugins it offers for the same
 * (`ServerSettings.tokenSaving`). Off applies no stored mode and shows no control for one; the
 * stored modes stay, so turning it on brings them back.
 */
import type { AgentTokenMode } from "@ryco/contracts";
import type { ServerSettings } from "@ryco/contracts/settings";

type TokenSavingSettings = Pick<ServerSettings, "tokenSaving" | "defaultAgentTokenMode">;

/** Whether the node's token saving is on. Unset, or a node older than the switch: where a default mode was picked. */
export function tokenSavingOn(settings: TokenSavingSettings): boolean {
  return settings.tokenSaving ?? settings.defaultAgentTokenMode !== "off";
}

/** The mode a session runs with: the stored one, or none while token saving is off. */
export function effectiveTokenMode(
  settings: TokenSavingSettings,
  mode: AgentTokenMode | undefined,
): AgentTokenMode {
  return tokenSavingOn(settings) ? (mode ?? "off") : "off";
}
