import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@ryco/contracts/settings";
import { isServerSettingKey } from "@ryco/shared/settingsOwnership";
import { Equal } from "effect";

const RESTORABLE_SETTINGS = {
  timestampFormat: "Time format",
  language: "Language",
  diffWordWrap: "Diff line wrapping",
  diffIgnoreWhitespace: "Diff whitespace changes",
  changeRequestLinkTarget: "Pull request links",
  followUpBehavior: "Follow-up while working",
  sendShortcut: "Send shortcut",
  claudeResumeReview: "Claude resume review",
  usageLimitWarnings: "Usage-limit warnings",
  chatWidth: "Chat width",
  openChatTabs: "Open chat tabs",
  deviceAutoShowFloating: "Float devices agents open",
  whatsNewAfterUpdate: "What's new after updates",
  gitStatusPollIntervalMs: "Remote Git status",
  sourceControlRefreshMode: "PR & workflow updates",
  responseStreamingMode: "Response streaming",
  enableProviderUpdateChecks: "Provider update checks",
  lowerAgentProcessPriority: "Lower agent CPU priority",
  devicesEnabled: "Use simulators",
  agentDevicesEnabled: "Agents can use simulators",
  continueThreadsAfterRestart: "Continue after restart",
  autoResumeLimitedThreads: "Auto-resume limited threads",
  snoozeLimitedThreads: "Snooze limited threads",
  handOffLimitedThreads: "Switch accounts when a thread hits a limit",
  newThreadsAvoidLimitedAccounts: "New threads skip accounts out of usage",
  newThreadsProviderFallback: "Other providers for new threads",
  usageFallbackProviders: "Fallback provider order",
  promptSuggestions: "Suggest next prompt",
  threadTitleMaxWords: "Generated title length",
  statisticsOutsideSessions: "Count sessions outside Ryco",
  defaultThreadEnvMode: "New thread mode",
  addProjectBaseDirectory: "Add project base directory",
  confirmThreadArchive: "Archive confirmation",
  confirmThreadDelete: "Delete confirmation",
  confirmThreadUnpin: "Unpin confirmation",
  notifyOnTurnCompleteWhenUnfocused: "Thread alerts",
  threadNotificationSound: "Alert sound",
  threadNotificationToasts: "In-app alerts",
  dictationSource: "Dictation",
  dictationLanguage: "Dictation language",
  dictationOpenRouterModel: "OpenRouter transcription model",
  readAloudVoice: "Read aloud voice",
  readAloudRate: "Read aloud speed",
  readAloudSkipCode: "Skip code when reading aloud",
  textGenerationModelSelection: "Git writing model",
  commitMessageInstructions: "Commit message instructions",
  pullRequestInstructions: "Pull request instructions",
  gitWritingStyle: "Writing style",
  pullRequestTemplates: "Pull request templates",
} as const satisfies Partial<Record<keyof UnifiedSettings, string>>;

export function settingsRestorePlan(
  settings: UnifiedSettings,
  theme: string,
  scope: "client" | "node" | "all",
) {
  const resetTheme = scope !== "node" && theme !== "system";
  const labels: string[] = resetTheme ? ["Theme"] : [];
  const patch: Record<string, unknown> = {};
  for (const key of Object.keys(RESTORABLE_SETTINGS) as (keyof typeof RESTORABLE_SETTINGS)[]) {
    if (scope !== "all" && isServerSettingKey(key) !== (scope === "node")) continue;
    if (Equal.equals(settings[key], DEFAULT_UNIFIED_SETTINGS[key])) continue;
    labels.push(RESTORABLE_SETTINGS[key]);
    patch[key] = DEFAULT_UNIFIED_SETTINGS[key];
  }
  return { labels, resetTheme, patch: patch as Partial<UnifiedSettings> };
}
