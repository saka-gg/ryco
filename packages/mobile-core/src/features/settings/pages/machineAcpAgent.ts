import { i18n } from "@ryco/client-runtime/i18n";
import { settingsProvidersMessages } from "@ryco/client-runtime/i18n/messages/settingsProviders";
import {
  readAcpAgentConfig,
  registryAgentConfig,
} from "@ryco/client-runtime/state/settings/acpAgentConfig";
import { withProviderInstanceConfig } from "@ryco/client-runtime/state/settings/providerInstanceSettings";
import type { AcpRegistryAgent, ServerConfig } from "@ryco/contracts";
import { ProviderInstanceId } from "@ryco/contracts/provider-instance";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  ACP_DRIVER,
  buildAddProviderInstance,
  buildProviderInstanceDetail,
  buildProviderInstancesList,
  providerInstanceEditPatch,
} from "../model/providerInstancesModel.ts";
import {
  buttonRow,
  noteRow,
  type PageReference,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

/** How long the machine waits for another letter before it is asked. */
const SEARCH_DELAY_MS = 250;
const LONGEST_SEARCH = 200;

const providersText = () => i18n.translator(i18n.getSnapshot(), settingsProvidersMessages);

/**
 * The ACP registry of one machine: an agent is installed at the version shown, whose checksum the
 * machine verifies, or taken as already installed. It becomes the agent of the provider
 * `instanceId`, or of a new one. Installing asks first: agents run with the machine's rights.
 */
export function machineAcpAgentPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const instanceId =
    reference.instanceId === undefined ? null : ProviderInstanceId.make(reference.instanceId);
  const state = createCell<{
    readonly agents: ReadonlyArray<AcpRegistryAgent> | null;
    readonly installing: string | null;
    readonly error: string | null;
  }>({ agents: null, installing: null, error: null });
  let query = "";
  let search = 0;
  let stopWaiting = () => {};

  const client = () => core.settings.clientOf(machine.environmentId)?.server ?? null;

  const load = async () => {
    const own = ++search;
    const t = providersText();
    const server = client();
    if (server === null) return;
    state.write({ ...state.read(), agents: null, error: null });
    try {
      const { agents } = await server.searchAcpRegistry({ query });
      if (own === search) state.write({ ...state.read(), agents });
    } catch (cause) {
      if (own !== search) return;
      const error = cause instanceof Error && cause.message ? cause.message : t("acp.loadFailed");
      state.write({ ...state.read(), agents: [], error });
    }
  };

  const detailIn = (config: ServerConfig) => {
    const { node, connected } = machine.read();
    return instanceId === null
      ? null
      : buildProviderInstanceDetail({ node, config, instanceId, connected }, machineText());
  };

  /** Puts the installed agent into the provider as the machine has it by now. */
  const saveAgent = async (
    name: string,
    installation: { readonly agentId: string; readonly version: string },
  ) => {
    const t = machineText();
    const { node, config, connected } = machine.read();
    if (config === null) throw new Error(t("machine.saveFailed"));
    if (instanceId === null) {
      const { takenIds } = buildProviderInstancesList({ node, config, connected }, t);
      await machine.write(
        buildAddProviderInstance({
          settings: config.settings,
          takenIds,
          driver: ACP_DRIVER,
          label: name,
          config: registryAgentConfig({}, installation),
        }).patch,
      );
      return;
    }
    const detail = detailIn(config);
    if (detail === null) throw new Error(t("provider.missing"));
    const { instance } = detail.row;
    await machine.write(
      providerInstanceEditPatch(
        config.settings,
        detail.row,
        withProviderInstanceConfig(instance, registryAgentConfig(instance.config, installation)),
      ),
    );
  };

  const install = async ({ id: agentId, name, version }: AcpRegistryAgent) => {
    const server = client();
    if (server === null || !machine.read().editable) {
      throw new Error(machineText()("acp.picker.connect", { machine: machine.read().label }));
    }
    if (state.read().installing !== null) return;
    state.write({ ...state.read(), installing: agentId });
    try {
      await saveAgent(name, await server.installAcpRegistry({ agentId, version }));
    } finally {
      state.write({ ...state.read(), installing: null });
    }
    return "done" as const;
  };

  return {
    read: () => {
      const t = machineText();
      const words = providersText();
      const now = machine.read();
      const { agents, installing, error } = state.read();
      const page = machinePageValue(words("acp.title"), now, (config) => {
        const instance = detailIn(config)?.row.instance;
        const current = instance === undefined ? null : readAcpAgentConfig(instance.config);
        const selected = current?.source === "registry" && current.agentId ? current : null;
        const actionOf = (agent: AcpRegistryAgent, isSelected: boolean) => {
          if (installing === agent.id) return words("acp.installing");
          if (isSelected) return words("acp.selectedButton");
          return agent.installed
            ? words("acp.useInstalled")
            : words("acp.install", { version: agent.version });
        };
        return [
          {
            id: "about",
            rows: [
              ...(selected === null
                ? []
                : [
                    noteRow(
                      "selected",
                      words("acp.selected", { agent: `${selected.agentId}@${selected.version}` }),
                      { tone: "plain" },
                    ),
                  ]),
              ...(error === null ? [] : [noteRow("error", error, { tone: "danger" })]),
              ...(!now.connected
                ? [noteRow("away", t("acp.picker.connect", { machine: now.label }))]
                : agents === null
                  ? [noteRow("loading", words("acp.loading"), { isBusy: true })]
                  : agents.length === 0 && error === null
                    ? [noteRow("empty", words("acp.empty"))]
                    : []),
            ],
          },
          {
            id: "agents",
            rows: (agents ?? []).map((agent) => {
              const isSelected =
                selected?.agentId === agent.id && selected.version === agent.version;
              return buttonRow({
                id: `agent.${agent.id}`,
                label: agent.name,
                value: actionOf(agent, isSelected),
                detail: [
                  agent.description,
                  [agent.id, agent.version, agent.license].filter(Boolean).join(" · "),
                  agent.unavailableReason,
                ]
                  .filter(Boolean)
                  .join("\n"),
                isEnabled: now.editable && agent.installable && installing === null && !isSelected,
                confirm: agent.installed
                  ? null
                  : {
                      title: t("acp.picker.installTitle", { name: agent.name }),
                      message: t("acp.picker.description"),
                      confirmLabel: t("acp.picker.installConfirm"),
                    },
                act: () => install(agent),
              });
            }),
          },
        ].filter(({ rows }) => rows.length > 0);
      });
      return {
        ...page,
        intro: [t("acp.picker.on", { machine: now.label }), t("acp.picker.description")].join("\n"),
        searchPlaceholder: words("acp.searchPlaceholder"),
      };
    },
    subscribe: (changed) => {
      let wasConnected = false;
      const follow = () => {
        const { connected } = machine.read();
        if (connected === wasConnected) return;
        wasConnected = connected;
        if (connected) void load();
      };
      const stop = subscribeAll(
        [() => machine.subscribe(follow), machine.subscribe, state.subscribe],
        changed,
      );
      follow();
      return () => {
        stop();
        stopWaiting();
        search += 1;
      };
    },
    search: (text) => {
      query = text.slice(0, LONGEST_SEARCH);
      stopWaiting();
      const timer = setTimeout(() => void load(), SEARCH_DELAY_MS);
      stopWaiting = () => clearTimeout(timer);
    },
  };
}
