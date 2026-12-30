import { i18n } from "@ryco/client-runtime/i18n";
import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import {
  acpLocalCommandError,
  localCommandConfig,
} from "@ryco/client-runtime/state/settings/acpAgentConfig";

import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  ACP_DRIVER,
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
              rows: ADD_PROVIDER_CHOICES.flatMap(({ driver, label, badge }) => {
                const isAcp = driver === ACP_DRIVER;
                const words = i18n.translator(i18n.getSnapshot(), settingsProvidersMessages);
                const entered = promptRow({
                  id: `add.${driver}`,
                  symbol: "plus",
                  label,
                  detail: isAcp ? words("acp.localCommand") : badge,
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
                            label: words("acpLocal.executable"),
                          }),
                        ]
                      : []),
                  ],
                  submit: async ([name = "", executable = ""]) => {
                    const command = executable.trim();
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
                if (!isAcp) return [entered];
                return [
                  openRow({
                    id: "add.registry-agent",
                    symbol: "plus",
                    label,
                    detail: words("acp.registryAgent"),
                    isEnabled: now.editable,
                    target: {
                      kind: "sheet",
                      page: "machine-acp-agent",
                      environmentId,
                      projectId: null,
                    },
                  }),
                  entered,
                ];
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
