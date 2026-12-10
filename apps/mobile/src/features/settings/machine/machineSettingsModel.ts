// The Settings tab's per-machine pages: which machines they list and what each page's row
// says. Pure, so the test can hold the summaries.

import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";
import type { EnvironmentId, NodeSessionRole, ServerConfig } from "@ryco/contracts";

export interface MachineListEntry {
  readonly environmentId: EnvironmentId;
  readonly label: string;
  readonly connectionState: "connected" | "reconnecting" | "offline" | "read-only";
  readonly role?: NodeSessionRole;
}

/** The Machine page's row values: providers turned on, and whether Agent Control is. */
export function machineSettingsSummary(
  config: ServerConfig | null,
  t: Translator<typeof mobileMachineMessages.source>,
): {
  readonly providers: string;
  readonly agents: string;
} {
  if (config === null) return { providers: "", agents: "" };
  const enabled = config.providers.filter((provider) => provider.enabled).length;
  return {
    providers:
      enabled === 0 ? t("summary.providersNone") : t("summary.providersOn", { count: enabled }),
    agents: config.settings.agentControl.enabled ? t("summary.agentControlOn") : "",
  };
}
