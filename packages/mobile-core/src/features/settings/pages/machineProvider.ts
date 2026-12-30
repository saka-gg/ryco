import { i18n } from "@ryco/client-runtime/i18n";
import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import {
  acpLocalCommandError,
  localCommandConfig,
  type AcpAgentConfig,
} from "@ryco/client-runtime/state/settings/acpAgentConfig";
import {
  PROVIDER_DISPLAY_NAME_MAX_LENGTH,
  withProviderInstanceConfig,
  withProviderInstanceDisplayName,
  withProviderInstanceEnvironment,
} from "@ryco/client-runtime/state/settings/providerInstanceSettings";
import type { ProviderInstanceConfig } from "@ryco/contracts";
import { ACP_LOCAL_COMMAND_MAX_ARGS } from "@ryco/contracts/acp-registry";
import { ProviderInstanceId } from "@ryco/contracts/provider-instance";

import { subscribeAll } from "../../../bridge/source.ts";
import { createAcpSignIn } from "../acpSignIn.ts";
import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  buildProviderInstanceDetail,
  configWithFieldText,
  configWithFieldValue,
  environmentNeedsValueForPlain,
  environmentWithAdded,
  environmentWithout,
  environmentWithSensitivity,
  environmentWithValue,
  instanceWithAddedModel,
  instanceWithoutModel,
  providerInstanceEditPatch,
  providerInstanceRemovePatch,
  providerInstanceResetPatch,
  type EnvironmentEdit,
  type ProviderEnvironmentRow,
  type ProviderFieldRow,
  type ProviderInstanceDetail,
} from "../model/providerInstancesModel.ts";
import {
  buttonRow,
  menuRow,
  openRow,
  plainRow,
  promptField,
  promptRow,
  switchRow,
  type PageReference,
  type PageSection,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

/**
 * One provider of a machine: on or off, its account, name, custom models, environment variables
 * and the driver's own settings. Secrets are write-only: the phone shows whether one is saved,
 * and can replace or clear it.
 */
export function machineProviderPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const { environmentId } = machine;
  const instanceId = ProviderInstanceId.make(reference.instanceId ?? "");
  const signIn = createAcpSignIn({
    machine,
    instanceId,
    client: () => core.settings.clientOf(environmentId),
  });

  const sectionsOf = (
    detail: ProviderInstanceDetail,
    save: (next: ProviderInstanceConfig) => Promise<void>,
    isEnabled: boolean,
  ): ReadonlyArray<PageSection> => {
    const t = machineText();
    const tProviders = i18n.translator(i18n.getSnapshot(), settingsProvidersMessages);
    const { instance } = detail.row;
    const driver = detail.definition?.label ?? String(detail.row.driver);
    const saveConfig = async (config: Record<string, unknown> | undefined | null) => {
      if (config !== null) await save(withProviderInstanceConfig(instance, config));
    };
    const saveEnvironment = async (edit: EnvironmentEdit) => {
      if (!edit.ok) throw new Error(edit.error);
      await save(withProviderInstanceEnvironment(instance, edit.environment));
    };

    const fieldRow = (row: ProviderFieldRow) => {
      const { field } = row;
      const base = { id: `field.${field.key}`, label: field.label, detail: row.note, isEnabled };
      const setValue = (value: string | boolean) =>
        saveConfig(configWithFieldValue(instance.config, field, value));
      switch (row.kind) {
        case "switch":
          return switchRow({ ...base, isOn: row.checked, set: setValue });
        case "select": {
          const chosen = row.promptDefault === "" ? field.defaultStringValue : row.promptDefault;
          return menuRow({
            ...base,
            value: row.value,
            choices: (field.options ?? []).map(({ value, label }) => ({
              id: value,
              label,
              isSelected: value === chosen,
            })),
            choose: setValue,
          });
        }
        case "secret":
        case "text": {
          const isSecret = row.kind === "secret";
          return promptRow({
            ...base,
            value: row.value,
            title: field.label,
            message: !isSecret
              ? row.note
              : row.saved
                ? t("provider.secret.replaceMessage")
                : t("provider.secret.setMessage"),
            confirmLabel: t("machine.save"),
            fields: [
              promptField({
                id: field.key,
                label: field.label,
                placeholder: field.placeholder ?? "",
                text: isSecret ? "" : row.promptDefault,
                isSecret,
              }),
            ],
            submit: ([entered = ""]) => {
              const answer = isSecret ? entered : entered.trim();
              if (row.hidesCredentials && answer === "") return;
              return saveConfig(configWithFieldText(instance.config, row, answer));
            },
            remove:
              row.saved || row.hidesCredentials
                ? { label: t("provider.secret.clear"), act: () => setValue("") }
                : null,
          });
        }
      }
    };

    const variableRow = (row: ProviderEnvironmentRow) => {
      const { environment } = detail;
      return promptRow({
        id: `env.${row.name}`,
        label: row.name,
        value: row.value,
        detail: row.sensitive ? t("provider.env.sensitive") : null,
        isEnabled,
        title: row.name,
        message: row.sensitive
          ? t("provider.env.replaceMessage")
          : t("provider.env.plainValueMessage"),
        confirmLabel: t("machine.save"),
        fields: [
          promptField({
            id: "value",
            label: t("provider.env.value"),
            text: row.promptDefault,
            isSecret: row.sensitive,
          }),
        ],
        toggle: { label: t("provider.env.sensitive"), isOn: row.sensitive },
        submit: ([value = ""], isSensitive) => {
          if (isSensitive === row.sensitive) {
            return saveEnvironment(environmentWithValue(environment, row.name, value, t));
          }
          // The phone never learns a stored secret, so plain text needs it entered again.
          if (!isSensitive && environmentNeedsValueForPlain(row) && value === "") {
            throw new Error(t("provider.env.plainAgainMessage"));
          }
          return saveEnvironment(
            environmentWithSensitivity(environment, row.name, isSensitive, t, value),
          );
        },
        remove: {
          label: t("machine.remove"),
          act: () =>
            saveEnvironment({ ok: true, environment: environmentWithout(environment, row.name) }),
        },
      });
    };

    const agentSection = (acp: AcpAgentConfig): PageSection => {
      if (acp.source === "registry") {
        return {
          id: "agent",
          title: t("acp.title"),
          footer: t("acp.registryFooter"),
          rows: [
            openRow({
              id: "registry-agent",
              label: tProviders("acp.registryAgent"),
              value: acp.agentId.length > 0 ? `${acp.agentId}@${acp.version}` : t("machine.none"),
              target: {
                kind: "sheet",
                page: "machine-acp-agent",
                environmentId,
                projectId: null,
                instanceId,
              },
            }),
          ],
        };
      }
      const saveArguments = (args: ReadonlyArray<string>) =>
        saveConfig(localCommandConfig(instance.config, { command: acp.command, args }));
      const argumentRow = (index: number, text: string | null) => {
        const label =
          text === null
            ? tProviders("acpLocal.addArgument")
            : tProviders("acpLocal.argumentLabel", { number: index + 1 });
        return promptRow({
          // With its text: a tap on a list that has changed since must not reach another argument.
          id: text === null ? "add-argument" : `argument.${index}.${text}`,
          symbol: text === null ? "plus" : undefined,
          label,
          value: text,
          isEnabled: isEnabled && index < ACP_LOCAL_COMMAND_MAX_ARGS,
          title: text === null ? t("acp.addArgumentTitle") : label,
          message: t("acp.argumentMessage"),
          confirmLabel: t("machine.save"),
          fields: [promptField({ id: "argument", label, text: text ?? "" })],
          submit: ([entered = ""]) =>
            saveArguments(
              text === null
                ? [...acp.args, entered]
                : acp.args.map((argument, at) => (at === index ? entered : argument)),
            ),
          remove:
            text === null
              ? null
              : {
                  label: t("machine.remove"),
                  act: () => saveArguments(acp.args.filter((_, at) => at !== index)),
                },
        });
      };
      return {
        id: "agent",
        title: t("acp.title"),
        footer: t("acp.localFooter"),
        rows: [
          promptRow({
            id: "executable",
            label: tProviders("acpLocal.executable"),
            value: acp.command || t("provider.field.notSet"),
            isEnabled,
            title: tProviders("acpLocal.executable"),
            confirmLabel: t("machine.save"),
            fields: [
              promptField({
                id: "command",
                label: tProviders("acpLocal.executable"),
                placeholder: tProviders("acpLocal.executablePlaceholder"),
                text: acp.command,
              }),
            ],
            submit: ([entered = ""]) => {
              const command = entered.trim();
              const problem =
                command.length === 0 ? t("acp.executableMissing") : acpLocalCommandError(command);
              if (problem !== null) throw new Error(problem);
              return saveConfig(localCommandConfig(instance.config, { command, args: acp.args }));
            },
          }),
          ...acp.args.map((argument, index) => argumentRow(index, argument)),
          argumentRow(acp.args.length, null),
        ],
      };
    };

    const status = {
      id: "status",
      label: t("provider.status"),
      value: detail.status,
      detail: detail.statusDetail,
    };
    return [
      {
        id: "provider",
        rows: [
          switchRow({
            id: "enabled",
            label: t("provider.enabled"),
            detail: detail.enabled ? null : t("provider.enabledOffDetail"),
            isOn: detail.enabled,
            isEnabled,
            set: (enabled) => save({ ...instance, enabled }),
          }),
          detail.account?.canSignIn === true
            ? openRow({ ...status, target: { kind: "sign-in", environmentId, instanceId } })
            : plainRow(status),
          ...(detail.version === undefined
            ? []
            : [plainRow({ id: "version", label: t("provider.version"), value: detail.version })]),
          promptRow({
            id: "name",
            label: t("provider.displayName"),
            value: instance.displayName || driver,
            isEnabled,
            title: t("provider.displayName"),
            confirmLabel: t("machine.save"),
            fields: [
              promptField({
                id: "name",
                label: t("provider.displayName"),
                placeholder: driver,
                text: instance.displayName ?? "",
              }),
            ],
            submit: ([entered = ""]) => {
              const name = entered.trim();
              if (name.length > PROVIDER_DISPLAY_NAME_MAX_LENGTH) {
                throw new Error(
                  t("work.worktrees.prefixTooLong", { max: PROVIDER_DISPLAY_NAME_MAX_LENGTH }),
                );
              }
              return save(withProviderInstanceDisplayName(instance, name));
            },
          }),
        ],
      },
      ...(detail.definition === undefined
        ? [
            {
              id: "unsupported",
              rows: [
                plainRow({
                  id: "unsupported",
                  symbol: "exclamationmark.triangle",
                  label: t("provider.unsupportedDriver"),
                  detail: t("provider.unsupportedDriverDetail", { driver }),
                }),
              ],
            },
          ]
        : []),
      ...(detail.acp === null
        ? []
        : [agentSection(detail.acp), signIn.section(detail.acp, instance.config)]),
      ...(detail.definition === undefined
        ? []
        : [
            {
              id: "models",
              title: t("provider.models.title"),
              footer:
                detail.builtInModelCount === 0
                  ? t("provider.models.footer")
                  : t("provider.models.footerBuiltIn", { count: detail.builtInModelCount }),
              rows: [
                ...detail.customModels.map((slug) =>
                  menuRow({
                    id: `model.${slug}`,
                    label: slug,
                    isEnabled,
                    choices: [{ id: "remove", label: t("machine.remove"), isSelected: false }],
                    choose: () => save(instanceWithoutModel(detail, slug)),
                  }),
                ),
                promptRow({
                  id: "add-model",
                  symbol: "plus",
                  label: t("provider.models.add"),
                  isEnabled,
                  title: t("provider.models.addTitle"),
                  message: t("provider.models.addMessage"),
                  confirmLabel: t("machine.add"),
                  fields: [promptField({ id: "slug", label: t("import.model") })],
                  submit: ([slug = ""]) => {
                    const edit = instanceWithAddedModel(detail, slug);
                    if (!edit.ok) throw new Error(edit.error);
                    return save(edit.instance);
                  },
                }),
              ],
            },
          ]),
      {
        id: "environment",
        title: t("provider.env.title"),
        footer: t("provider.env.footer"),
        rows: [
          ...detail.environmentRows.map(variableRow),
          promptRow({
            id: "add-variable",
            symbol: "plus",
            label: t("provider.env.add"),
            detail: detail.environmentRows.length === 0 ? t("provider.env.addDetail") : null,
            isEnabled,
            title: t("provider.env.addTitle"),
            message: t("provider.env.valueMessage"),
            confirmLabel: t("machine.add"),
            fields: [
              promptField({
                id: "name",
                label: t("system.host.name"),
                // oxlint-disable-next-line ryco/no-untranslated-text -- an example value, not prose
                placeholder: "ANTHROPIC_BASE_URL",
              }),
              promptField({ id: "value", label: t("provider.env.value"), isSecret: true }),
            ],
            toggle: { label: t("provider.env.sensitive"), isOn: true },
            submit: ([name = "", value = ""], sensitive) =>
              saveEnvironment(environmentWithAdded(detail.environment, { name, value, sensitive })),
          }),
        ],
      },
      {
        id: "advanced",
        title: t("provider.advanced"),
        rows: [
          ...detail.fields.map(fieldRow),
          plainRow({
            id: "instance-id",
            label: t("provider.instanceId"),
            value: detail.row.instanceId,
          }),
          plainRow({
            id: "driver",
            label: t("provider.driver"),
            value: driver,
            detail: detail.definition?.badgeLabel,
          }),
        ],
      },
    ];
  };

  return {
    read: () => {
      const t = machineText();
      const now = machine.read();
      const detail =
        now.config === null
          ? null
          : buildProviderInstanceDetail(
              { node: now.node, config: now.config, instanceId, connected: now.connected },
              t,
            );
      return machinePageValue(
        detail?.displayName ?? t("provider.title"),
        now,
        ({ settings }) => {
          if (detail === null) {
            return [
              {
                id: "missing",
                rows: [
                  plainRow({
                    id: "missing",
                    label: t("provider.missing"),
                    detail: t("provider.missingDetail", {
                      machine: now.label,
                      instance: instanceId,
                    }),
                  }),
                ],
              },
            ];
          }
          const save = (next: ProviderInstanceConfig) =>
            machine.write(providerInstanceEditPatch(settings, detail.row, next));
          const name = detail.displayName;
          const reset = detail.canReset ? providerInstanceResetPatch(settings, detail.row) : null;
          return [
            ...sectionsOf(detail, save, now.editable),
            ...(detail.canRemove
              ? [
                  {
                    id: "remove",
                    rows: [
                      buttonRow({
                        id: "remove",
                        label: t("provider.remove"),
                        isDestructive: true,
                        isEnabled: now.editable,
                        confirm: {
                          title: t("provider.removeTitle", { name }),
                          message: t("provider.removeMessage"),
                          confirmLabel: t("machine.remove"),
                        },
                        act: async () => {
                          await machine.write(providerInstanceRemovePatch(settings, detail.row));
                          return "done" as const;
                        },
                      }),
                    ],
                  },
                ]
              : []),
            ...(reset === null
              ? []
              : [
                  {
                    id: "reset",
                    rows: [
                      buttonRow({
                        id: "reset",
                        label: t("provider.resetDefaults"),
                        isDestructive: true,
                        isEnabled: now.editable,
                        confirm: {
                          title: t("provider.resetTitle", { name }),
                          message: t("provider.resetMessage"),
                          confirmLabel: t("provider.reset"),
                        },
                        act: () => machine.write(reset),
                      }),
                    ],
                  },
                ]),
          ];
        },
        t("providers.notConnectedDetail"),
      );
    },
    subscribe: (changed) => {
      const stop = subscribeAll([machine.subscribe, signIn.subscribe], changed);
      return () => {
        stop();
        signIn.close();
      };
    },
  };
}
