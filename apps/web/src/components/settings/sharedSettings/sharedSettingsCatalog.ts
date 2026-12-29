import { sourceTranslator, type Translator } from "@ryco/client-runtime/i18n";
import { settingsSharingMessages } from "@ryco/client-runtime/i18n/messages/settingsSharing";
import type { ServerSettings } from "@ryco/contracts/settings";
import { GIT_WRITING_STYLE_OPTIONS } from "@ryco/shared/gitWritingStyle";
import { projectPreferenceValueLabel } from "@ryco/shared/projectPreferences";
import type {
  ShareableServerSettingKey,
  ShareableSettingValue,
} from "@ryco/shared/settingsSharing";
import { WORKTREE_SUBMODULE_OPTIONS } from "@ryco/shared/worktreeSubmodules";

import type { SettingsPageSectionId } from "../settingsRegistry";

/**
 * Where each shared device setting lives on the settings page, its name, and how one value
 * reads in the device list, the hints of one-device mode, "Use … everywhere" and the compare
 * table. A shareable key added to the catalog fails typecheck here until it has a home.
 */
export interface SharedSettingDisplay<K extends ShareableServerSettingKey> {
  readonly section: SettingsPageSectionId;
  /** The English name, for callers that do not translate yet; rows read `sharedSettingTitle`. */
  readonly title: string;
  readonly format: (value: ShareableSettingValue<K>, t: SharingTranslator) => string;
}

export type SharingTranslator = Translator<typeof settingsSharingMessages.source>;

/** English, for callers that format without a translator (the settings file rows). */
export const ENGLISH_SHARING: SharingTranslator = sourceTranslator(settingsSharingMessages);
const english = (key: ShareableServerSettingKey): string => ENGLISH_SHARING(`setting.${key}.title`);

/** A shared setting's name in the language showing. */
export function sharedSettingTitle(key: ShareableServerSettingKey, t: SharingTranslator): string {
  return t(`setting.${key}.title`);
}

const onOff = (value: boolean, t: SharingTranslator): string =>
  value ? t("value.on") : t("value.off");
const text =
  (empty: "value.default" | "value.noPrefix" | "value.home" | "value.none") =>
  (value: string, t: SharingTranslator): string => {
    const line = value.trim().replace(/\s+/g, " ");
    if (!line) return t(empty);
    return line.length > 48 ? `${line.slice(0, 47)}…` : line;
  };
const days = (
  value: number | null,
  t: SharingTranslator,
  never: "value.never" | "value.forever" = "value.never",
): string => (value === null ? t(never) : t("value.days", { count: value }));
/** Days after "after" ("Archive after 3 days"), which German declines. */
const daysAfter = (value: number | null, t: SharingTranslator): string =>
  value === null ? t("value.neverInline") : t("value.daysAfter", { count: value });
const option = <T extends string>(
  options: ReadonlyArray<{ readonly value: T; readonly label: string }>,
  value: T,
): string => options.find((entry) => entry.value === value)?.label ?? value;

/** How a generated title length reads, in the setting's own control and in the device list. */
export const threadTitleWordsLabel = (words: number, t: SharingTranslator): string =>
  t("value.titleWords", { count: words });

const STREAMING_MODES: ReadonlySet<ServerSettings["responseStreamingMode"]> = new Set([
  "paragraph",
  "turn",
  "token",
]);
const TOKEN_MODES: ReadonlySet<ServerSettings["defaultAgentTokenMode"]> = new Set([
  "off",
  "balanced",
  "aggressive",
]);

