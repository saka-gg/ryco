// What the rows to a machine's settings pages say. Pure.

import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";
import type { ServerConfig } from "@ryco/contracts";

/** The Machine page's row values: providers turned on, and whether Agent Control is. */
export function machineSettingsSummary(
  config: ServerConfig | null,
  t: Translator<typeof mobileMachineMessages.source>,
): {
  readonly providers: string;
  readonly agents: string;
  /** The Ryco it runs. */
  readonly system: string;
} {
  if (config === null) return { providers: "", agents: "", system: "" };
  const enabled = config.providers.filter((provider) => provider.enabled).length;
  return {
    providers:
      enabled === 0 ? t("summary.providersNone") : t("summary.providersOn", { count: enabled }),
    agents: config.settings.agentControl.enabled ? t("summary.agentControlOn") : "",
    system: `Ryco ${config.environment.serverVersion}`,
  };
}
