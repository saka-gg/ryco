import { selectProjectsForEnvironment, useStore } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ProjectId } from "@ryco/contracts";

import { createCell, subscribeAll } from "../../../bridge/source.ts";
import {
  buildNewTaskDefaultsView,
  createNewTaskDefaultsController,
  initialModelOptionPatch,
  initialModelPicker,
  initialModelPickPatch,
  newTaskDefaultsApplyChoices,
  newTaskDefaultsScopes,
  resolveNewTaskDefaultsScope,
  worktreeSubmodulesRow,
  type NewTaskDefaultRow,
} from "../model/nodeNewTaskDefaultsModel.ts";
import {
  canChangeNodeSettings,
  nodeConnected,
  nodeSettingsReadOnlyReason,
} from "../model/nodeSettingsTargets.ts";
import {
  applySharedSettingToAllNodes,
  saveNodeSharedSetting,
} from "../model/sharedSettingEdits.ts";
import type { ModelPickerEntry } from "../../composer/model/modelPickerModel.ts";
import {
  buttonRow,
  chipsRow,
  choiceRow,
  menuRow,
  noteRow,
  openRow,
  plainRow,
  switchRow,
  textRow,
  type PageRow,
  type PageSection,
  type PageValue,
  type SettingsCore,
} from "../page.ts";

const APPLY_DETAIL =
  "Shares one of this node's defaults with every node. Offline nodes take it when they reconnect. The model stays per node.";
/** The id of the node's own scope, which no project has. */
const NODE_SCOPE = "node";

export type NewTaskPanel = ReturnType<typeof createNewTaskPanel>;

/**
 * One machine's "New tasks" panel: the defaults a new task on it starts with, and each project's
 * overrides. An edit goes to that machine only, and only from its owner; "Use on every node"
 * shares a default with every machine.
 */
