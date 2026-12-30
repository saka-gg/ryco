import { i18n } from "@ryco/client-runtime/i18n";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import type { EffectiveProjectPreferences, ProjectPreferencesPatch } from "@ryco/contracts";
import { readProjectPreferenceText } from "@ryco/shared/projectPreferences";
import { selectWorktreeSubmodules } from "@ryco/shared/worktreeSubmodules";

import { CommandFailure } from "../../bridge/implement.ts";
import type { ModelPickerEntry } from "../composer/model/modelPickerModel.ts";
import {
  buildNewTaskDefaultRows,
  initialModelOptionPatch,
  initialModelPicker,
  initialModelPickPatch,
  type NewTaskDefaultSelectRow,
} from "../settings/model/nodeNewTaskDefaultsModel.ts";
import type { projectNodeSettingsContract } from "./contract.ts";
import { text, type Owner } from "./resource.ts";

type Change = typeof projectNodeSettingsContract.commands.saveDefault.payload.Type;
type Reading = { readonly owner: Owner; readonly value: EffectiveProjectPreferences | null };
const projectTexts = () => i18n.translator(i18n.getSnapshot(), settingsProjectsMessages);

function choiceLabel(key: NewTaskDefaultSelectRow["key"], patch: ProjectPreferencesPatch) {
  const t = text();
  if (key === "defaultThreadEnvMode") {
    return patch[key] === "local"
      ? t("defaults.defaultThreadEnvMode.local")
      : t("defaults.defaultThreadEnvMode.worktree");
  }
  if (key === "worktreeBranchPrefix") return t("defaults.noPrefix");
  return patch[key] === true ? t(`defaults.${key}.true`) : t(`defaults.${key}.false`);
}

function rows({ owner, value }: Reading) {
  return buildNewTaskDefaultRows({
    effective: value,
    projectId: owner.project.id,
    config: owner.config,
  });
}

export function defaultsView(entry: Reading | null) {
  if (!entry || !entry.value) return [];
  const t = text();
  const { value } = entry;
  return rows(entry).map((row) => {
    const source = value[row.key]?.source;
    const label = t(`defaults.${row.key}`);
    const choices =
      row.kind === "select"
        ? row.choices.map((choice) => ({
            id: String(choice.patch[row.key]),
            label: choiceLabel(row.key, choice.patch),
            selected: choice.selected,
          }))
        : [];
    const placeholder = row.kind === "text" ? t("defaults.noPrefix") : null;
    return {
      id: row.key,
      kind: row.kind,
      label,
      value:
        choices.find((choice) => choice.selected)?.label ??
        (row.kind === "text" && !row.text ? t("defaults.noPrefix") : row.value),
      source:
        source === "project" || source === "legacy-project"
          ? t("defaults.source.project")
          : source === "builtin"
            ? t("defaults.source.builtin")
            : t("defaults.source.node"),
      detail: row.kind === "model" ? null : t(`defaults.${row.key}.detail`),
      text: row.kind === "text" ? row.text : null,
      placeholder,
      choices,
      reset: row.reset ? t("defaults.reset", { setting: label }) : null,
    };
  });
}

export function submodules(owner: Owner) {
  const { config, project } = owner;
  const t = text();
  const shared = projectTexts();
  const label = shared("submodules.title");
  if (config.environment.capabilities.worktreeSubmoduleSettings !== true) {
    return { label, value: t("submodules.update"), detail: shared("submodules.unsupported") };
  }
  const { mode, source } = selectWorktreeSubmodules({
    settings: config.settings,
    projectId: project.id,
  });
  return {
    label,
    value: shared(`submodules.option.${mode}.label`),
    detail: source === "project" ? t("defaults.source.project") : t("submodules.inherit"),
  };
}

function modelEntry(entry: ModelPickerEntry) {
  return {
    id: entry.key,
    label: entry.label,
    selected: entry.selected,
    disabled: entry.disabled,
    reason: entry.disabledReason,
  };
}

export function modelsView(entry: Reading | null, query: string) {
  const t = text();
  const picker = entry?.value
    ? initialModelPicker({
        config: entry.owner.config,
        selection: entry.value.initialModelSelection.value,
        query,
      })
    : null;
  return {
    state: {
      title: t("defaults.initialModelSelection"),
      search: t("models.search"),
      legacy: t("models.legacy"),
      hideLegacy: t("models.hideLegacy"),
      notice: !picker ? t("stale") : picker.emptyForQuery ? t("models.empty") : null,
      options:
        picker?.options.map((option) => ({
          id: option.id,
          label: option.label,
          choices:
            option.kind === "boolean"
              ? [
                  { id: "true", label: t("models.on"), selected: option.enabled },
                  { id: "false", label: t("models.off"), selected: !option.enabled },
                ]
              : option.choices.map(({ id, label, selected }) => ({ id, label, selected })),
        })) ?? [],
    },
    lists: {
      groups:
        picker?.groups.map((group) => ({
          id: group.providerKey,
          title: group.providerLabel,
          models: group.entries.map(modelEntry),
          legacy: group.legacyEntries.map(modelEntry),
          notice: group.updateRequiredNotice,
        })) ?? [],
    },
  };
}

/** Resolve only a visible, enabled choice. The bridge never accepts a settings patch. */
export function defaultPatch(entry: Reading, edit: Change): ProjectPreferencesPatch | null {
  const row = rows(entry).find((candidate) => candidate.key === edit.row);
  if (edit.kind === "reset") return row?.reset?.patch ?? null;
  if (edit.kind === "select" && row?.kind === "select") {
    return (
      row.choices.find((choice) => !choice.selected && String(choice.patch[row.key]) === edit.value)
        ?.patch ?? null
    );
  }
  if (edit.kind === "text" && row?.kind === "text" && row.key === "worktreeBranchPrefix") {
    const prefix = readProjectPreferenceText(row.key, edit.value);
    if (prefix === null)
      throw new CommandFailure("failed", projectTexts()("threads.prefix.invalidDescription"));
    return prefix === row.text ? {} : { worktreeBranchPrefix: prefix };
  }
  if (!entry.value) return null;
  const selection = entry.value.initialModelSelection.value;
  const config = entry.owner.config;
  const picker = initialModelPicker({ config, selection });
  if (edit.kind === "model" && row?.kind === "model")
    return initialModelPickPatch(picker, edit.value);
  if (edit.kind !== "option") return null;
  const option = picker.options.find(({ id }) => id === edit.row);
  if (!option) return null;
  if (option.kind === "boolean") {
    if (edit.value !== String(!option.enabled)) return null;
    return initialModelOptionPatch(config, selection, option.id, !option.enabled);
  }
  if (!option.choices.some((choice) => choice.id === edit.value && !choice.selected)) return null;
  return initialModelOptionPatch(config, selection, option.id, edit.value);
}
