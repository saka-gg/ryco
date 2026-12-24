import * as Schema from "effect/Schema";
import { ModelFavorite } from "@ryco/contracts/settings";
import { PushAlertKind } from "@ryco/contracts/push";
import { READ_ALOUD_MAX_RATE, READ_ALOUD_MIN_RATE } from "@ryco/contracts/voice";
import type { ReadAloudSettings } from "@ryco/client-runtime/read-aloud";
import { uniqueModelFavorites } from "@ryco/client-runtime/state/composer";
import {
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  type SidebarAutoSettleAfterDays,
} from "@ryco/contracts/settings";

import type { KVService } from "@ryco/client-runtime/platform";

// Device-local preferences store (§3-2). Replaces upstream's Effect/atom
// `state/preferences` + `persistence/mobile-preferences` (Semaphore/MobileDatabase)
// with a plain external store persisted through the injected `mobileKV`
// (expo-sqlite). Last-write-wins (no optimistic-version reconciliation — MVP
// faithful for a single device). The `Preferences` shape and `sanitizePreferences`
// are ported verbatim from the upstream reference (device-local; a superset of
// `@ryco/contracts/settings::ClientSettings`).

const PREFERENCES_KEY = "ryco.preferences";

export interface Preferences {
  readonly favorites?: ReadonlyArray<ModelFavorite>;
  readonly liveActivitiesEnabled?: boolean;
  /**
   * The Hub may start the Live Activity by push when a task begins while Ryco is closed
   * (iOS 17.2+, `docs/live-activity-push.md`). Unset means off.
   */
  readonly liveActivityStartByPush?: boolean;
  readonly baseFontSize?: number;
  readonly terminalFontSize?: number | null;
  readonly markdownFontSize?: number;
  readonly codeFontSize?: number | null;
  readonly codeWordBreak?: boolean;
  readonly connectOnboardingOptOutAccounts?: ReadonlyArray<string>;
  readonly collapsedProjectGroups?: readonly string[];
  readonly projectGroupingEnabled?: boolean;
  readonly threadListV2Enabled?: boolean;
  readonly sidebarAutoSettleAfterDays?: SidebarAutoSettleAfterDays;
  /**
   * Keep bounded recent conversation text on this device so a thread opens with
   * its last messages before any connection is ready. Unset means on.
   */
  readonly rememberThreadContent?: boolean;
  /** Local notifications when a thread finishes, fails or needs you. Unset means off. */
  readonly threadAlerts?: boolean;
  /** Thread alerts play the system sound. Unset means off. */
  readonly threadAlertSound?: boolean;
  /**
   * Thread alerts also reach this device while Ryco is closed, through the Hub
   * (`docs/push-alerts.md`). Unset means never turned on.
   */
  readonly backgroundAlerts?: boolean;
  /**
   * Alert kinds the person turned off, for this device's own alerts and for background alerts
   * alike. Unset means every kind; a kind added later starts on.
   */
  readonly mutedAlertKinds?: ReadonlyArray<PushAlertKind>;
  /**
   * Review a send that resumes a large, idle Claude conversation first; "Don't ask
   * again" turns it off. Unset means on.
   */
  readonly claudeResumeReview?: boolean;
  /**
   * Usage-limit warnings in chats (`usageLimitNoticePresentation`). Off hides them; a limit that
   * stops a thread still shows, compactly. Unset means on.
   */
  readonly usageLimitWarnings?: boolean;
  /** Sharing mode turned on by hand (docs/sharing-mode.md). Unset means off. */
  readonly sharingMode?: boolean;
  /** Thread tags hidden while sharing mode is on. Unset means none. */
  readonly privateThreadTags?: ReadonlyArray<string>;
  /** A light haptic tick as an open thread's reply streams in. Unset means on. */
  readonly streamHaptics?: boolean;
  /** Read aloud speed, 1 for normal (as on web). Unset means 1. */
  readonly readAloudRate?: number;
  /** The iOS voice (`AVSpeechSynthesisVoice.identifier`) replies are read in; unset or empty for the system default. */
  readonly readAloudVoice?: string;
  /** Read aloud passes over code blocks. Unset means on. */
  readonly readAloudSkipCode?: boolean;
  /**
   * The interface language: a locale code, or "system" (unset) to follow the device's
   * languages (`src/i18n`, docs/i18n.md). An open string, so a newer build's code never fails.
   */
  readonly language?: string;
}

