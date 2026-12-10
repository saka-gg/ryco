import { useNavigation, type StaticScreenProps } from "@react-navigation/native";
import { EnvironmentId } from "@ryco/contracts/base-schemas";
import {
  CHAT_FOLDER_CLEANUP_DAY_OPTIONS,
  DEFAULT_RESPONSE_STREAMING_MODE,
  GIT_REF_NAME_PATTERN,
  type ChatFolderCleanupAfterDays,
  type GitWritingStyle,
  type NewThreadProviderFallbackMode,
  type ResponseStreamingMode,
} from "@ryco/contracts/settings";
import { NEW_THREAD_PROVIDER_FALLBACK_OPTIONS } from "@ryco/client-runtime/state/settings/usageFallbackSettings";
import { ScrollView, View } from "react-native";
import { mobileMachineMessages } from "@ryco/client-runtime/i18n/messages/mobileMachine";
import { settingsChatMessages } from "@ryco/client-runtime/i18n/messages/settingsChat";

import { AppText as Text } from "../../../components/AppText";
import { useTranslation, type Translator } from "../../../i18n";
import { SettingsRow } from "../components/SettingsRow";
import { SettingsSection } from "../components/SettingsSection";
import { SettingsSwitchRow } from "../components/SettingsSwitchRow";
import { ChoiceSettingRow, TextSettingRow } from "./MachineSettingRows";
import { UsageFallbackProviderRows } from "./UsageFallbackProviderRows";
import { useMachineSettings } from "./useMachineSettings";

type SettingsMachineWorkRouteScreenProps = StaticScreenProps<{ readonly environmentId: string }>;

const GIT_WRITING_INSTRUCTIONS_MAX_LENGTH = 4_000;

type MachineTranslator = Translator<typeof mobileMachineMessages.source>;

const streamingOptions = (
  t: Translator<typeof settingsChatMessages.source>,
): ReadonlyArray<{
  readonly value: ResponseStreamingMode;
  readonly label: string;
  readonly description: string;
}> => [
  {
    value: "paragraph",
    label: t("streaming.paragraph"),
    description: t("streaming.paragraphDescription"),
  },
  {
    value: "turn",
    label: t("streaming.turn"),
    description: t("streaming.turnDescription"),
  },
  {
    value: "token",
    label: t("streaming.tokenShort"),
    description: t("streaming.tokenDescription"),
  },
];

/** The choices of `newThreadsProviderFallback`, in `NEW_THREAD_PROVIDER_FALLBACK_OPTIONS` order. */
const providerFallbackOptions = (
  t: MachineTranslator,
): ReadonlyArray<{
  readonly value: NewThreadProviderFallbackMode;
  readonly label: string;
  readonly description: string;
}> =>
  NEW_THREAD_PROVIDER_FALLBACK_OPTIONS.map((option) => ({
    value: option.value,
    label: t(`work.limits.providerFallback.${option.value}`),
    description: t(`work.limits.providerFallback.${option.value}Description`),
  }));

const writingStyleOptions = (
  t: MachineTranslator,
): ReadonlyArray<{
  readonly value: GitWritingStyle;
  readonly label: string;
  readonly description: string;
}> => [
  {
    value: "default",
    label: t("work.writingStyle.default"),
    description: t("work.writingStyle.defaultDescription"),
  },
  {
    value: "repository",
    label: t("work.writingStyle.repository"),
    description: t("work.writingStyle.repositoryDescription"),
  },
  {
    value: "conventional",
    label: t("work.writingStyle.conventional"),
    description: t("work.writingStyle.conventionalDescription"),
  },
];

type CleanupChoice = "never" | `${(typeof CHAT_FOLDER_CLEANUP_DAY_OPTIONS)[number]}`;

const cleanupOptions = (
  t: MachineTranslator,
): ReadonlyArray<{ readonly value: CleanupChoice; readonly label: string }> => [
  ...CHAT_FOLDER_CLEANUP_DAY_OPTIONS.map((days) => ({
    value: `${days}` as CleanupChoice,
    label: t("work.chats.cleanupAfter", { count: days }),
  })),
  { value: "never", label: t("work.chats.cleanupNever") },
];

function cleanupChoice(days: ChatFolderCleanupAfterDays): CleanupChoice {
  return days === null ? "never" : (`${days}` as CleanupChoice);
}

function cleanupDays(choice: CleanupChoice): ChatFolderCleanupAfterDays {
  return choice === "never" ? null : (Number(choice) as ChatFolderCleanupAfterDays);
}

