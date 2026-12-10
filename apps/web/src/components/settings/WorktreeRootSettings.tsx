import { useState } from "react";
import type { ServerSettingsPatch } from "@ryco/contracts";

import { useServerConfig, applySettingsUpdated } from "../../rpc/serverState";
import { useSettingsEditingScope, useSettingsTarget } from "../../settingsTarget";
import { isNodeSettingsTargetReadOnly } from "./settingsSections.logic";
import { updateEnvironmentServerSettings } from "../../environments/runtime";
import { ensureLocalApi } from "../../localApi";
import { DraftInput } from "../ui/draft-input";
import { SETTINGS_CONTROL_WIDTH, SettingResetButton, SettingsRow } from "./settingsLayout";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import { errorMessage } from "~/lib/errorMessage";
import { settingsProjectsMessages } from "@ryco/client-runtime/i18n/messages/settingsProjects";
import { useTranslation } from "../../i18n";

/** A node-scoped preference. Paths are interpreted and validated by the selected server. */
export function WorktreeRootSettings({
  projectId,
  projects,
}: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const config = useServerConfig();
  const target = useSettingsTarget();
  const scope = useSettingsEditingScope();
  const environmentId = target?.environmentId ?? config?.environment.environmentId;
  // The device default is shared across devices; a project's own root stays on its device.
  if (projectId === "") return <SharedWorktreeRootRow />;
  // Remount the editor on node changes so in-flight errors and drafts never cross environments.
  return (
    <WorktreeRootEditor
      key={environmentId ?? "disconnected"}
      projectId={projectId}
      projects={projects}
      disabled={!config || isNodeSettingsTargetReadOnly(scope, target)}
    />
  );
}

export function WorktreeRootEditor({
  projectId: requestedProjectId,
  projects,
  disabled,
}: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly disabled: boolean;
}) {
  const t = useTranslation(settingsProjectsMessages);
  const config = useServerConfig();
  const target = useSettingsTarget();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // A removed project must never redirect its edit to the device default.
  const projectMissing =
    requestedProjectId !== "" && !projects.some((project) => project.id === requestedProjectId);
  const projectId = projectMissing ? "" : requestedProjectId;
  const blocked = disabled || saving || projectMissing;
  const settings = config?.settings;
  const override =
    projectId && settings && Object.hasOwn(settings.projectWorktreeRoots, projectId)
      ? settings.projectWorktreeRoots[projectId]
      : null;
  const inherited = projectId !== "" && !override;
  const value = projectId ? (override ?? "") : (settings?.worktreeRoot ?? "");
  const effective = override || settings?.worktreeRoot || t("worktreeRoot.managed");

  async function save(root: string) {
    if (blocked) return;
    setSaving(true);
    setError(null);
    const patch: ServerSettingsPatch = projectId
      ? { projectWorktreeRoots: { [projectId]: root.trim() || null } }
      : { worktreeRoot: root.trim() };
    try {
      if (target) await updateEnvironmentServerSettings(target.environmentId, patch);
      else applySettingsUpdated(await ensureLocalApi().server.updateSettings(patch));
    } catch (cause) {
      setError(errorMessage(cause, t("worktreeRoot.saveFailed")));
    } finally {
      setSaving(false);
    }
  }

  return (
    <SettingsRow
      title={t("worktreeRoot.title")}
      owner="node"
      scope={target?.nodeLabel ?? t("common.thisNode")}
      description={projectId ? t("worktreeRoot.descriptionProject") : t("worktreeRoot.description")}
      resetAction={
        value ? (
          <SettingResetButton
            label={t("worktreeRoot.name")}
            tooltip={projectId ? t("common.useDeviceDefault") : t("common.resetToDefault")}
            ariaLabel={
              projectId
                ? t("common.useDeviceDefaultFor", { setting: t("worktreeRoot.name") })
                : undefined
            }
            disabled={blocked}
            onClick={() => void save("")}
          />
        ) : null
      }
      status={
        <>
          <span className="block break-all">
            {t(inherited ? "worktreeRoot.inherited" : "worktreeRoot.effective", {
              path: effective,
            })}
          </span>
          {error ? (
            <span role="alert" className="mt-1 block text-destructive-foreground">
              {error}
            </span>
          ) : saving ? (
            <span role="status" className="mt-1 block">
              {t("common.saving")}
            </span>
          ) : null}
        </>
      }
      control={
        <DraftInput
          key={projectId}
          className={SETTINGS_CONTROL_WIDTH.lg}
          value={value}
          disabled={blocked}
          onCommit={(root) => {
            void save(root);
          }}
          placeholder={projectId ? t("worktreeRoot.inheritPlaceholder") : t("worktreeRoot.managed")}
          aria-label={t("worktreeRoot.inputLabel")}
          spellCheck={false}
          autoCapitalize="none"
        />
      }
    />
  );
}

/** Where the shown device creates worktrees now. */
function EffectiveWorktreeRoot() {
  const t = useTranslation(settingsProjectsMessages);
  const root = useServerConfig()?.settings.worktreeRoot;
  return (
    <span className="block break-all">
      {t("worktreeRoot.effective", { path: root || t("worktreeRoot.managed") })}
    </span>
  );
}

function SharedWorktreeRootRow() {
  const t = useTranslation(settingsProjectsMessages);
  return (
    <SharedSettingRow
      settingKey="worktreeRoot"
      description={t("worktreeRoot.description")}
      status={<EffectiveWorktreeRoot />}
      defaultValue=""
      resetLabel={t("worktreeRoot.name")}
      render={(control) => (
        <DraftInput
          className={SETTINGS_CONTROL_WIDTH.lg}
          value={control.value}
          disabled={control.disabled}
          onCommit={(root) => control.onChange(root.trim())}
          placeholder={t("worktreeRoot.managed")}
          aria-label={sharedControlLabel(t("worktreeRoot.inputLabel"), control)}
          spellCheck={false}
          autoCapitalize="none"
        />
      )}
    />
  );
}