/** Longest stored voice identifier, as the web setting allows. */
const READ_ALOUD_VOICE_MAX_LENGTH = 512;

export function sanitizePreferences(parsed: Preferences): Preferences {
  const preferences: {
    favorites?: ReadonlyArray<ModelFavorite>;
    liveActivitiesEnabled?: boolean;
    liveActivityStartByPush?: boolean;
    baseFontSize?: number;
    terminalFontSize?: number | null;
    markdownFontSize?: number;
    codeFontSize?: number | null;
    codeWordBreak?: boolean;
    connectOnboardingOptOutAccounts?: ReadonlyArray<string>;
    collapsedProjectGroups?: readonly string[];
    projectGroupingEnabled?: boolean;
    threadListV2Enabled?: boolean;
    sidebarAutoSettleAfterDays?: SidebarAutoSettleAfterDays;
    rememberThreadContent?: boolean;
    threadAlerts?: boolean;
    threadAlertSound?: boolean;
    backgroundAlerts?: boolean;
    mutedAlertKinds?: ReadonlyArray<PushAlertKind>;
    claudeResumeReview?: boolean;
    usageLimitWarnings?: boolean;
    sharingMode?: boolean;
    privateThreadTags?: ReadonlyArray<string>;
    streamHaptics?: boolean;
    readAloudRate?: number;
    readAloudVoice?: string;
    readAloudSkipCode?: boolean;
    language?: string;
  } = {};

  if (typeof parsed.liveActivitiesEnabled === "boolean") {
    preferences.liveActivitiesEnabled = parsed.liveActivitiesEnabled;
  }
  if (typeof parsed.liveActivityStartByPush === "boolean") {
    preferences.liveActivityStartByPush = parsed.liveActivityStartByPush;
  }
  if (typeof parsed.baseFontSize === "number") preferences.baseFontSize = parsed.baseFontSize;
  if (typeof parsed.terminalFontSize === "number" || parsed.terminalFontSize === null) {
    preferences.terminalFontSize = parsed.terminalFontSize;
  }
  if (typeof parsed.markdownFontSize === "number") {
    preferences.markdownFontSize = parsed.markdownFontSize;
  }
  if (typeof parsed.codeFontSize === "number" || parsed.codeFontSize === null) {
    preferences.codeFontSize = parsed.codeFontSize;
  }
  if (typeof parsed.codeWordBreak === "boolean") preferences.codeWordBreak = parsed.codeWordBreak;
  if (Array.isArray(parsed.connectOnboardingOptOutAccounts)) {
    preferences.connectOnboardingOptOutAccounts = parsed.connectOnboardingOptOutAccounts.filter(
      (account): account is string => typeof account === "string",
    );
  }
  if (Array.isArray(parsed.collapsedProjectGroups)) {
    preferences.collapsedProjectGroups = parsed.collapsedProjectGroups.filter(
      (key): key is string => typeof key === "string",
    );
  }
  if (typeof parsed.projectGroupingEnabled === "boolean") {
    preferences.projectGroupingEnabled = parsed.projectGroupingEnabled;
  }
  if (typeof parsed.threadListV2Enabled === "boolean") {
    preferences.threadListV2Enabled = parsed.threadListV2Enabled;
  }
  if (
    parsed.sidebarAutoSettleAfterDays === null ||
    (typeof parsed.sidebarAutoSettleAfterDays === "number" &&
      SIDEBAR_AUTO_SETTLE_DAY_OPTIONS.includes(
        parsed.sidebarAutoSettleAfterDays as Exclude<SidebarAutoSettleAfterDays, null>,
      ))
  ) {
    preferences.sidebarAutoSettleAfterDays = parsed.sidebarAutoSettleAfterDays;
  }
  if (typeof parsed.rememberThreadContent === "boolean") {
    preferences.rememberThreadContent = parsed.rememberThreadContent;
  }
  if (typeof parsed.threadAlerts === "boolean") preferences.threadAlerts = parsed.threadAlerts;
  if (typeof parsed.threadAlertSound === "boolean") {
    preferences.threadAlertSound = parsed.threadAlertSound;
  }
  if (typeof parsed.backgroundAlerts === "boolean") {
    preferences.backgroundAlerts = parsed.backgroundAlerts;
  }
  if (typeof parsed.streamHaptics === "boolean") {
    preferences.streamHaptics = parsed.streamHaptics;
  }
  if (typeof parsed.language === "string" && parsed.language.length > 0) {
    preferences.language = parsed.language;
  }
  if (Array.isArray(parsed.mutedAlertKinds)) {
    const isKind = Schema.is(PushAlertKind);
    preferences.mutedAlertKinds = [...new Set(parsed.mutedAlertKinds.filter(isKind))];
  }
  if (typeof parsed.claudeResumeReview === "boolean") {
    preferences.claudeResumeReview = parsed.claudeResumeReview;
  }
  if (typeof parsed.readAloudRate === "number" && Number.isFinite(parsed.readAloudRate)) {
    preferences.readAloudRate = Math.min(
      READ_ALOUD_MAX_RATE,
      Math.max(READ_ALOUD_MIN_RATE, parsed.readAloudRate),
    );
  }
  if (typeof parsed.readAloudVoice === "string") {
    const voice = parsed.readAloudVoice.trim();
    if (voice.length <= READ_ALOUD_VOICE_MAX_LENGTH) preferences.readAloudVoice = voice;
  }
  if (typeof parsed.readAloudSkipCode === "boolean") {
    preferences.readAloudSkipCode = parsed.readAloudSkipCode;
  }
  if (typeof parsed.usageLimitWarnings === "boolean") {
    preferences.usageLimitWarnings = parsed.usageLimitWarnings;
  }
  if (typeof parsed.sharingMode === "boolean") preferences.sharingMode = parsed.sharingMode;
  if (Array.isArray(parsed.privateThreadTags)) {
    preferences.privateThreadTags = parsed.privateThreadTags.filter(
      (tag): tag is string => typeof tag === "string",
    );
  }
  if (Array.isArray(parsed.favorites)) {
    const decode = Schema.decodeUnknownOption(ModelFavorite);
    preferences.favorites = uniqueModelFavorites(
      parsed.favorites.flatMap((favorite) => {
        const result = decode(favorite);
        return result._tag === "Some" ? [result.value] : [];
      }),
    );
  }
  return preferences;
}

