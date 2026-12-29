import { settingSharedAtVersion } from "@ryco/shared/settingsSharing";
import { tokenSavingOn } from "@ryco/shared/tokenSaving";

import { createCell, createShared, subscribeAll } from "../../../bridge/source.ts";
import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  buildAgentControlSectionView,
  buildMcpSectionView,
  buildPluginsSectionView,
  type AgentControlRowView,
  type McpServerRowView,
} from "../model/agentsModel.ts";
import {
  createMachineAgentsController,
  type AgentsActionResult,
  type MachineAgentsController,
} from "../model/machineAgentsController.ts";
import {
  buttonRow,
  menuRow,
  noteRow,
  openRow,
  plainRow,
  promptRow,
  switchRow,
  type PageReference,
  type PageRow,
  type PageSection,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

const lines = (parts: ReadonlyArray<string | null>) => parts.filter(Boolean).join("\n") || null;

/**
 * One machine's agent extensions: the MCP servers in each agent's own configuration, token saving
 * with its plugins, and where Agent Control is installed. Adding a server or editing one is done on a computer.
 */
export function machineAgentsPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const { environmentId } = machine;
  /** One per connection: a new one asks anew, and the old one stops publishing. */
  const controller = createCell<MachineAgentsController>(createMachineAgentsController(undefined));

  const must = async (action: Promise<AgentsActionResult>) => {
    const result = await action;
    if (!result.ok) throw new Error(result.error);
  };

  const serverRow = (row: McpServerRowView, provider: string, label: string): PageRow => {
    const t = machineText();
    const { server, toggle } = row;
    const removes = row.actions.some(({ id }) => id === "remove");
    const base = {
      // With its agent: the same server may be set up for another one.
      id: `mcp.server.${controller.read().getSnapshot().mcp.selectedWorkspaceId}.${server.name}`,
      label: row.title,
      value: row.busy ? t("machine.saving") : row.status.label,
      detail: lines([row.connection, row.meta, row.error]),
    };
    if (toggle === null && !removes) return plainRow(base);
    return promptRow({
      ...base,
      isEnabled: !row.busy,
      title: row.title,
      message: lines([row.connection, row.meta]),
      confirmLabel: t("machine.save"),
      fields: [],
      toggle:
        toggle === null
          ? null
          : { label: t("agents.mcp.enable", { name: row.title }), isOn: toggle.value },
      submit: async (_, isOn) => {
        if (toggle === null || isOn === toggle.value) return;
        await must(controller.read().setServerEnabled(server.name, isOn));
      },
      confirm: removes
        ? {
            title: t("agents.mcp.removeTitle", { name: row.title }),
            message: t("agents.mcp.removeMessage", { provider, machine: label }),
            confirmLabel: t("machine.remove"),
          }
        : null,
      remove: removes
        ? {
            label: t("machine.remove"),
            act: () => must(controller.read().removeServer(server.name)),
          }
        : null,
    });
  };

  const controlRow = (row: AgentControlRowView): PageRow => {
    const t = machineText();
    const { workspaceId, installation } = row;
    const base = {
      id: `control.${workspaceId}`,
      label: row.title,
      value: row.busy ? t("agents.control.working") : row.status.label,
      detail: lines([row.detail, ...row.notes]),
    };
    const action = row.actions[0];
    if (action === undefined) return plainRow(base);
    const run = () => {
      const { connectAgentControl, repairAgentControl, disconnectAgentControl } = controller.read();
      if (action.id === "connect") return must(connectAgentControl(workspaceId));
      if (installation === undefined) return;
      return must(
        action.id === "repair"
          ? repairAgentControl(workspaceId, installation)
          : disconnectAgentControl(workspaceId, installation),
      );
    };
    const isEnabled = !row.busy;
    if (action.id === "disconnect") {
      return promptRow({
        ...base,
        isEnabled,
        title: row.title,
        message: row.detail,
        confirmLabel: t("machine.save"),
        fields: [],
        submit: () => undefined,
        confirm: {
          title: t("agents.control.removeTitle", { agent: row.title }),
          message: t("agents.control.removeMessage"),
          confirmLabel: t("machine.remove"),
        },
        remove: { label: t("machine.remove"), act: run },
      });
    }
    return menuRow({
      ...base,
      isEnabled,
      choices: [{ id: action.id, label: action.title, isSelected: false }],
      choose: run,
    });
  };

  return {
    read: () => {
      const t = machineText();
      const now = machine.read();
      return machinePageValue(t("agents.title"), now, (config) => {
        const state = controller.read().getSnapshot();
        const { editable, label } = now;
        const mcp = buildMcpSectionView({ state: state.mcp, editable }, t);
        const plugins = buildPluginsSectionView({ state: state.plugins, editable }, t);
        const control = buildAgentControlSectionView(
          { state: state.agentControl, mcp: state.mcp, editable },
          t,
        );
        if (!now.connected) {
          return [
            {
              id: "away",
              rows: [
                plainRow({
                  id: "not-connected",
                  symbol: "wifi.slash",
                  label: t("machine.notConnected"),
                  detail: t("machine.notConnectedDetail"),
                }),
              ],
            },
          ];
        }
        const tokenSaving = tokenSavingOn(config.settings);
        // An older Ryco has no such switch.
        const tokenSavingKnown = settingSharedAtVersion(
          config.environment.capabilities.settingsSharingVersion,
          "tokenSaving",
        );
        const tokenSavingSection: PageSection = {
          id: "token-saving",
          footer: t("agents.tokenSaving.footer"),
          rows: [
            switchRow({
              id: "token-saving",
              label: t("agents.tokenSaving.title"),
              isOn: tokenSaving,
              isEnabled: editable,
              set: (isOn) => machine.writeShared("tokenSaving", isOn),
            }),
          ],
        };
        const pluginsSection: PageSection = {
          id: "plugins",
          title: t("agents.plugins.title"),
          footer: t("agents.plugins.footer"),
          rows:
            plugins.notice !== null
              ? [
                  noteRow("plugins.notice", plugins.notice, {
                    isBusy: state.plugins.phase === "loading",
                  }),
                ]
              : plugins.rows.flatMap((row) => [
                  openRow({
                    id: `plugin.${row.key}`,
                    label: row.title,
                    value: row.value,
                    detail: lines([row.summary, ...row.targets.map(({ text }) => text)]),
                    target: { kind: "web", url: row.docsUrl },
                  }),
                  ...row.actions.flatMap((action, index) => {
                    const target = row.installable[index];
                    return target === undefined
                      ? []
                      : [
                          buttonRow({
                            id: `plugin.${row.key}.${action.id}`,
                            symbol: "arrow.down.circle",
                            label: action.title,
                            isEnabled: !row.installing,
                            confirm: {
                              title: t("agents.plugins.confirmTitle", { action: action.title }),
                              message: t("agents.plugins.confirmMessage", {
                                plugin: row.title,
                                machine: label,
                              }),
                              confirmLabel: t("agents.control.install"),
                            },
                            act: () => must(controller.read().installPlugin(target)),
                          }),
                        ];
                  }),
                ]),
        };
        return [
          {
            id: "mcp",
            title: t("agents.mcp.title"),
            footer: lines([mcp.footer, mcp.unmanaged]),
            rows:
              mcp.notice !== null
                ? [noteRow("mcp.notice", mcp.notice, { isBusy: state.mcp.phase === "loading" })]
                : [
                    ...(mcp.picker === null
                      ? []
                      : [
                          menuRow({
                            id: "mcp.agent",
                            label: t("agents.agent"),
                            value: mcp.picker.value,
                            choices: mcp.picker.options.map(({ id, title, selected }) => ({
                              id,
                              label: title,
                              isSelected: selected,
                            })),
                            choose: (id) => {
                              const chosen = state.mcp.workspaces.find(
                                (workspace) => workspace.id === id,
                              );
                              if (chosen) return controller.read().selectWorkspace(chosen.id);
                            },
                          }),
                        ]),
                    ...mcp.warnings.map((warning, index) =>
                      noteRow(`mcp.warning.${index}`, warning, { tone: "plain" }),
                    ),
                    ...mcp.servers.map((row) => serverRow(row, mcp.providerName, label)),
                    ...(mcp.empty === null ? [] : [noteRow("mcp.empty", mcp.empty)]),
                    ...(mcp.canReload
                      ? [
                          buttonRow({
                            id: "mcp.reload",
                            symbol: "arrow.clockwise",
                            label: state.mcp.reloading
                              ? t("agents.mcp.reloading")
                              : t("agents.mcp.reload"),
                            detail: t("agents.mcp.reloadDetail", { provider: mcp.providerName }),
                            isEnabled: !state.mcp.reloading,
                            act: () => must(controller.read().reloadServers()),
                          }),
                        ]
                      : []),
                  ],
          },
          ...(tokenSavingKnown ? [tokenSavingSection] : []),
          ...(tokenSaving ? [pluginsSection] : []),
          {
            id: "control",
            title: t("agents.control.title"),
            footer: lines([control.automatic, t("agents.control.footer")]),
            rows: [
              ...(control.notice === null
                ? []
                : [
                    noteRow("control.notice", control.notice, {
                      tone: control.rows.length > 0 ? "plain" : "muted",
                    }),
                  ]),
              ...control.rows.map(controlRow),
            ],
          },
        ];
      });
    },
    // One controller for every screen that shows the page.
    subscribe: createShared((changed) => {
      let connection: ReturnType<typeof core.settings.apiOf> | undefined;
      let stopController: (() => void) | undefined;
      const follow = () => {
        const next = machine.read().connected ? core.settings.apiOf(environmentId) : undefined;
        if (next === connection && stopController !== undefined) return;
        connection = next;
        stopController?.();
        const current = createMachineAgentsController(next ?? undefined);
        const stop = current.subscribe(changed);
        stopController = () => {
          stop();
          current.dispose();
        };
        controller.write(current);
        void current.load();
      };
      follow();
      const stop = subscribeAll(
        [
          controller.subscribe,
          machine.subscribe,
          () => machine.subscribe(follow),
          () => core.settings.subscribeConnections(follow),
        ],
        changed,
      );
      return () => {
        stop();
        stopController?.();
      };
    }),
    refresh: () => controller.read().load(),
  };
}
