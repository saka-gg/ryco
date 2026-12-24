import type { KVService } from "@ryco/client-runtime/platform";
import type { ReadAloudSettings } from "@ryco/client-runtime/read-aloud";
import { uniqueModelFavorites } from "@ryco/client-runtime/state/composer";
import { PushAlertKind } from "@ryco/contracts/push";
import {
  ModelFavorite,
  SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
  type SidebarAutoSettleAfterDays,
} from "@ryco/contracts/settings";
import { READ_ALOUD_MAX_RATE, READ_ALOUD_MIN_RATE } from "@ryco/contracts/voice";
import * as Schema from "effect/Schema";

import { CHATS_FILTERS, type ChatsFilter } from "../features/chats/model/chatsListModel.ts";

// What this device remembers of a person's choices, for both phone apps: one JSON object
// under one key. Never a secret, and nothing that belongs to a machine.

const PREFERENCES_KEY = "ryco.preferences";

/** Longest stored voice identifier, as the web setting allows. */
const READ_ALOUD_VOICE_MAX_LENGTH = 512;

/**
 * Reads one stored value: anything may be in there, from a newer build or an older one.
 * Undefined for what this build cannot use, which leaves the default.
 */
type Read<Value> = (stored: unknown) => Value | undefined;

const flag: Read<boolean> = (stored) => (typeof stored === "boolean" ? stored : undefined);
const number: Read<number> = (stored) => (typeof stored === "number" ? stored : undefined);
const orNull =
  <Value>(read: Read<Value>): Read<Value | null> =>
  (stored) =>
    stored === null ? null : read(stored);
const oneOf =
  <const Value>(values: ReadonlyArray<Value>): Read<Value> =>
  (stored) =>
    values.find((value) => value === stored);
/** Keeps the items that can be read. */
const listOf =
  <Value>(read: Read<Value>): Read<ReadonlyArray<Value>> =>
  (stored) =>
    Array.isArray(stored)
      ? stored.flatMap((item) => {
          const value = read(item);
          return value === undefined ? [] : [value];
        })
      : undefined;
const mapped =
  <Value, Result>(read: Read<Value>, map: (value: Value) => Result | undefined): Read<Result> =>
  (stored) => {
    const value = read(stored);
    return value === undefined ? undefined : map(value);
  };
const text: Read<string> = (stored) => (typeof stored === "string" ? stored : undefined);
const schema =
  <S extends Schema.Codec<unknown, unknown>>(codec: S): Read<S["Type"]> =>
  (stored) => {
    const result = Schema.decodeUnknownOption(codec)(stored);
    return result._tag === "Some" ? result.value : undefined;
  };

/**
 * Every preference, by its key in the stored object. To add one, add a line; renaming a key
 * forgets what is stored under it. Unset always means the default the comment names.
 */
const PREFERENCES = {
  favorites: mapped(listOf(schema(ModelFavorite)), uniqueModelFavorites),
  liveActivitiesEnabled: flag,
  /**
   * The Hub may start the Live Activity by push when a task begins while Ryco is closed
   * (iOS 17.2+, `docs/live-activity-push.md`). Unset means off.
   */
  liveActivityStartByPush: flag,
  baseFontSize: number,
  terminalFontSize: orNull(number),
  markdownFontSize: number,
  codeFontSize: orNull(number),
  codeWordBreak: flag,
  connectOnboardingOptOutAccounts: listOf(text),
  collapsedProjectGroups: listOf(text),
  /** The same repository on several machines is one project. Unset means on. */
  projectGroupingEnabled: flag,
  threadListV2Enabled: flag,
  /** For machines without a rule of their own; null never. Unset means `resolveAutoSettleAfterDays`. */
  sidebarAutoSettleAfterDays: oneOf<SidebarAutoSettleAfterDays>([
    ...SIDEBAR_AUTO_SETTLE_DAY_OPTIONS,
    null,
  ]),
  /** The chip chosen over the Chats list. Unset means all. The Expo app does not remember it. */
  chatsFilter: oneOf<ChatsFilter>(CHATS_FILTERS),
  /**
   * Keep bounded recent conversation text on this device so a thread opens with
   * its last messages before any connection is ready. Unset means on.
   */
  rememberThreadContent: flag,
  /** Local notifications when a thread finishes, fails or needs you. Unset means off. */
  threadAlerts: flag,
  /** Thread alerts play the system sound. Unset means off. */
  threadAlertSound: flag,
  /**
   * Thread alerts also reach this device while Ryco is closed, through the Hub
   * (`docs/push-alerts.md`). Unset means never turned on.
   */
  backgroundAlerts: flag,
  /**
   * Alert kinds the person turned off, for this device's own alerts and for background alerts
   * alike. Unset means every kind; a kind added later starts on.
   */
  mutedAlertKinds: mapped(listOf(schema(PushAlertKind)), (kinds): ReadonlyArray<PushAlertKind> => [
    ...new Set(kinds),
  ]),
  /**
   * Review a send that resumes a large, idle Claude conversation first; "Don't ask
   * again" turns it off. Unset means on.
   */
  claudeResumeReview: flag,
  /**
   * Usage-limit warnings in chats (`usageLimitNoticePresentation`). Off hides them; a limit that
   * stops a thread still shows, compactly. Unset means on.
   */
  usageLimitWarnings: flag,
  /** Sharing mode turned on by hand (docs/sharing-mode.md). Unset means off. */
  sharingMode: flag,
  /** Thread tags hidden while sharing mode is on. Unset means none. */
  privateThreadTags: listOf(text),
  /** A light haptic tick as an open thread's reply streams in. Unset means on. */
  streamHaptics: flag,
  /** Read aloud speed, 1 for normal (as on web). Unset means 1. */
  readAloudRate: mapped(number, (rate) =>
    Number.isFinite(rate)
      ? Math.min(READ_ALOUD_MAX_RATE, Math.max(READ_ALOUD_MIN_RATE, rate))
      : undefined,
  ),
  /** The iOS voice (`AVSpeechSynthesisVoice.identifier`) replies are read in; unset or empty for the system default. */
  readAloudVoice: mapped(text, (stored) => {
    const voice = stored.trim();
    return voice.length <= READ_ALOUD_VOICE_MAX_LENGTH ? voice : undefined;
  }),
  /** Read aloud passes over code blocks. Unset means on. */
  readAloudSkipCode: flag,
  /**
   * The interface language: a locale code, or "system" (unset) to follow the device's
   * languages (`src/i18n`, docs/i18n.md). An open string, so a newer build's code never fails.
   */
  language: mapped(text, (language) => (language.length > 0 ? language : undefined)),
};

export type Preferences = {
  readonly [Key in keyof typeof PREFERENCES]?: Exclude<
    ReturnType<(typeof PREFERENCES)[Key]>,
    undefined
  >;
};

/** The preferences that can be read, and nothing else. Never throws. */
export function sanitizePreferences(parsed: Preferences): Preferences {
  return Object.fromEntries(
    Object.entries(PREFERENCES).flatMap(([key, read]: [string, Read<unknown>]) => {
      const value = read(parsed[key as keyof Preferences]);
      return value === undefined ? [] : [[key, value]];
    }),
  );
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
