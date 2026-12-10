import { Schema } from "effect";
import { WorktreeSubmodules } from "@ryco/contracts";
import {
  WORKTREE_SUBMODULE_OPTIONS,
  selectWorktreeSubmodules,
  worktreeSubmodulesPatch,
} from "@ryco/shared/worktreeSubmodules";

import {
  ProjectOverrideSelectEditor,
  ProjectOverrideSelectSetting,
  type ProjectOverrideSelectSpec,
} from "./ProjectOverrideSelectSetting";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../i18n";

const worktreeSubmoduleSetting = (
  t: Translator<typeof settingsProjectsMessages.source>,
): ProjectOverrideSelectSpec<WorktreeSubmodules> => ({
  title: t("submodules.title"),
  description: t("submodules.description"),
  ariaLabel: t("submodules.ariaLabel"),
  options: WORKTREE_SUBMODULE_OPTIONS.map(({ value }) => ({
    value,
    label: t(`submodules.option.${value}.label`),
    description: t(`submodules.option.${value}.description`),
  })),
  isValue: Schema.is(WorktreeSubmodules),
  supported: (capabilities) => capabilities.worktreeSubmoduleSettings === true,
  select: (settings, projectId) => {
    if (!settings) return { node: "recursive", override: null };
    const selected = selectWorktreeSubmodules({ settings, projectId });
    return {
      node: settings.worktreeSubmodules,
      override: selected.source === "project" ? selected.mode : null,
    };
  },
  patch: worktreeSubmodulesPatch,
  sharedKey: "worktreeSubmodules",
  unsupportedStatus: t("submodules.unsupported"),
  inheritStatus: () => t("submodules.inherit"),
  saveFailed: t("submodules.saveFailed"),
});

export function WorktreeSubmoduleSettings(props: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const t = useTranslation(settingsProjectsMessages);
  return <ProjectOverrideSelectSetting spec={worktreeSubmoduleSetting(t)} {...props} />;
}

export function WorktreeSubmoduleEditor(props: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly disabled: boolean;
}) {
  const t = useTranslation(settingsProjectsMessages);
  return <ProjectOverrideSelectEditor spec={worktreeSubmoduleSetting(t)} {...props} />;
}