export const SHARED_SETTING_DISPLAY: {
  readonly [K in ShareableServerSettingKey]: SharedSettingDisplay<K>;
} = {
  runSetupScript: {
    section: "projects",
    title: english("runSetupScript"),
    format: (value) => projectPreferenceValueLabel("runSetupScript", value),
  },
  responseStreamingMode: {
    section: "chat",
    title: english("responseStreamingMode"),
    format: (value, t) => (STREAMING_MODES.has(value) ? t(`value.streaming.${value}`) : value),
  },
  enableProviderUpdateChecks: {
    section: "updates",
    title: english("enableProviderUpdateChecks"),
    format: onOff,
  },
  automaticUpdates: { section: "updates", title: english("automaticUpdates"), format: onOff },
  continueThreadsAfterRestart: {
    section: "projects",
    title: english("continueThreadsAfterRestart"),
    format: onOff,
  },
  autoResumeLimitedThreads: {
    section: "usage",
    title: english("autoResumeLimitedThreads"),
    format: onOff,
  },
  snoozeLimitedThreads: { section: "usage", title: english("snoozeLimitedThreads"), format: onOff },
  handOffLimitedThreads: {
    section: "usage",
    title: english("handOffLimitedThreads"),
    format: onOff,
  },
  newThreadsAvoidLimitedAccounts: {
    section: "usage",
    title: english("newThreadsAvoidLimitedAccounts"),
    format: onOff,
  },
  newThreadsProviderFallback: {
    section: "usage",
    title: english("newThreadsProviderFallback"),
    format: (value, t) => t(`value.providerFallback.${value}`),
  },
  promptSuggestions: { section: "chat", title: english("promptSuggestions"), format: onOff },
  threadTitleMaxWords: {
    section: "chat",
    title: english("threadTitleMaxWords"),
    format: threadTitleWordsLabel,
  },
  storageRetention: {
    section: "data",
    title: english("storageRetention"),
    format: (value, t) =>
      t("value.retention", {
        mode: value.automatic ? t("value.automatic") : t("value.manual"),
        worktrees: days(value.completedWorktreeDays, t, "value.forever"),
        temporary: days(value.temporaryDataDays, t, "value.forever"),
      }),
  },
  lifecycleSuggestions: {
    section: "data",
    title: english("lifecycleSuggestions"),
    format: (value, t) =>
      t("value.cleanup", {
        archive: daysAfter(value.archiveInactiveThreadsDays, t),
        remove: daysAfter(value.removeArchivedCheckoutsDays, t),
      }),
  },
  worktreeRoot: {
    section: "projects",
    title: english("worktreeRoot"),
    format: text("value.default"),
  },
  chatsRoot: { section: "data", title: english("chatsRoot"), format: text("value.default") },
  chatFolderCleanupAfterDays: {
    section: "data",
    title: english("chatFolderCleanupAfterDays"),
    format: (value, t) => days(value, t),
  },
  worktreeSubmodules: {
    section: "projects",
    title: english("worktreeSubmodules"),
    format: (value) => option(WORKTREE_SUBMODULE_OPTIONS, value),
  },
  worktreeBranchPrefix: {
    section: "projects",
    title: english("worktreeBranchPrefix"),
    format: text("value.noPrefix"),
  },
  worktreeBranchChangeTypes: {
    section: "projects",
    title: english("worktreeBranchChangeTypes"),
    format: onOff,
  },
  worktreeDependencyReuse: {
    section: "projects",
    title: english("worktreeDependencyReuse"),
    format: (value) => projectPreferenceValueLabel("worktreeDependencyReuse", value),
  },
  defaultThreadEnvMode: {
    section: "projects",
    title: english("defaultThreadEnvMode"),
    format: (value) => projectPreferenceValueLabel("defaultThreadEnvMode", value),
  },
  defaultAgentTokenMode: {
    section: "plugins",
    title: english("defaultAgentTokenMode"),
    format: (value, t) => (TOKEN_MODES.has(value) ? t(`value.tokenMode.${value}`) : value),
  },
  tokenSaving: { section: "plugins", title: english("tokenSaving"), format: onOff },
  addProjectBaseDirectory: {
    section: "projects",
    title: english("addProjectBaseDirectory"),
    format: text("value.home"),
  },
  commitMessageInstructions: {
    section: "source-control",
    title: english("commitMessageInstructions"),
    format: text("value.none"),
  },
  pullRequestInstructions: {
    section: "source-control",
    title: english("pullRequestInstructions"),
    format: text("value.none"),
  },
  gitWritingStyle: {
    section: "source-control",
    title: english("gitWritingStyle"),
    format: (value) => option(GIT_WRITING_STYLE_OPTIONS, value),
  },
  pullRequestTemplates: {
    section: "source-control",
    title: english("pullRequestTemplates"),
    format: onOff,
  },
  threadAutoSettleAfterDays: {
    section: "inbox",
    title: english("threadAutoSettleAfterDays"),
    format: (value, t) =>
      value === null ? t("value.off") : t("value.after", { duration: daysAfter(value, t) }),
  },
  usagePriceOverrides: {
    section: "usage",
    title: english("usagePriceOverrides"),
    format: (value, t) => {
      const count = Object.keys(value).length;
      return count === 0 ? t("value.defaultPrices") : t("value.customPrices", { count });
    },
  },
  agentControl: {
    section: "agent-control",
    title: english("agentControl"),
    format: (value, t) =>
      value.delegation.maxDepth === null &&
      value.delegation.maxTasksPerTree === null &&
      (value.delegation.maxConcurrentTasks ?? null) === null
        ? onOff(value.enabled, t)
        : t("value.customLimits", { state: onOff(value.enabled, t) }),
  },
};

/** One value of a key as its rows read it. */
export function formatSharedSettingValue<K extends ShareableServerSettingKey>(
  key: K,
  value: ShareableSettingValue<K> | undefined,
  t: SharingTranslator = ENGLISH_SHARING,
): string {
  if (value === undefined) return t("value.unknown");
  return (SHARED_SETTING_DISPLAY[key] as SharedSettingDisplay<K>).format(value, t);
}

/** The settings element id of a shared row, which the compare table and Open buttons reveal. */
export function sharedSettingRowId(key: ShareableServerSettingKey): string {
  return `shared-setting-${key}`;
}

const SECTIONS_WITH_SHARED_ROWS: ReadonlySet<SettingsPageSectionId> = new Set(
  Object.values(SHARED_SETTING_DISPLAY).map((entry) => entry.section),
);

/** Whether a section has rows of shared device settings (it offers "All devices"). */
export function sectionHasSharedSettings(section: SettingsPageSectionId): boolean {
  return SECTIONS_WITH_SHARED_ROWS.has(section);
}
