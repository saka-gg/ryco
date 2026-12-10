// Dictation into a composer, shared by the phone, browser and desktop clients:
// where the spoken text lands in the draft, how the level meter reads the
// microphone, which language to recognize, and what each failure tells the
// person. Platform engines (iOS speech recognition, Apple Speech on the Mac,
// a browser's recognizer, a cloud service through the environment) only
// report results; `session.ts` folds them into the draft.

import type { VoiceCloudProvider } from "@ryco/contracts/voice";

export type DictationPhase = "idle" | "preparing" | "listening" | "finishing" | "error";

/**
 * Where a failure is fixed: the system's or browser's permission settings
 * (`settings`), or this app's voice settings (`voice-settings`).
 */
export type DictationErrorAction = "settings" | "voice-settings";

export interface DictationState {
  readonly phase: DictationPhase;
  readonly error: string | null;
  readonly errorAction: DictationErrorAction | null;
}

export const DICTATION_IDLE: DictationState = { phase: "idle", error: null, errorAction: null };

/** The draft and its caret or selection when dictation started; speech replaces the selection. */
export interface DictationAnchor {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/** Final segments so far plus the segment iOS is still revising. */
export interface DictationTranscript {
  readonly committed: string;
  readonly partial: string;
}

export const EMPTY_DICTATION_TRANSCRIPT: DictationTranscript = { committed: "", partial: "" };

/**
 * Folds one recognition result in. A final result closes its segment; later
 * segments arrive with their own leading space, as in the Web Speech API.
 */
export function applyDictationResult(
  transcript: DictationTranscript,
  result: { readonly text: string; readonly isFinal: boolean },
): DictationTranscript {
  if (!result.isFinal) return { committed: transcript.committed, partial: result.text };
  if (result.text.length === 0) return { committed: transcript.committed, partial: "" };
  return { committed: transcript.committed + result.text, partial: "" };
}

export function dictationTranscriptText(transcript: DictationTranscript): string {
  return `${transcript.committed}${transcript.partial}`.replace(/\s+/g, " ").trim();
}

/**
 * The draft with the spoken text in place of the anchor's selection, spaced
 * from the words around it, and the caret just after it.
 */
export function composeDictationDraft(
  anchor: DictationAnchor,
  spoken: string,
): { readonly text: string; readonly cursor: number } {
  const start = Math.max(0, Math.min(anchor.start, anchor.text.length));
  const end = Math.max(start, Math.min(anchor.end, anchor.text.length));
  const before = anchor.text.slice(0, start);
  const after = anchor.text.slice(end);
  if (spoken.length === 0) return { text: anchor.text, cursor: end };
  const lead = before.length > 0 && !/\s$/.test(before) ? " " : "";
  const trail = after.length > 0 && !/^\s/.test(after) ? " " : "";
  const inserted = `${lead}${spoken}${trail}`;
  return { text: `${before}${inserted}${after}`, cursor: before.length + inserted.length };
}

/** Bars the level meter draws, newest last. */
export const DICTATION_LEVEL_SAMPLES = 24;

/** iOS reports the input level from -2 (silence) to 10 (loud); the meter wants 0…1. */
export function normalizeDictationVolume(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, (value + 2) / 12));
}

export function pushDictationLevel(
  levels: ReadonlyArray<number>,
  level: number,
): ReadonlyArray<number> {
  const next = [...levels, level];
  return next.length > DICTATION_LEVEL_SAMPLES ? next.slice(-DICTATION_LEVEL_SAMPLES) : next;
}

/** How long until the elapsed time `elapsedMs` into a recording reaches its next whole second. */
export function dictationElapsedTickDelayMs(elapsedMs: number): number {
  return 1000 - (Math.max(0, elapsedMs) % 1000);
}