export function createNewTaskPanel(
  { settings }: Pick<SettingsCore, "settings">,
  environmentId: EnvironmentId,
) {
  const { machines, sharedSettings, writeMachine } = settings;
  const controller = createNewTaskDefaultsController({
    write: (patch) => writeMachine(environmentId, patch),
    writeShared: (targets, key, value) =>
      saveNodeSharedSetting({ runtime: sharedSettings, targets, environmentId, key, value }),
    applyEverywhere: (targets, key, value) =>
      applySharedSettingToAllNodes({ runtime: sharedSettings, targets, key, value }),
  });
  const chosen = createCell<ProjectId | null>(null);
  const isChoosingApply = createCell(false);

  const readInputs = () => {
    const { nodes, configs, targets } = machines.read();
    const scopes = newTaskDefaultsScopes(
      selectProjectsForEnvironment(useStore.getState(), environmentId),
    );
    return {
      node: nodes.find((candidate) => candidate.environmentId === environmentId),
      config: configs.get(environmentId) ?? null,
      targets,
      scopes,
      projectId: resolveNewTaskDefaultsScope(chosen.read(), scopes),
    };
  };
  /** Tells the controller what it works on; it reads the machine again when that changed. */
  const follow = () => {
    const { node, config, targets, projectId } = readInputs();
    if (node === undefined) return;
    controller.setInput({
      label: node.label,
      config,
      // A viewer reads the defaults too; only the owner changes them.
      api: nodeConnected(node) ? settings.apiOf(environmentId) : undefined,
      editable: canChangeNodeSettings(node),
      projectId,
      targets,
    });
  };

  const defaultRows = (
    row: NewTaskDefaultRow,
    { canEdit, editable }: { readonly canEdit: boolean; readonly editable: boolean },
  ): ReadonlyArray<PageRow> => {
    // The scope the row was built for: its edits name it, so one still open when that project
    // goes never lands on the machine's defaults.
    const { projectId } = controller.getSnapshot();
    const id = `${environmentId}.${projectId ?? NODE_SCOPE}.${row.key}`;
    const base = { id, label: row.title, value: row.value, detail: row.source };
    const editing = { ...base, isEnabled: canEdit };
    const control = !editable
      ? plainRow(base)
      : row.kind === "model"
        ? openRow({
            ...editing,
            target: { kind: "sheet", page: "new-task-model", environmentId, projectId },
          })
        : row.kind === "select"
          ? menuRow({
              ...editing,
              message: row.description,
              choices: row.choices.map((choice, index) => ({
                id: String(index),
                label: choice.label,
                isSelected: choice.selected,
              })),
              choose: async (index) => {
                const choice = row.choices[Number(index)];
                if (choice !== undefined && !choice.selected) {
                  await controller.save(projectId, choice.patch);
                }
              },
            })
          : textRow({
              ...editing,
              value: null,
              text: row.text,
              placeholder: row.placeholder,
              accessibilityLabel: row.accessibilityLabel,
              submit: (text) => controller.saveText(projectId, row.key, text),
            });
    const { reset } = row;
    if (reset === null || !editable) return [control];
    return [
      control,
      buttonRow({
        id: `${id}.reset`,
        label: reset.label,
        isEnabled: canEdit,
        act: () => controller.save(projectId, reset.patch),
      }),
    ];
  };

  return {
    subscribe: (changed: () => void) => {
      follow();
      return subscribeAll(
        [
          controller.subscribe,
          chosen.subscribe,
          isChoosingApply.subscribe,
          ...[machines.subscribe, settings.subscribeConnections, chosen.subscribe].map(
            (subscribe) => () => subscribe(follow),
          ),
          () => useStore.subscribe(follow),
        ],
        changed,
      );
    },
    section: (): PageSection | null => {
      const { node, config, targets, scopes, projectId } = readInputs();
      if (node === undefined) return null;
      const state = controller.getSnapshot();
      const editable = canChangeNodeSettings(node);
      const view = buildNewTaskDefaultsView({
        state,
        label: node.label,
        config,
        readOnly: nodeSettingsReadOnlyReason(node),
      });
      const showsScopes =
        scopes.length > 1 && state.phase !== "offline" && state.phase !== "unsupported";
      const submodules = worktreeSubmodulesRow(config, projectId);
      const applyChoices =
        editable && state.projectId === null && targets.length > 1
          ? newTaskDefaultsApplyChoices(view.rows, targets)
          : [];
      const id = (name: string) => `${environmentId}.tasks.${name}`;
      return {
        id: id("section"),
        title: `New tasks · ${node.label}`,
        rows: [
          ...(showsScopes
            ? [
                chipsRow({
                  id: id("scope"),
                  label: "New tasks in",
                  choices: scopes.map((scope) => ({
                    id: scope.projectId ?? NODE_SCOPE,
                    label: scope.label,
                    isSelected: scope.projectId === projectId,
                  })),
                  choose: (choice) => {
                    isChoosingApply.write(false);
                    chosen.write(
                      scopes.find((scope) => scope.projectId === choice)?.projectId ?? null,
                    );
                  },
                }),
              ]
            : []),
          ...(view.notice === null ? [] : [noteRow(id("notice"), view.notice)]),
          ...view.rows.flatMap((row) => defaultRows(row, { canEdit: view.canEdit, editable })),
          plainRow({ id: id("submodules"), label: "Worktree submodules", ...submodules }),
          ...(applyChoices.length > 0 || view.applyStatus !== null
            ? [
                buttonRow({
                  id: id("apply"),
                  label: "Use on every node",
                  value: state.applying ? "Applying…" : null,
                  detail: view.applyStatus ?? APPLY_DETAIL,
                  isEnabled: view.canApply && applyChoices.length > 0,
                  act: () => isChoosingApply.write(!isChoosingApply.read()),
                }),
              ]
            : []),
          ...(isChoosingApply.read()
            ? applyChoices.map((choice) =>
                buttonRow({
                  id: id(`apply.${choice.key}`),
                  label: `Use ${choice.title.toLowerCase()}: ${choice.value}`,
                  detail: choice.detail,
                  isEnabled: view.canApply,
                  act: () => {
                    isChoosingApply.write(false);
                    return controller.applyToAllNodes(choice.key);
                  },
                }),
              )
            : []),
          ...(view.error !== null
            ? [noteRow(id("error"), view.error, { tone: "danger" })]
            : state.saving
              ? [noteRow(id("saving"), "Saving…", { isBusy: true })]
              : []),
        ],
      };
    },
    /** The sheet that picks the model of the scope it was opened for. */
    modelPage: (
      projectId: ProjectId | null,
      search: { readonly query: string; readonly legacy: OpenLegacy },
    ): PageValue => {
      const { node, config } = readInputs();
      const state = controller.getSnapshot();
      const view = buildNewTaskDefaultsView({
        state,
        label: node?.label ?? "",
        config,
        readOnly: node === undefined ? null : nodeSettingsReadOnlyReason(node),
      });
      const row = view.rows.find((candidate) => candidate.kind === "model");
      const base = { title: "Provider and model", searchPlaceholder: "Search models" };
      if (row === undefined || state.projectId !== projectId) {
        return {
          ...base,
          sections: [
            {
              id: "gone",
              rows: [
                noteRow(
                  "gone",
                  "These defaults are no longer available. Close this and try again.",
                ),
              ],
            },
          ],
        };
      }
      const { selection } = row;
      const picker = initialModelPicker({ config, selection, query: search.query });
      if (picker.loading) return { ...base, loading: "Loading models…", sections: [] };
      const pick = (key: string) => () => {
        const patch = initialModelPickPatch(picker, key);
        // The sheet closes at once; the panel below shows the save and what became of it.
        if (patch !== null) void controller.save(projectId, patch);
        return "done" as const;
      };
      const setOption = async (option: string, value: string | boolean) => {
        const patch = initialModelOptionPatch(config, selection, option, value);
        if (patch !== null) await controller.save(projectId, patch);
      };
      const entryRow = (entry: ModelPickerEntry) =>
        choiceRow({
          id: `model.${entry.key}`,
          label: entry.label,
          detail: entry.disabledReason,
          isSelected: entry.selected,
          value: entry.selected ? "Selected" : null,
          isEnabled: view.canEdit && !entry.disabled,
          act: pick(entry.key),
        });
      return {
        ...base,
        sections: [
          ...(view.error === null
            ? []
            : [{ id: "error", rows: [noteRow("error", view.error, { tone: "danger" })] }]),
          ...picker.options.map((option) => ({
            id: `option.${option.id}`,
            title: option.kind === "select" ? option.label : null,
            rows:
              option.kind === "boolean"
                ? [
                    switchRow({
                      id: `option.${option.id}`,
                      label: option.label,
                      isOn: option.enabled,
                      isEnabled: view.canEdit,
                      set: (isOn) => setOption(option.id, isOn),
                    }),
                  ]
                : option.choices.map((choice) =>
                    choiceRow({
                      id: `option.${option.id}.${choice.id}`,
                      label: choice.label,
                      isSelected: choice.selected,
                      value: choice.selected ? "Selected" : null,
                      isEnabled: view.canEdit,
                      act: () => setOption(option.id, choice.id),
                    }),
                  ),
          })),
          ...picker.groups.map((group) => {
            const isOpen = search.legacy.has(group.providerKey);
            return {
              id: `provider.${group.providerKey}`,
              title: group.providerLabel,
              footer: group.updateRequiredNotice,
              rows: [
                ...group.entries.map(entryRow),
                ...(group.legacyEntries.length > 0
                  ? [
                      buttonRow({
                        id: `legacy.${group.providerKey}`,
                        label: isOpen ? "Hide legacy models" : "Legacy models",
                        value: String(group.legacyEntries.length),
                        act: () => search.legacy.toggle(group.providerKey),
                      }),
                      ...(isOpen ? group.legacyEntries.map(entryRow) : []),
                    ]
                  : []),
              ],
            };
          }),
          ...(picker.emptyForQuery
            ? [{ id: "empty", rows: [noteRow("empty", "No model matches.")] }]
            : []),
        ],
      };
    },
  };
}

/** Which providers' legacy models are unfolded. */
export interface OpenLegacy {
  readonly has: (providerKey: string) => boolean;
  readonly toggle: (providerKey: string) => void;
}
