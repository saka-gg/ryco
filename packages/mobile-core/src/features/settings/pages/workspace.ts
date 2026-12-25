import { i18n } from "@ryco/client-runtime/i18n";
import { mobileSettingsMessages } from "@ryco/client-runtime/i18n/messages/mobileSettings";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import type { EnvironmentId } from "@ryco/contracts";
import { ProjectId } from "@ryco/contracts/base-schemas";
import { useStore } from "@ryco/client-runtime/state/threads";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import {
  openRow,
  plainRow,
  switchRow,
  type PageReference,
  type SettingsCore,
  type SettingsPage,
} from "../page.ts";
import { createNewTaskPanel, type NewTaskPanel, type OpenLegacy } from "./newTaskDefaults.ts";
import { createNodeStoragePanel, type NodeStoragePanel } from "./nodeStorage.ts";
import { sharingModeSection } from "./sharingMode.ts";

interface MachinePanels {
  readonly tasks: NewTaskPanel;
  readonly storage: NodeStoragePanel;
}

/** What new tasks start with, per machine, and how this phone sends and shares. */
export function workspacePages(core: SettingsCore) {
  const { preferences, settings } = core;
  /** Kept while the page is open; the model sheet over it works on the same ones. */
  const panels = createCell<ReadonlyMap<EnvironmentId, MachinePanels>>(new Map());

  const workspace = (): SettingsPage => ({
    read: () => {
      const snapshot = i18n.getSnapshot();
      const t = i18n.translator(snapshot, mobileSettingsMessages);
      const tChat = i18n.translator(snapshot, settingsChatMessages);
      const open = [...panels.read().values()];
      return {
        title: t("list.newTaskDefaults"),
        sections: [
          {
            id: "context",
            title: t("workspace.context"),
            rows: [
              openRow({
                id: "preferred-machine",
                label: t("workspace.preferredMachine"),
                value: t("workspace.lastReady"),
                target: { kind: "route", route: "machines" },
              }),
              plainRow({
                id: "project-and-worktree",
                label: t("workspace.projectAndWorktree"),
                value: t("workspace.currentContext"),
              }),
            ],
          },
          ...open.flatMap(({ storage }) => storage.section() ?? []),
          ...open.flatMap(({ tasks }) => tasks.section() ?? []),
          ...(preferences.isPreferencesHydrated()
            ? [
                {
                  id: "sending",
                  title: t("workspace.sending"),
                  rows: [
                    switchRow({
                      id: "resume-review",
                      label: tChat("resumeReview.title"),
                      detail: tChat("resumeReview.description"),
                      isOn: preferences.isClaudeResumeReviewEnabled(),
                      set: (claudeResumeReview) =>
                        preferences.updatePreferences({ claudeResumeReview }),
                    }),
                  ],
                },
                {
                  id: "usage-limits",
                  title: t("workspace.usageLimits"),
                  rows: [
                    switchRow({
                      id: "usage-limit-warnings",
                      label: t("workspace.usageLimitWarnings"),
                      detail: t("workspace.usageLimitWarningsDetail"),
                      isOn: preferences.isUsageLimitWarningsEnabled(),
                      set: (usageLimitWarnings) =>
                        preferences.updatePreferences({ usageLimitWarnings }),
                    }),
                  ],
                },
                sharingModeSection(core),
              ]
            : []),
        ],
      };
    },
    subscribe: (changed) => {
      const stops = new Map<EnvironmentId, () => void>();
      const follow = () => {
        const ids = settings.machines.read().nodes.map(({ environmentId }) => environmentId);
        const known = panels.read();
        if (ids.length === known.size && ids.every((id, index) => id === [...known.keys()][index]))
          return;
        const next = new Map<EnvironmentId, MachinePanels>();
        for (const id of ids) {
          next.set(
            id,
            known.get(id) ?? {
              tasks: createNewTaskPanel(core, id),
              storage: createNodeStoragePanel(core, id),
            },
          );
        }
        for (const [id, stop] of stops) {
          if (next.has(id)) continue;
          stop();
          stops.delete(id);
        }
        for (const [id, { tasks, storage }] of next) {
          if (stops.has(id)) continue;
          stops.set(id, subscribeAll([tasks.subscribe, storage.subscribe], changed));
        }
        panels.write(next);
      };
      follow();
      const stop = subscribeAll(
        [
          panels.subscribe,
          settings.sharingMode.subscribe,
          () => settings.machines.subscribe(follow),
          // Projects and the tags threads carry.
          (listener) => useStore.subscribe(listener),
        ],
        changed,
      );
      return () => {
        stop();
        for (const end of stops.values()) end();
        panels.write(new Map());
      };
    },
  });

  /** The sheet that picks a new task's model, over the page above. */
  const newTaskModel = (reference: PageReference): SettingsPage => {
    const query = createCell("");
    const open = createCell<ReadonlySet<string>>(new Set());
    const legacy: OpenLegacy = {
      has: (key) => open.read().has(key),
      toggle: (key) => {
        const next = new Set(open.read());
        if (!next.delete(key)) next.add(key);
        open.write(next);
      },
    };
    const projectId = reference.projectId === null ? null : ProjectId.make(reference.projectId);
    const panel = () =>
      [...panels.read()].find(([id]) => id === reference.environmentId)?.[1].tasks ?? null;
    return {
      read: () =>
        panel()?.modelPage(projectId, { query: query.read(), legacy }) ?? {
          title: "",
          loading: i18n.translator(i18n.getSnapshot(), mobileSettingsMessages)("storage.loading"),
          sections: [],
        },
      search: query.write,
      subscribe: (changed) => {
        let stopPanel: (() => void) | undefined;
        let shown: NewTaskPanel | null = null;
        const follow = () => {
          const next = panel();
          if (next === shown) return;
          stopPanel?.();
          shown = next;
          stopPanel = next?.subscribe(changed);
        };
        follow();
        const stop = subscribeAll(
          [panels.subscribe, query.subscribe, open.subscribe, () => panels.subscribe(follow)],
          changed,
        );
        return () => {
          stop();
          stopPanel?.();
        };
      },
    };
  };

  return { workspace, newTaskModel };
}