export function formatDictationElapsed(seconds: number): string {
  const whole = Math.max(0, Math.floor(seconds));
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, "0")}`;
}

/**
 * The recognizer locale for the person's languages, in their order: the exact
 * one, else one of the same language (`de-AT` → `de-DE`, `en-DE` → `en-US`),
 * else none. Only locales in `supported` count, so pass the ones that can
 * recognize on the device.
 */
export function resolveDictationLocale(
  preferred: ReadonlyArray<string>,
  supported: ReadonlyArray<string>,
): string | null {
  const normalize = (locale: string) => locale.replaceAll("_", "-").toLowerCase();
  const available = supported.map((locale) => ({ locale, key: normalize(locale) }));
  for (const candidate of preferred) {
    const key = normalize(candidate);
    const exact = available.find((entry) => entry.key === key);
    if (exact) return exact.locale;
    const parts = key.split("-");
    const language = parts[0];
    const sameLanguage = available.filter((entry) => entry.key.split("-")[0] === language);
    if (sameLanguage.length === 0) continue;
    // Same region first (`zh-Hant-TW` → `zh-TW`), then the language's home
    // locale (`de-DE`, `fr-FR`, `en-US`), then whatever is left.
    const region = parts.length > 1 ? parts[parts.length - 1] : null;
    const home = language === "en" ? "en-us" : `${language}-${language}`;
    const pick =
      (region ? sameLanguage.find((entry) => entry.key.endsWith(`-${region}`)) : undefined) ??
      sameLanguage.find((entry) => entry.key === home) ??
      sameLanguage[0];
    if (pick) return pick.locale;
  }
  return null;
}

/**
 * The languages to try, best first: the person's preferred languages from the
 * system (Settings > Language & Region), then the app's own locale, then English.
 */
export function dictationLocaleCandidates(
  preferredLanguages: ReadonlyArray<string> | undefined,
  appLocale: string | null,
): string[] {
  const candidates = [...(preferredLanguages ?? [])];
  if (appLocale) candidates.push(appLocale);
  candidates.push("en-US");
  return [...new Set(candidates)];
}

/** iOS's answer, with the fields Ryco's patch adds (patches/expo-speech-recognition@57.1.1.patch). */
export interface DictationLocaleAnswer {
  readonly locales: ReadonlyArray<string>;
  readonly onDeviceLocales?: ReadonlyArray<string>;
  readonly preferredLanguages?: ReadonlyArray<string>;
}

/**
 * The locale to dictate in, or the error to show. Asks per locale: the app's own
 * locale (en_DE for this English-only app on a German phone) has no recognizer,
 * so a locale-less "supports on-device?" check always says no.
 */
export function chooseDictationLocale(
  answer: DictationLocaleAnswer,
  appLocale: string | null,
):
  | { readonly ok: true; readonly lang: string }
  | { readonly ok: false; readonly code: "service-not-allowed" | "language-not-supported" } {
  const onDevice = answer.onDeviceLocales ?? [];
  if (onDevice.length === 0) return { ok: false, code: "service-not-allowed" };
  const lang = resolveDictationLocale(
    dictationLocaleCandidates(answer.preferredLanguages, appLocale),
    onDevice,
  );
  return lang ? { ok: true, lang } : { ok: false, code: "language-not-supported" };
}

/** Which client is dictating; permission and privacy wording differ between them. */
export type DictationSurface = "phone" | "browser" | "desktop";

/**
 * Why dictation stopped. The first group follows the Web Speech API's error
 * codes (iOS reports the same ones); the second comes from cloud
 * transcription through the environment (`VoiceErrorReason`).
 */
export type DictationErrorCode =
  | "aborted"
  | "no-speech"
  | "speech-timeout"
  | "not-allowed"
  | "audio-capture"
  | "language-not-supported"
  | "service-not-allowed"
  | "network"
  /** Nothing on this device can recognize speech without a service the person chose. */
  | "unsupported"
  | "missing-key"
  | "rejected-key"
  | "rate-limit"
  | "unavailable"
  | "model-unavailable"
  | "invalid-audio"
  | "too-long"
  | "busy"
  | "cancelled"
  /** The environment the draft belongs to is not connected, or cannot be operated. */
  | "disconnected"
  | "unknown";

const PROVIDER_NAMES: Readonly<Record<VoiceCloudProvider, string>> = {
  openai: "OpenAI",
  xai: "xAI",
  openrouter: "OpenRouter",
};

export function voiceCloudProviderName(provider: VoiceCloudProvider): string {
  return PROVIDER_NAMES[provider];
}

/**
 * What a dictation error means for the person, or null when it only ends the
 * session (they cancelled, or nothing was said).
 */
export function describeDictationError(
  code: string,
  context: { readonly surface: DictationSurface; readonly provider?: VoiceCloudProvider | null },
): { readonly message: string; readonly action: DictationErrorAction | null } | null {
  const service = context.provider ? voiceCloudProviderName(context.provider) : "The service";
  switch (code) {
    case "aborted":
    case "cancelled":
    case "no-speech":
    case "speech-timeout":
      return null;
    case "not-allowed":
      switch (context.surface) {
        case "phone":
          return {
            message: "Allow the microphone and speech recognition for Ryco in Settings to dictate.",
            action: "settings",
          };
        case "desktop":
          return {
            message: "Allow Ryco to use the microphone in your system's privacy settings.",
            action: "settings",
          };
        case "browser":
          return {
            message: "Allow microphone access for this site in your browser to dictate.",
            action: null,
          };
      }
      return null;
    case "audio-capture":
      return { message: "The microphone isn't available right now.", action: null };
    case "language-not-supported":
      return {
        message: "Dictation isn't available in your language on this device.",
        action: context.surface === "phone" ? null : "voice-settings",
      };
    case "service-not-allowed":
    case "network":
      if (context.surface === "phone") {
        return {
          message:
            "On-device dictation isn't available on this device. Ryco never sends your voice to a server.",
          action: null,
        };
      }
      return {
        message: "The browser's speech service couldn't be reached.",
        action: "voice-settings",
      };
    case "unsupported":
      return {
        message:
          "On-device dictation isn't available here. Choose a dictation service in Voice settings.",
        action: "voice-settings",
      };
    case "missing-key":
      return {
        message: `${service} has no API key on this environment. Add one to a provider's environment variables.`,
        action: "voice-settings",
      };
    case "rejected-key":
      return { message: `${service} rejected the environment's API key.`, action: null };
    case "rate-limit":
      return { message: `${service} is rate limiting. Try again shortly.`, action: null };
    case "model-unavailable":
      return {
        message: `${service} doesn't offer the chosen transcription model.`,
        action: "voice-settings",
      };
    case "unavailable":
      return { message: `${service} couldn't transcribe the recording.`, action: null };
    case "too-long":
      return { message: "The recording is too long to transcribe.", action: null };
    case "busy":
      return {
        message: "Another recording is still being transcribed. Try again shortly.",
        action: null,
      };
    case "disconnected":
      return {
        message: "Connect to this chat's environment to transcribe the recording.",
        action: null,
      };
    case "invalid-audio":
    default:
      return { message: "Dictation stopped unexpectedly.", action: null };
  }
}