function parsePayload(raw: string | null): Preferences | null {
  if (raw === null || !raw.trim()) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
    ? (parsed as Preferences)
    : null;
}

type Listener = () => void;

interface PreferencesStoreState {
  readonly preferences: Preferences;
  readonly hydrated: boolean;
}

const EMPTY_PREFERENCES: Preferences = {};

export type PreferencesStore = ReturnType<typeof createPreferencesStore>;

/** This device's preferences, kept under one storage key. */
export function createPreferencesStore(kv: KVService) {
  let state: PreferencesStoreState = { preferences: EMPTY_PREFERENCES, hydrated: false };
  const listeners = new Set<Listener>();
  let hydrationStarted = false;
  /** Changes made before the stored preferences loaded, merged over them once they do. */
  let pendingBeforeHydration: Partial<Preferences> | null = null;
  /** Bumped by the test reset, so a load still in flight cannot land in a fresh store. */
  let hydrationGeneration = 0;

  function emit(): void {
    for (const listener of listeners) listener();
  }

  function setState(next: PreferencesStoreState): void {
    state = next;
    emit();
  }

  function persistPreferences(preferences: Preferences): void {
    void kv.setItem(PREFERENCES_KEY, JSON.stringify(preferences)).catch(() => {
      // Fire-and-forget: a failed write leaves the in-memory value authoritative
      // until the next successful write (last-write-wins).
    });
  }

  /** Idempotently async-load the persisted blob once, then mark hydrated. */
  function hydratePreferences(): void {
    if (hydrationStarted) return;
    hydrationStarted = true;
    const generation = hydrationGeneration;
    void (async () => {
      let stored: Preferences = EMPTY_PREFERENCES;
      let read = true;
      try {
        const parsed = parsePayload(await kv.getItem(PREFERENCES_KEY));
        if (parsed) stored = sanitizePreferences(parsed);
      } catch {
        // Degrade to defaults on any read failure (MVP last-write-wins).
        read = false;
      }
      if (generation !== hydrationGeneration) return;
      const pending = pendingBeforeHydration;
      pendingBeforeHydration = null;
      const preferences =
        pending === null ? stored : sanitizePreferences({ ...stored, ...pending });
      setState({ preferences, hydrated: true });
      // A change made while loading is saved over what was stored; after a failed read nothing
      // is written, so preferences that could not be read are not replaced by the change alone.
      if (pending !== null && read) persistPreferences(preferences);
    })();
  }

  /**
   * Shallow-merge a patch and persist it; before hydration the patch is merged over the stored
   * preferences once they load.
   */
  function updatePreferences(patch: Partial<Preferences>): void {
    const next = sanitizePreferences({ ...state.preferences, ...patch });
    if (!state.hydrated) {
      // Shown at once, saved once the stored preferences are loaded: writing now would
      // replace all of them with this change.
      pendingBeforeHydration = { ...pendingBeforeHydration, ...patch };
      setState({ preferences: next, hydrated: false });
      hydratePreferences();
      return;
    }
    setState({ preferences: next, hydrated: true });
    persistPreferences(next);
  }

  function getPreferencesSnapshot(): Preferences {
    return state.preferences;
  }

  function isPreferencesHydrated(): boolean {
    return state.hydrated;
  }

  /**
   * Whether recent conversation text may be kept on this device. Conversations
   * are kept unless the user turned the setting off; `preferences` defaults to
   * the current ones and is read as the default before they hydrate.
   */
  function isThreadContentCacheEnabled(preferences: Preferences = state.preferences): boolean {
    return preferences.rememberThreadContent !== false;
  }

  /**
   * Whether sends from this device get the Claude resume review. On unless the user turned
   * it off; read at each send, so a change applies to the next one.
   */
  function isClaudeResumeReviewEnabled(preferences: Preferences = state.preferences): boolean {
    return preferences.claudeResumeReview !== false;
  }

  /** Whether chats show usage-limit warnings in full. On unless turned off. */
  function isUsageLimitWarningsEnabled(preferences: Preferences = state.preferences): boolean {
    return preferences.usageLimitWarnings !== false;
  }

  /** Whether an open thread ticks a haptic as its reply streams. On unless turned off. */
  function isStreamHapticsEnabled(preferences: Preferences = state.preferences): boolean {
    return preferences.streamHaptics !== false;
  }

  /** Read aloud settings with web's defaults: normal speed, the system voice, code skipped. */
  function readAloudSettingsOf(preferences: Preferences = state.preferences): ReadAloudSettings {
    return {
      rate: preferences.readAloudRate ?? 1,
      voice: preferences.readAloudVoice ?? "",
      skipCode: preferences.readAloudSkipCode !== false,
    };
  }

  function subscribePreferences(listener: Listener): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  /** Starts hydration if needed and resolves once the persisted preferences are loaded. */
  function whenPreferencesHydrated(): Promise<void> {
    hydratePreferences();
    if (state.hydrated) return Promise.resolve();
    return new Promise((resolve) => {
      const unsubscribe = subscribePreferences(() => {
        if (!state.hydrated) return;
        unsubscribe();
        resolve();
      });
    });
  }

  /** Test seam: reset the singleton store and hydration latch. */
  function resetPreferencesStoreForTests(): void {
    state = { preferences: EMPTY_PREFERENCES, hydrated: false };
    hydrationStarted = false;
    pendingBeforeHydration = null;
    hydrationGeneration += 1;
    listeners.clear();
  }

  return {
    hydratePreferences,
    updatePreferences,
    getPreferencesSnapshot,
    isPreferencesHydrated,
    isThreadContentCacheEnabled,
    isClaudeResumeReviewEnabled,
    isUsageLimitWarningsEnabled,
    isStreamHapticsEnabled,
    readAloudSettingsOf,
    subscribePreferences,
    whenPreferencesHydrated,
    resetPreferencesStoreForTests,
  };
}
