import { Schema } from "effect";
import { GitWritingStyle, WS_METHODS } from "@ryco/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type ServerSettings } from "@ryco/contracts/settings";
import type { NodeSettingsConfig } from "@ryco/client-runtime/state/settings/nodeSettingsTargets";
import {
  DEFAULT_GIT_WRITING_STYLE,
  GIT_WRITING_STYLE_OPTIONS,
  gitWritingStylePatch,
  selectGitWritingStyle,
} from "@ryco/shared/gitWritingStyle";

import { useHostedRpcCapability } from "../../hostedHub/capabilities";
import { useSettingsTarget } from "../../settingsTarget";
import { DraftTextarea } from "../ui/draft-textarea";
import { Switch } from "../ui/switch";
import {
  ProjectOverrideSelectEditor,
  ProjectOverrideSelectSetting,
  type ProjectOverrideSelectSpec,
} from "./ProjectOverrideSelectSetting";
import { SettingsSection } from "./settingsLayout";
import { SharedSettingRow, sharedControlLabel } from "./sharedSettings/SharedSettingRow";
import type { Translator } from "@ryco/client-runtime/i18n";
import { settingsSourceControlMessages } from "@ryco/client-runtime/i18n/messages/settingsSourceControl";
import { useTranslation } from "../../i18n";

type SourceControlTranslator = Translator<typeof settingsSourceControlMessages.source>;

const GIT_WRITING_INSTRUCTION_ROWS = [
  {
    key: "commitMessageInstructions",
    select: (settings: ServerSettings) => settings.commitMessageInstructions,
    copy: "commit",
  },
  {
    key: "pullRequestInstructions",
    select: (settings: ServerSettings) => settings.pullRequestInstructions,
    copy: "pr",
  },
] as const;

const GIT_WRITING_INSTRUCTIONS_MAX_LENGTH = 4_000;

/** One instructions row, shared across devices: a text area, committed on blur. */
function GitWritingInstructionsRow(props: {
  readonly row: (typeof GIT_WRITING_INSTRUCTION_ROWS)[number];
  readonly allowed: boolean;
}) {
  const { row } = props;
  const t = useTranslation(settingsSourceControlMessages);
  const title = t(`writing.${row.copy}.title`);
  return (
    <SharedSettingRow
      settingKey={row.key}
      description={t(`writing.${row.copy}.description`)}
      layout="block"
      defaultValue={DEFAULT_UNIFIED_SETTINGS[row.key]}
      resetLabel={t(`writing.${row.copy}.resetLabel`)}
      render={(control) => (
        <DraftTextarea
          value={control.value}
          onCommit={(next) => control.onChange(next.trim())}
          placeholder={t(`writing.${row.copy}.placeholder`)}
          maxLength={GIT_WRITING_INSTRUCTIONS_MAX_LENGTH}
          disabled={!props.allowed || control.disabled}
          aria-label={sharedControlLabel(title, control)}
        />
      )}
    />
  );
}

const nodeKeepsPullRequestTemplates = (config: NodeSettingsConfig): boolean =>
  config.environment.capabilities.changeRequestTemplates === true;

const gitWritingStyleSetting = (
  t: SourceControlTranslator,
): ProjectOverrideSelectSpec<GitWritingStyle> => ({
  title: t("writing.style.title"),
  description: t("writing.style.description"),
  ariaLabel: t("writing.style.title"),
  options: GIT_WRITING_STYLE_OPTIONS.map(({ value }) => ({
    value,
    label: t(`writing.style.option.${value}.label`),
    description: t(`writing.style.option.${value}.description`),
  })),
  // "Conventional Commits" is cut off at the standard width.
  controlWidth: "lg",
  isValue: Schema.is(GitWritingStyle),
  supported: (capabilities) => capabilities.gitWritingStyle === true,
  select: (settings, projectId) => {
    if (!settings) return { node: DEFAULT_GIT_WRITING_STYLE, override: null };
    const selected = selectGitWritingStyle({ settings, projectId });
    return {
      node: settings.gitWritingStyle,
      override: selected.source === "project" ? selected.style : null,
    };
  },
  patch: gitWritingStylePatch,
  sharedKey: "gitWritingStyle",
  unsupportedStatus: t("writing.style.unsupported"),
  inheritStatus: (node) =>
    t("writing.style.inherit", { style: t(`writing.style.option.${node}.label`) }),
  saveFailed: t("writing.style.saveFailed"),
});

/** The writing style row: the node default (`projectId` empty) or one project's override. */
export function GitWritingStyleSettings(props: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
}) {
  const t = useTranslation(settingsSourceControlMessages);
  return <ProjectOverrideSelectSetting spec={gitWritingStyleSetting(t)} {...props} />;
}

export function GitWritingStyleEditor(props: {
  readonly projectId: string;
  readonly projects: ReadonlyArray<{ readonly id: string; readonly title: string }>;
  readonly disabled: boolean;
}) {
  const t = useTranslation(settingsSourceControlMessages);
  return <ProjectOverrideSelectEditor spec={gitWritingStyleSetting(t)} {...props} />;
}

/**
 * Settings → Git & pull requests: the device's writing style, the user's own commit and pull
 * request instructions, and pull request templates, each shared across devices. Rendered
 * without waiting for the hosting provider scan.
 */
export function GitWritingSettingsSection() {
  const t = useTranslation(settingsSourceControlMessages);
  const settingsTarget = useSettingsTarget();
  // Settings writes, gated by the settings-update method rather than by sensing the transport.
  const settingsCapability = useHostedRpcCapability(
    WS_METHODS.serverUpdateSettings,
    settingsTarget?.environmentId ?? null,
  );
  return (
    <SettingsSection title={t("writing.section")} owner="node">
      <GitWritingStyleSettings projectId="" projects={[]} />
      {GIT_WRITING_INSTRUCTION_ROWS.map((row) => (
        <GitWritingInstructionsRow key={row.key} row={row} allowed={settingsCapability.allowed} />
      ))}
      <SharedSettingRow
        settingKey="pullRequestTemplates"
        title={t("writing.templates.title")}
        description={t("writing.templates.description")}
        knowsSetting={nodeKeepsPullRequestTemplates}
        unknownSettingStatus={t("writing.templates.unsupported")}
        defaultValue={DEFAULT_UNIFIED_SETTINGS.pullRequestTemplates}
        resetLabel={t("writing.templates.resetLabel")}
        render={(control) => (
          <Switch
            checked={control.value}
            disabled={!settingsCapability.allowed || control.disabled}
            onCheckedChange={(checked) => control.onChange(Boolean(checked))}
            aria-label={sharedControlLabel(t("writing.templates.ariaLabel"), control)}
          />
        )}
      />
    </SettingsSection>
  );
}
