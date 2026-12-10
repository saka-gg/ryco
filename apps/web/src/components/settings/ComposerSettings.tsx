import {
  DEFAULT_UNIFIED_SETTINGS,
  type FollowUpBehavior,
  type SendShortcut,
} from "@ryco/contracts/settings";

import { useSettings, useUpdateSettings } from "../../hooks/useSettings";
import { useUiStateStore } from "../../uiStateStore";
import { followUpInvertShortcutLabel, modEnterShortcutLabel } from "../chat/composerFollowUp";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsSection, SettingsRow, SettingResetButton } from "./settingsLayout";
import { SettingsSelect, type SettingsSelectOption } from "./SettingsSelect";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";
import { useTranslation, type Translator } from "../../i18n";

const FOLLOW_UP_BEHAVIOR_OPTIONS = [
  "queue",
  "steer",
] as const satisfies readonly FollowUpBehavior[];

function parseFollowUpBehavior(value: string | null): FollowUpBehavior | null {
  return value === "queue" || value === "steer" ? value : null;
}

function sendShortcutOptions(t: ChatTranslator): ReadonlyArray<SettingsSelectOption<SendShortcut>> {
  const key = modEnterShortcutLabel();
  return [
    { value: "enter", label: t("send.enter") },
    { value: "mod-enter-multiline", label: t("send.modEnterMultiline", { key }) },
    { value: "mod-enter", label: t("send.modEnter", { key }) },
  ];
}

type ChatTranslator = Translator<typeof settingsChatMessages.source>;

/** When Enter sends: Keyboard on the settings page, the composer group on the phone tier. */
export function SendShortcutSetting() {
  const t = useTranslation(settingsChatMessages);
  const sendShortcut = useSettings((settings) => settings.sendShortcut);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsRow
      title={t("send.title")}
      description={t("send.description")}
      resetAction={
        sendShortcut !== DEFAULT_UNIFIED_SETTINGS.sendShortcut ? (
          <SettingResetButton
            label={t("send.title")}
            onClick={() => updateSettings({ sendShortcut: DEFAULT_UNIFIED_SETTINGS.sendShortcut })}
          />
        ) : null
      }
      control={
        <SettingsSelect
          value={sendShortcut}
          onValueChange={(value) => updateSettings({ sendShortcut: value })}
          options={sendShortcutOptions(t)}
          ariaLabel={t("send.title")}
          width="lg"
        />
      }
    />
  );
}

export function ComposerSettings({
  includeSendShortcut = true,
}: {
  /** The settings page shows the send shortcut under Keyboard. */
  readonly includeSendShortcut?: boolean;
} = {}) {
  const t = useTranslation(settingsChatMessages);
  const wideComposerControlsAutoCollapse = useUiStateStore(
    (state) => state.wideComposerControlsAutoCollapse,
  );
  const setWideComposerControlsAutoCollapse = useUiStateStore(
    (state) => state.setWideComposerControlsAutoCollapse,
  );
  const alwaysUseBuildMode = useUiStateStore((state) => state.alwaysUseBuildMode);
  const setAlwaysUseBuildMode = useUiStateStore((state) => state.setAlwaysUseBuildMode);
  const followUpBehavior = useSettings((settings) => settings.followUpBehavior);
  const sendShortcut = useSettings((settings) => settings.sendShortcut);
  const claudeResumeReview = useSettings((settings) => settings.claudeResumeReview);
  const { updateSettings } = useUpdateSettings();
  return (
    <SettingsSection title={t("composer.title")}>
      {includeSendShortcut ? <SendShortcutSetting /> : null}
      <SettingsRow
        title={t("followUp.title")}
        description={t("followUp.description", { key: followUpInvertShortcutLabel(sendShortcut) })}
        resetAction={
          followUpBehavior !== DEFAULT_UNIFIED_SETTINGS.followUpBehavior ? (
            <SettingResetButton
              label={t("followUp.title")}
              onClick={() =>
                updateSettings({ followUpBehavior: DEFAULT_UNIFIED_SETTINGS.followUpBehavior })
              }
            />
          ) : null
        }
        control={
          <Select
            value={followUpBehavior}
            onValueChange={(value) => {
              const behavior = parseFollowUpBehavior(value);
              if (behavior !== null) updateSettings({ followUpBehavior: behavior });
            }}
          >
            <SelectTrigger
              size="sm"
              className="w-full sm:w-40"
              aria-label={t("followUp.title")}
            >
              <SelectValue>{t(`followUp.${followUpBehavior}`)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {FOLLOW_UP_BEHAVIOR_OPTIONS.map((behavior) => (
                <SelectItem key={behavior} hideIndicator value={behavior}>
                  {t(`followUp.${behavior}`)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        }
      />
      <SettingsRow
        title={t("resumeReview.title")}
        description={t("resumeReview.description")}
        resetAction={
          claudeResumeReview !== DEFAULT_UNIFIED_SETTINGS.claudeResumeReview ? (
            <SettingResetButton
              label={t("resumeReview.title")}
              onClick={() =>
                updateSettings({
                  claudeResumeReview: DEFAULT_UNIFIED_SETTINGS.claudeResumeReview,
                })
              }
            />
          ) : null
        }
        control={
          <Switch
            checked={claudeResumeReview}
            onCheckedChange={(checked) => updateSettings({ claudeResumeReview: Boolean(checked) })}
            aria-label={t("resumeReview.title")}
          />
        }
      />
      <SettingsRow
        title={t("wideLabels.title")}
        description={t("wideLabels.description")}
        resetAction={
          !wideComposerControlsAutoCollapse ? (
            <SettingResetButton
              label={t("wideLabels.title")}
              onClick={() => setWideComposerControlsAutoCollapse(true)}
            />
          ) : null
        }
        control={
          <Switch
            checked={wideComposerControlsAutoCollapse}
            onCheckedChange={(checked) => setWideComposerControlsAutoCollapse(Boolean(checked))}
            aria-label={t("wideLabels.title")}
          />
        }
      />
      <SettingsRow
        title={t("buildMode.title")}
        description={t("buildMode.description")}
        resetAction={
          !alwaysUseBuildMode ? (
            <SettingResetButton
              label={t("buildMode.title")}
              onClick={() => setAlwaysUseBuildMode(true)}
            />
          ) : null
        }
        control={
          <Switch
            checked={alwaysUseBuildMode}
            onCheckedChange={(checked) => setAlwaysUseBuildMode(Boolean(checked))}
            aria-label={t("buildMode.title")}
          />
        }
      />
    </SettingsSection>
  );
}