function usagePriceCount(count: number, t: MachineTranslator): string {
  return count === 0
    ? t("work.limits.usagePricesProvider")
    : t("work.limits.usagePricesCustom", { count });
}

function branchPrefixProblem(value: string, t: MachineTranslator): string | null {
  if (value.length > 128) return t("work.worktrees.prefixTooLong", { max: 128 });
  return GIT_REF_NAME_PATTERN.test(value) ? null : t("work.worktrees.prefixInvalid");
}

/**
 * One machine's work defaults: where chats and worktrees go, how commits and pull requests
 * are written, how replies stream to every client, and what happens at a usage limit. These
 * are shared settings: an edit here is this machine's value, like the desktop's row.
 */
export function SettingsMachineWorkRouteScreen(props: SettingsMachineWorkRouteScreenProps) {
  const t = useTranslation(mobileMachineMessages);
  const tChat = useTranslation(settingsChatMessages);
  const navigation = useNavigation();
  const environmentId = EnvironmentId.make(props.route.params.environmentId);
  const machine = useMachineSettings(environmentId);
  const settings = machine.config?.settings ?? null;
  const capabilities = machine.config?.environment.capabilities ?? null;
  if (settings === null) {
    return (
      <ScrollView contentInsetAdjustmentBehavior="automatic" className="flex-1 bg-screen">
        <SettingsSection>
          <SettingsRow
            first
            label={machine.connected ? t("machine.loading") : t("machine.notConnected")}
            detail={machine.connected ? undefined : t("machine.notConnectedDetail")}
          />
        </SettingsSection>
      </ScrollView>
    );
  }
  const off = !machine.editable;
  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      className="flex-1 bg-screen"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="on-drag"
      contentContainerStyle={{ paddingTop: 4, paddingBottom: 48 }}
    >
      {machine.readOnlyReason ? (
        <Text className="px-6 pt-3 text-xs text-foreground-muted">{machine.readOnlyReason}</Text>
      ) : null}
      {machine.error ? (
        <Text className="px-6 pt-3 text-xs text-danger-foreground">{machine.error}</Text>
      ) : null}

      <SettingsSection title={t("work.chats.title")} footer={t("work.chats.footer")}>
        <TextSettingRow
          first
          label={t("work.chats.folder")}
          value={settings.chatsRoot}
          emptyLabel={t("machine.default")}
          // oxlint-disable-next-line ryco/no-untranslated-text -- an example path, not prose
          placeholder="~/Ryco Chats"
          disabled={off}
          onSave={(value) => machine.writeShared("chatsRoot", value)}
        />
        <ChoiceSettingRow<CleanupChoice>
          label={t("work.chats.cleanup")}
          value={cleanupChoice(settings.chatFolderCleanupAfterDays)}
          options={cleanupOptions(t)}
          disabled={off}
          onPick={(choice) =>
            void machine.writeShared("chatFolderCleanupAfterDays", cleanupDays(choice))
          }
        />
      </SettingsSection>

      <SettingsSection title={t("work.worktrees.title")} footer={t("work.worktrees.footer")}>
        <TextSettingRow
          first
          label={t("work.worktrees.root")}
          value={settings.worktreeRoot}
          emptyLabel={t("machine.default")}
          // oxlint-disable-next-line ryco/no-untranslated-text -- an example path, not prose
          placeholder="~/ryco-worktrees"
          disabled={off}
          onSave={(value) => machine.writeShared("worktreeRoot", value)}
        />
        <TextSettingRow
          label={t("work.worktrees.prefix")}
          value={settings.worktreeBranchPrefix}
          emptyLabel={t("machine.none")}
          // oxlint-disable-next-line ryco/no-untranslated-text -- an example branch prefix, not prose
          placeholder="ryco"
          disabled={off}
          validate={(value) => branchPrefixProblem(value, t)}
          onSave={(value) => machine.writeShared("worktreeBranchPrefix", value)}
        />
        <SettingsSwitchRow
          label={t("work.worktrees.changeType")}
          detail={t("work.worktrees.changeTypeDetail")}
          value={settings.worktreeBranchChangeTypes}
          disabled={off}
          onValueChange={(value) => void machine.writeShared("worktreeBranchChangeTypes", value)}
        />
      </SettingsSection>

      <SettingsSection title={t("work.git.title")} footer={t("work.git.footer")}>
        {capabilities?.gitWritingStyle === true ? (
          <ChoiceSettingRow<GitWritingStyle>
            first
            label={t("work.git.writingStyle")}
            value={settings.gitWritingStyle}
            options={writingStyleOptions(t)}
            disabled={off}
            onPick={(style) => void machine.writeShared("gitWritingStyle", style)}
          />
        ) : null}
        <TextSettingRow
          first={capabilities?.gitWritingStyle !== true}
          label={t("work.git.commitMessages")}
          value={settings.commitMessageInstructions}
          emptyLabel={t("work.git.noInstructions")}
          placeholder={t("work.git.commitPlaceholder")}
          multiline
          maxLength={GIT_WRITING_INSTRUCTIONS_MAX_LENGTH}
          disabled={off}
          onSave={(value) => machine.writeShared("commitMessageInstructions", value)}
        />
        <TextSettingRow
          label={t("work.git.pullRequests")}
          value={settings.pullRequestInstructions}
          emptyLabel={t("work.git.noInstructions")}
          placeholder={t("work.git.pullRequestPlaceholder")}
          multiline
          maxLength={GIT_WRITING_INSTRUCTIONS_MAX_LENGTH}
          disabled={off}
          onSave={(value) => machine.writeShared("pullRequestInstructions", value)}
        />
        {capabilities?.changeRequestTemplates === true ? (
          <SettingsSwitchRow
            label={t("work.git.templates")}
            detail={t("work.git.templatesDetail")}
            value={settings.pullRequestTemplates}
            disabled={off}
            onValueChange={(value) => void machine.writeShared("pullRequestTemplates", value)}
          />
        ) : null}
      </SettingsSection>

      {capabilities?.responseStreamingModes === true ? (
        <SettingsSection title={tChat("responses.title")} footer={t("work.responses.footer")}>
          <ChoiceSettingRow<ResponseStreamingMode>
            first
            label={t("work.responses.showReplies")}
            value={settings.responseStreamingMode ?? DEFAULT_RESPONSE_STREAMING_MODE}
            options={streamingOptions(tChat)}
            disabled={off}
            onPick={(mode) => void machine.writeShared("responseStreamingMode", mode)}
          />
        </SettingsSection>
      ) : null}

      <SettingsSection title={t("work.limits.title")} footer={t("work.limits.footer")}>
        <SettingsSwitchRow
          first
          label={t("work.limits.autoResume")}
          detail={t("work.limits.autoResumeDetail")}
          value={settings.autoResumeLimitedThreads}
          disabled={off}
          onValueChange={(value) => void machine.writeShared("autoResumeLimitedThreads", value)}
        />
        <SettingsSwitchRow
          label={t("work.limits.snooze")}
          detail={t("work.limits.snoozeDetail")}
          value={settings.snoozeLimitedThreads}
          disabled={off}
          onValueChange={(value) => void machine.writeShared("snoozeLimitedThreads", value)}
        />
        {capabilities?.usageLimitAccountFallback === true ? (
          <>
            <SettingsSwitchRow
              label={t("work.limits.handOff")}
              detail={t("work.limits.handOffDetail")}
              value={settings.handOffLimitedThreads}
              disabled={off}
              onValueChange={(value) => void machine.writeShared("handOffLimitedThreads", value)}
            />
            <SettingsSwitchRow
              label={t("work.limits.avoid")}
              detail={t("work.limits.avoidDetail")}
              value={settings.newThreadsAvoidLimitedAccounts}
              disabled={off}
              onValueChange={(value) =>
                void machine.writeShared("newThreadsAvoidLimitedAccounts", value)
              }
            />
          </>
        ) : null}
        {capabilities?.usageLimitProviderFallback === true ? (
          <>
            <ChoiceSettingRow<NewThreadProviderFallbackMode>
              label={t("work.limits.providerFallback")}
              detail={t("work.limits.providerFallbackDetail")}
              value={settings.newThreadsProviderFallback}
              options={providerFallbackOptions(t)}
              disabled={off}
              onPick={(mode) => void machine.writeShared("newThreadsProviderFallback", mode)}
            />
            {settings.newThreadsProviderFallback !== "off" && machine.config ? (
              <UsageFallbackProviderRows
                providers={machine.config.providers}
                value={settings.usageFallbackProviders}
                disabled={off}
                onChange={(value) => void machine.write({ usageFallbackProviders: value })}
              />
            ) : null}
          </>
        ) : null}
        {capabilities?.usagePriceOverrides === true ? (
          <SettingsRow
            label={t("work.limits.usagePrices")}
            value={usagePriceCount(Object.keys(settings.usagePriceOverrides).length, t)}
            onPress={() => navigation.navigate("SettingsMachineUsagePrices", { environmentId })}
          />
        ) : null}
      </SettingsSection>
      <View className="h-2" />
    </ScrollView>
  );
}
