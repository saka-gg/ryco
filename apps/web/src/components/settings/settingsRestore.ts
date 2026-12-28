import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@ryco/contracts/settings";
import { isServerSettingKey } from "@ryco/shared/settingsOwnership";
import { Equal } from "effect";

/** The settings a restore resets; `settings` names each as `restore.setting.<key>`. */
const RESTORABLE_SETTINGS = [
  "timestampFormat",
  "language",
  "diffWordWrap",
  "diffIgnoreWhitespace",
  "changeRequestLinkTarget",
  "followUpBehavior",
  "sendShortcut",
  "claudeResumeReview",
  "usageLimitWarnings",
  "chatWidth",
  "deviceAutoShowFloating",
  "whatsNewAfterUpdate",
  "gitStatusPollIntervalMs",
  "sourceControlRefreshMode",
  "responseStreamingMode",
  "enableProviderUpdateChecks",
  "lowerAgentProcessPriority",
  "devicesEnabled",
  "agentDevicesEnabled",
  "continueThreadsAfterRestart",
  "autoResumeLimitedThreads",
  "snoozeLimitedThreads",
  "handOffLimitedThreads",
  "newThreadsAvoidLimitedAccounts",
  "newThreadsProviderFallback",
  "usageFallbackProviders",
  "promptSuggestions",
  "threadTitleMaxWords",
  "statisticsOutsideSessions",
  "defaultThreadEnvMode",
  "addProjectBaseDirectory",
  "confirmThreadArchive",
  "confirmThreadDelete",
  "temporaryChatRule",
  "confirmThreadUnpin",
  "notifyOnTurnCompleteWhenUnfocused",
  "threadNotificationSound",
  "threadNotificationToasts",
  "dictationSource",
  "dictationLanguage",
  "dictationOpenRouterModel",
  "readAloudVoice",
  "readAloudRate",
  "readAloudSkipCode",
  "textGenerationModelSelection",
  "commitMessageInstructions",
  "pullRequestInstructions",
  "gitWritingStyle",
  "pullRequestTemplates",
] as const satisfies ReadonlyArray<keyof UnifiedSettings>;

/** What a restore names: the theme, or a restorable setting. */
export type RestorableSettingKey = "theme" | (typeof RESTORABLE_SETTINGS)[number];

export function settingsRestorePlan(
  settings: UnifiedSettings,
  theme: string,
  scope: "client" | "node" | "all",
) {
  const resetTheme = scope !== "node" && theme !== "system";
  const keys: RestorableSettingKey[] = resetTheme ? ["theme"] : [];
  const patch: Record<string, unknown> = {};
  for (const key of RESTORABLE_SETTINGS) {
    if (scope !== "all" && isServerSettingKey(key) !== (scope === "node")) continue;
    if (Equal.equals(settings[key], DEFAULT_UNIFIED_SETTINGS[key])) continue;
    keys.push(key);
    patch[key] = DEFAULT_UNIFIED_SETTINGS[key];
  }
  return { keys, resetTheme, patch: patch as Partial<UnifiedSettings> };
}
