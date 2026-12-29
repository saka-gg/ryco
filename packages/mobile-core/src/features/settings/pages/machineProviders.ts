import { i18n } from "@ryco/client-runtime/i18n";
import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import {
  acpLocalCommandError,
  localCommandConfig,
} from "@ryco/client-runtime/state/settings/acpAgentConfig";

import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  ADD_PROVIDER_CHOICES,
  buildAddProviderInstance,
  buildProviderInstancesList,
} from "../model/providerInstancesModel.ts";
import {
  openRow,
  promptField,
  promptRow,
  type PageReference,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

const ACP_DRIVER = "acpRegistry";

/** One machine's providers with the state of each; its owner adds another account of one. */
export function machineProvidersPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const { environmentId } = machine;
  return {
    read: () => {
      const t = machineText();
      const now = machine.read();
      return machinePageValue(
        t("providers.title"),
        now,
        (config) => {
          const { rows, takenIds } = buildProviderInstancesList(
            { node: now.node, config, connected: now.connected },
            t,
          );
          const versions = new Map(
            config.providers.map(({ instanceId, version }) => [instanceId, version]),
          );
          return [
            {
              id: "providers",
              title: now.label,
              footer: t("providers.footer"),
              rows: (rows ?? []).map(({ instanceId, label, status, detail }) =>
                openRow({
                  id: instanceId,
                  label,
                  value: status,
                  detail: [detail, versions.get(instanceId)].filter(Boolean).join(" · ") || null,
                  target: { kind: "provider", environmentId, instanceId },
                }),
              ),
            },
            {
              id: "add",
              title: t("providers.addMenuTitle"),
              rows: ADD_PROVIDER_CHOICES.map(({ driver, label, badge }) => {
                const isAcp = driver === ACP_DRIVER;
                return promptRow({
                  id: `add.${driver}`,
                  symbol: "plus",
                  label,
                  detail: badge,
                  isEnabled: now.editable,
                  title: t("providers.addTitle", { driver: label }),
                  message: isAcp
                    ? t("providers.localCommandMessage", { machine: now.label })
                    : t("providers.addMessage"),
                  confirmLabel: t("machine.add"),
                  fields: [
                    promptField({ id: "name", label: t("provider.displayName") }),
                    ...(isAcp
                      ? [
                          promptField({
                            id: "command",
                            label: i18n.translator(
                              i18n.getSnapshot(),
                              settingsProvidersMessages,
                            )("acpLocal.executable"),
                          }),
                        ]
                      : []),
                  ],
                  submit: async ([name = "", entered = ""]) => {
                    const command = entered.trim();
                    if (isAcp) {
                      const problem =
                        command.length === 0
                          ? t("acp.executableMissing")
                          : acpLocalCommandError(command);
                      if (problem !== null) throw new Error(problem);
                    }
                    const { patch } = buildAddProviderInstance({
                      settings: config.settings,
                      takenIds,
                      driver,
                      label: name.trim(),
                      config: isAcp ? localCommandConfig({}, { command, args: [] }) : undefined,
                    });
                    await machine.write(patch);
                  },
                });
              }),
            },
          ];
        },
        t("providers.notConnectedDetail"),
      );
    },
    subscribe: machine.subscribe,
    // The answer comes back as the machine's config, like every change of it.
    refresh: async () => {
      if (!machine.read().editable) return;
      await core.settings.clientOf(environmentId)?.server.refreshProviders({});
    },
  };
}
