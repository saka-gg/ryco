import {
  EMPTY_DRAFT,
  hostFromDraft,
  toDraft,
  type Draft,
} from "@ryco/client-runtime/state/settings/deviceHosts";
import { selectProjectsAcrossEnvironments, useStore } from "@ryco/client-runtime/state/threads";
import { DEVICE_SSH_HOST_LIMIT, type DeviceSshHost } from "@ryco/contracts/device";

import { subscribeAll } from "../../../bridge/source.ts";
import { machinePageValue, machineSettings, machineText } from "../machineSettings.ts";
import {
  openRow,
  plainRow,
  promptField,
  promptRow,
  switchRow,
  type PageReference,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";

/** The machine itself: its Ryco, simulators, Macs over SSH, and how agents run on it. */
export function machineSystemPage(core: SettingsCore, reference: PageReference): SettingsPage {
  const machine = machineSettings(core, reference);
  const { environmentId, write, writeShared } = machine;

  const projectCount = () =>
    selectProjectsAcrossEnvironments(useStore.getState()).filter(
      (project) => project.environmentId === environmentId,
    ).length;

  /** The editor of a Mac whose simulators this machine reaches over SSH. */
  const hostEditor = (draft: Draft) => {
    const t = machineText();
    const keys = ["target", "name", "port", "identityFile", "executable"] as const;
    return {
      confirmLabel: t("machine.save"),
      fields: [
        promptField({
          id: "target",
          label: t("system.host.target"),
          placeholder: t("system.host.targetPlaceholder"),
          text: draft.target,
        }),
        promptField({
          id: "name",
          label: t("system.host.name"),
          placeholder: t("system.host.namePlaceholder"),
          text: draft.name,
        }),
        promptField({
          id: "port",
          label: t("system.host.port"),
          placeholder: "22",
          text: draft.port,
          isNumeric: true,
        }),
        promptField({
          id: "identityFile",
          label: t("system.host.identityFile"),
          placeholder: t("system.host.identityFilePlaceholder"),
          text: draft.identityFile,
        }),
        promptField({
          id: "executable",
          label: t("system.host.executable"),
          placeholder: "/opt/homebrew/bin/ryco",
          text: draft.executable,
        }),
      ],
      hostOf: (texts: ReadonlyArray<string>): DeviceSshHost => {
        const edited = { ...draft };
        for (const [index, key] of keys.entries()) edited[key] = texts[index] ?? "";
        const host = hostFromDraft(edited);
        if (typeof host === "string") throw new Error(host);
        return host;
      },
    };
  };

  return {
    read: () => {
      const t = machineText();
      const now = machine.read();
      return machinePageValue(t("system.title"), now, ({ settings, environment }) => {
        const isEnabled = now.editable;
        const hosts = settings.deviceHosts;
        const saveHosts = (deviceHosts: ReadonlyArray<DeviceSshHost>) =>
          write({ deviceHosts: [...deviceHosts] });
        const adding = hostEditor(EMPTY_DRAFT);
        return [
          {
            id: "about",
            title: now.label,
            rows: [
              plainRow({
                id: "version",
                symbol: "info.circle",
                label: t("system.version"),
                value: environment.serverVersion,
              }),
              plainRow({
                id: "projects",
                symbol: "folder",
                label: t("system.projects"),
                value: String(projectCount()),
              }),
              openRow({
                id: "updates",
                symbol: "arrow.down.circle",
                label: t("updates.title"),
                target: { kind: "sheet", page: "updates", environmentId: null, projectId: null },
              }),
            ],
          },
          {
            id: "simulators",
            title: t("system.simulators.title"),
            rows: [
              switchRow({
                id: "devices",
                label: t("system.simulators.enabled"),
                detail: t("system.simulators.enabledDetail"),
                isOn: settings.devicesEnabled,
                isEnabled,
                set: (devicesEnabled) => write({ devicesEnabled }),
              }),
              switchRow({
                id: "agent-devices",
                label: t("system.simulators.agents"),
                detail: t("system.simulators.agentsDetail"),
                isOn: settings.agentDevicesEnabled,
                isEnabled: isEnabled && settings.devicesEnabled,
                set: (agentDevicesEnabled) => write({ agentDevicesEnabled }),
              }),
            ],
          },
          ...(environment.capabilities.deviceSetup === true
            ? [
                {
                  id: "hosts",
                  title: t("system.hosts.title"),
                  footer: t("system.hosts.footer"),
                  rows: [
                    ...hosts.map((host, index) => {
                      const { hostOf, ...editor } = hostEditor(toDraft(host));
                      return promptRow({
                        ...editor,
                        // Two entries may share a name and an address, with another port each.
                        id: `host.${index}.${host.name}.${host.target}`,
                        label: host.name,
                        value: host.target,
                        isEnabled,
                        title: host.name,
                        submit: (texts) =>
                          saveHosts(
                            hosts.map((other, at) => (at === index ? hostOf(texts) : other)),
                          ),
                        confirm: {
                          title: t("system.hosts.removeTitle", { name: host.name }),
                          message: t("system.hosts.removeMessage"),
                          confirmLabel: t("machine.remove"),
                        },
                        remove: {
                          label: t("machine.remove"),
                          act: () => saveHosts(hosts.filter((_, at) => at !== index)),
                        },
                      });
                    }),
                    promptRow({
                      id: "add-host",
                      label: t("system.hosts.add"),
                      detail: hosts.length === 0 ? t("system.hosts.empty") : null,
                      isEnabled: isEnabled && hosts.length < DEVICE_SSH_HOST_LIMIT,
                      title: t("system.hosts.add"),
                      confirmLabel: adding.confirmLabel,
                      fields: adding.fields,
                      submit: (texts) => saveHosts([...hosts, adding.hostOf(texts)]),
                    }),
                  ],
                },
              ]
            : []),
          {
            id: "agents",
            title: t("system.agents.title"),
            rows: [
              switchRow({
                id: "lower-priority",
                label: t("system.agents.lowerPriority"),
                detail: t("system.agents.lowerPriorityDetail"),
                isOn: settings.lowerAgentProcessPriority,
                isEnabled,
                set: (lowerAgentProcessPriority) => write({ lowerAgentProcessPriority }),
              }),
              switchRow({
                id: "continue-after-restart",
                label: t("system.agents.continue"),
                detail: t("system.agents.continueDetail"),
                isOn: settings.continueThreadsAfterRestart,
                isEnabled,
                set: (value) => writeShared("continueThreadsAfterRestart", value),
              }),
            ],
          },
        ];
      });
    },
    subscribe: (changed) => {
      let count = projectCount();
      return subscribeAll(
        [
          machine.subscribe,
          // The threads store changes with every streamed word; only the count matters here.
          (listener) =>
            useStore.subscribe(() => {
              const next = projectCount();
              if (next === count) return;
              count = next;
              listener();
            }),
        ],
        changed,
      );
    },
  };
}
