import {
  DictationFailure,
  dictationLocaleCandidates,
  pcmDurationSeconds,
  resolveDictationLocale,
  transcribeThroughEnvironment,
  type DictationEngine,
  type DictationEngineEvents,
  type DictationErrorCode,
  type DictationSurface,
} from "@ryco/client-runtime/dictation";
import type { EnvironmentId } from "@ryco/contracts";
import type { DesktopSpeechState } from "@ryco/contracts";
import type { VoiceCloudModelId, VoiceCloudProvider } from "@ryco/contracts/voice";

import { openMicrophoneRecording, type MicrophoneRecording } from "./microphoneRecording";

/** Shorter recordings hold no words worth a transcription request. */
const MIN_RECORDING_SECONDS = 0.3;

function failureCode(error: unknown): DictationErrorCode {
  return error instanceof DictationFailure ? error.code : "unknown";
}

function preferredLanguages(language: string): string[] {
  return dictationLocaleCandidates(
    language ? [language] : [...(globalThis.navigator?.languages ?? [])],
    globalThis.navigator?.language ?? null,
  );
}

/**
 * Records the microphone until finished, then hands the whole recording to
 * `transcribe`. Used for Apple Speech on the Mac and for cloud services.
 */
function createRecordingEngine(input: {
  readonly surface: DictationSurface;
  readonly provider: VoiceCloudProvider | null;
  /** Checked before the microphone opens; a code ends the run with that error. */
  readonly prepare?: (signal: AbortSignal) => Promise<DictationErrorCode | null>;
  readonly transcribe: (pcm: Uint8Array, signal: AbortSignal) => Promise<string>;
}): DictationEngine {
  return {
    surface: input.surface,
    provider: input.provider,
    start: (events: DictationEngineEvents) => {
      const controller = new AbortController();
      const { signal } = controller;
      let recording: MicrophoneRecording | null = null;
      let finishing = false;
      let ended = false;
      const end = () => {
        if (ended || signal.aborted) return;
        ended = true;
        events.onEnd();
      };
      const fail = (error: unknown) => {
        if (signal.aborted) return;
        events.onError(failureCode(error));
        end();
      };
      const finish = async () => {
        if (finishing || signal.aborted) return;
        finishing = true;
        const current = recording;
        if (!current) {
          // Finished before the microphone opened: nothing was said.
          end();
          controller.abort();
          return;
        }
        try {
          const pcm = await current.stop();
          if (signal.aborted) return;
          if (pcmDurationSeconds(pcm.byteLength) < MIN_RECORDING_SECONDS) return end();
          const text = await input.transcribe(pcm, signal);
          if (signal.aborted) return;
          if (text.length > 0) events.onResult({ text, isFinal: true });
          end();
        } catch (error) {
          fail(error);
        }
      };
      void (async () => {
        try {
          const refused = (await input.prepare?.(signal)) ?? null;
          if (signal.aborted) return;
          if (refused) return fail(new DictationFailure(refused));
          const opened = await openMicrophoneRecording({
            signal,
            onLevel: (level) => !signal.aborted && events.onLevel(level),
            onLimit: () => void finish(),
            onInterrupted: () => void finish(),
          });
          if (signal.aborted || finishing) {
            opened.cancel();
            return;
          }
          recording = opened;
          events.onListening();
        } catch (error) {
          fail(error);
        }
      })();
      return {
        finish: () => void finish(),
        cancel: () => {
          controller.abort();
          recording?.cancel();
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Apple Speech on the Mac desktop app
// ---------------------------------------------------------------------------

let desktopSpeechState: Promise<DesktopSpeechState> | null = null;

function readDesktopSpeechState(): Promise<DesktopSpeechState> {
  const speech = window.desktopBridge?.speech;
  if (!speech) return Promise.resolve({ available: false, reason: "unsupported-platform" });
  desktopSpeechState ??= speech.getState().catch(() => {
    desktopSpeechState = null;
    return { available: false, reason: "failed" } as const;
  });
  return desktopSpeechState;
}

/** The desktop app's Apple Speech, for settings; null outside the desktop app. */
export function loadDesktopSpeechState(): Promise<DesktopSpeechState> | null {
  return window.desktopBridge?.speech ? readDesktopSpeechState() : null;
}

function createAppleSpeechEngine(language: string): DictationEngine {
  let locale: string | null = null;
  return createRecordingEngine({
    surface: "desktop",
    provider: null,
    prepare: async () => {
      const state = await readDesktopSpeechState();
      if (!state.available) return "unsupported";
      locale = resolveDictationLocale(preferredLanguages(language), state.locales);
      return locale ? null : "language-not-supported";
    },
    transcribe: async (pcm, signal) => {
      const speech = window.desktopBridge?.speech;
      if (!speech || !locale) throw new DictationFailure("unsupported");
      const requestId = crypto.randomUUID();
      const onAbort = () => void speech.cancel(requestId).catch(() => undefined);
      signal.addEventListener("abort", onAbort, { once: true });
      try {
        const result = await speech.transcribe({ requestId, pcm, locale });
        if (result.ok) return result.text.trim();
        switch (result.code) {
          case "cancelled":
            throw new DictationFailure("cancelled");
          case "unsupported-locale":
            throw new DictationFailure("language-not-supported");
          case "too-long":
            throw new DictationFailure("too-long");
          case "unavailable":
            throw new DictationFailure("unsupported");
          default:
            throw new DictationFailure("unknown");
        }
      } finally {
        signal.removeEventListener("abort", onAbort);
      }
    },
  });
}

// ---------------------------------------------------------------------------
// Cloud transcription through the chat's environment
// ---------------------------------------------------------------------------

function createCloudEngine(input: {
  readonly provider: VoiceCloudProvider;
  readonly model: VoiceCloudModelId;
  readonly language: string;
  readonly environmentId: EnvironmentId | null;
  readonly surface: DictationSurface;
}): DictationEngine {
  return createRecordingEngine({
    surface: input.surface,
    provider: input.provider,
    transcribe: async (pcm, signal) => {
      // Dynamic import: the connection service sits upstream of the composer.
      const { readEnvironmentConnection } = await import("../environments/runtime/service");
      const connection = input.environmentId
        ? readEnvironmentConnection(input.environmentId)
        : null;
      if (!connection) throw new DictationFailure("disconnected");
      return transcribeThroughEnvironment(connection.client.voice, {
        pcm,
        provider: input.provider,
        model: input.model,
        language: input.language || null,
        signal,
      });
    },
  });
}

// ---------------------------------------------------------------------------
// The Web Speech API
// ---------------------------------------------------------------------------

interface SpeechRecognitionAlternativeLike {
  readonly transcript: string;
}
interface SpeechRecognitionResultLike {
  readonly isFinal: boolean;
  readonly [index: number]: SpeechRecognitionAlternativeLike | undefined;
}
interface SpeechRecognitionEventLike {
  readonly resultIndex: number;
  readonly results: {
    readonly length: number;
    readonly [index: number]: SpeechRecognitionResultLike;
  };
}
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  processLocally?: boolean;
  onstart: (() => void) | null;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: { readonly error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type SpeechAvailability = "available" | "downloadable" | "downloading" | "unavailable";
interface SpeechRecognitionConstructor {
  new (): SpeechRecognitionLike;
  /** Chrome 139+: whether a language can be recognized on the device. */
  available?: (options: {
    readonly langs: ReadonlyArray<string>;
    readonly processLocally: boolean;
  }) => Promise<SpeechAvailability>;
  install?: (options: {
    readonly langs: ReadonlyArray<string>;
    readonly processLocally: boolean;
  }) => Promise<boolean>;
}

function speechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  const scope = globalThis as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null;
}

/** The browser can recognize speech on the device (it offers the on-device API). */
export function browserHasOnDeviceRecognition(): boolean {
  return typeof speechRecognitionConstructor()?.available === "function" && !isDesktopApp();
}

/** The browser has a speech recognition service of its own (Chrome, Edge, Safari). */
export function browserHasRecognitionService(): boolean {
  return speechRecognitionConstructor() !== null && !isDesktopApp();
}

function isDesktopApp(): boolean {
  // Electron exposes the API without a working service behind it.
  return window.desktopBridge !== undefined;
}

const WEB_SPEECH_CODES: ReadonlySet<string> = new Set<DictationErrorCode>([
  "aborted",
  "no-speech",
  "not-allowed",
  "audio-capture",
  "network",
  "language-not-supported",
  "service-not-allowed",
]);

function createWebSpeechEngine(input: {
  readonly language: string;
  readonly onDevice: boolean;
}): DictationEngine {
  return {
    surface: "browser",
    provider: null,
    start: (events) => {
      const Recognition = speechRecognitionConstructor();
      let cancelled = false;
      let recognition: SpeechRecognitionLike | null = null;
      let stopRequested = false;
      let ended = false;
      const end = () => {
        if (ended || cancelled) return;
        ended = true;
        events.onEnd();
      };
      const fail = (code: DictationErrorCode) => {
        if (cancelled) return;
        events.onError(code);
        end();
      };
      void (async () => {
        if (!Recognition) return fail("unsupported");
        let lang = preferredLanguages(input.language)[0] ?? "en-US";
        if (input.onDevice) {
          if (!Recognition.available) return fail("unsupported");
          let chosen: string | null = null;
          try {
            for (const candidate of preferredLanguages(input.language)) {
              const availability = await Recognition.available({
                langs: [candidate],
                processLocally: true,
              });
              if (cancelled) return;
              if (availability === "unavailable") continue;
              if (availability !== "available") {
                // First use of the language: the browser downloads its model.
                const installed = await Recognition.install?.({
                  langs: [candidate],
                  processLocally: true,
                });
                if (cancelled) return;
                if (!installed) continue;
              }
              chosen = candidate;
              break;
            }
          } catch {
            return fail("unsupported");
          }
          if (!chosen) return fail("language-not-supported");
          lang = chosen;
        }
        if (cancelled) return;
        if (stopRequested) return end();
        const current = new Recognition();
        recognition = current;
        current.lang = lang;
        current.continuous = true;
        current.interimResults = true;
        if (input.onDevice) current.processLocally = true;
        let finals = 0;
        current.onstart = () => !cancelled && events.onListening();
        current.onresult = (event) => {
          if (cancelled) return;
          let partial = "";
          for (let index = finals; index < event.results.length; index++) {
            const result = event.results[index]!;
            const text = result[0]?.transcript ?? "";
            const spaced = index > 0 && text.length > 0 && !/^\s/.test(text) ? ` ${text}` : text;
            if (result.isFinal && index === finals) {
              finals += 1;
              events.onResult({ text: spaced, isFinal: true });
            } else {
              partial += spaced;
            }
          }
          events.onResult({ text: partial, isFinal: false });
        };
        current.onerror = (event) => {
          const code = WEB_SPEECH_CODES.has(event.error)
            ? (event.error as DictationErrorCode)
            : "unknown";
          if (!cancelled) events.onError(code);
        };
        current.onend = () => end();
        try {
          current.start();
        } catch {
          fail("unknown");
        }
      })();
      return {
        finish: () => {
          stopRequested = true;
          recognition?.stop();
        },
        cancel: () => {
          cancelled = true;
          recognition?.abort();
        },
      };
    },
  };
}

// ---------------------------------------------------------------------------
// Which engine this device dictates with
// ---------------------------------------------------------------------------

export interface WebDictationPreferences {
  readonly source: import("@ryco/contracts/voice").DictationSource;
  readonly language: string;
  readonly openRouterModel: VoiceCloudModelId;
  readonly environmentId: EnvironmentId | null;
}

export function webDictationSurface(): DictationSurface {
  return isDesktopApp() ? "desktop" : "browser";
}

/**
 * The engine for this device's choice. `device` never sends speech anywhere:
 * Apple Speech in the Mac app, the browser's on-device recognizer elsewhere,
 * or none, which explains how to choose a service.
 */
export function resolveWebDictationEngine(
  preferences: WebDictationPreferences,
):
  | { readonly ok: true; readonly engine: DictationEngine }
  | { readonly ok: false; readonly code: DictationErrorCode; readonly surface: DictationSurface } {
  const surface = webDictationSurface();
  switch (preferences.source) {
    case "off":
      return { ok: false, code: "unsupported", surface };
    case "device":
      if (window.desktopBridge?.speech) {
        return { ok: true, engine: createAppleSpeechEngine(preferences.language) };
      }
      if (browserHasOnDeviceRecognition()) {
        return {
          ok: true,
          engine: createWebSpeechEngine({ language: preferences.language, onDevice: true }),
        };
      }
      return { ok: false, code: "unsupported", surface };
    case "browser-service":
      return browserHasRecognitionService()
        ? {
            ok: true,
            engine: createWebSpeechEngine({ language: preferences.language, onDevice: false }),
          }
        : { ok: false, code: "unsupported", surface };
    case "openai":
    case "xai":
    case "openrouter":
      return {
        ok: true,
        engine: createCloudEngine({
          provider: preferences.source,
          model: preferences.openRouterModel,
          language: preferences.language,
          environmentId: preferences.environmentId,
          surface,
        }),
      };
  }
}
