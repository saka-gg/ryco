// The read-aloud speech engine over the app's own native module
// (`modules/ryco-read-aloud`, AVSpeechSynthesizer), and the iOS audio events
// that pause and resume the one player. Pure over injected ports: the app
// wires the real module and AppState in `readAloud.ts`.

import type {
  ReadAloudEngine,
  ReadAloudPlayer,
  ReadAloudUtterance,
} from "@ryco/client-runtime/read-aloud";
import { READ_ALOUD_MAX_RATE, READ_ALOUD_MIN_RATE } from "@ryco/contracts/voice";

/** How one utterance ended. "cancelled" is also sent for a stop the app asked for. */
export type NativeUtteranceState = "finished" | "cancelled" | "failed";

export interface NativeUtteranceEvent {
  readonly id: string;
  readonly state: NativeUtteranceState;
  readonly message?: string;
}

/**
 * What iOS did to the app's audio: an interruption (a call, Siri, an alarm, an app taking the
 * audio) began or ended, or the output the reply played on went away (headphones unplugged).
 */
export type NativeAudioEvent =
  | { readonly type: "interruptionBegan" }
  | { readonly type: "interruptionEnded"; readonly shouldResume: boolean }
  | { readonly type: "routeLost" };

export interface NativeReadAloudVoice {
  /** `AVSpeechSynthesisVoice.identifier`, what the setting stores. */
  readonly identifier: string;
  readonly name: string;
  /** BCP 47, such as `en-US`. */
  readonly language: string;
  /** The language's name in the person's own language, from iOS. */
  readonly languageName: string;
  readonly quality: "default" | "enhanced" | "premium";
}

export interface NativeSubscription {
  readonly remove: () => void;
}

/** `modules/ryco-read-aloud/ios/RycoReadAloudModule.swift`; absent on Android and older builds. */
export interface RycoReadAloudNativeModule {
  /** Speaks `text` as utterance `id`, replacing whatever is being spoken. */
  readonly speak: (id: string, text: string, rate: number, voiceIdentifier: string | null) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  /** Stops speaking and hands the audio back to other apps. */
  readonly stop: () => void;
  readonly voices: () => Promise<ReadonlyArray<NativeReadAloudVoice>>;
  readonly addListener: {
    (event: "onUtterance", listener: (event: NativeUtteranceEvent) => void): NativeSubscription;
    (event: "onAudioEvent", listener: (event: NativeAudioEvent) => void): NativeSubscription;
  };
}

/** `AVSpeechUtteranceMinimumSpeechRate`, `…DefaultSpeechRate` and `…MaximumSpeechRate`. */
const AV_SPEECH_MIN_RATE = 0;
const AV_SPEECH_DEFAULT_RATE = 0.5;
const AV_SPEECH_MAX_RATE = 1;

/**
 * The person's speed (1 normal, from 0.5 to 2 as on web) as an `AVSpeechUtterance` rate: normal
 * is iOS's default rate, and slower or faster scale it, as expo-speech does, so 2 reaches iOS's
 * maximum.
 */
export function avSpeechRate(rate: number): number {
  const clamped = Number.isFinite(rate)
    ? Math.min(READ_ALOUD_MAX_RATE, Math.max(READ_ALOUD_MIN_RATE, rate))
    : 1;
  return Math.min(
    AV_SPEECH_MAX_RATE,
    Math.max(AV_SPEECH_MIN_RATE, clamped * AV_SPEECH_DEFAULT_RATE),
  );
}

/**
 * The player's engine over the native module. Each utterance gets its own id and only its own
 * events reach it; cancelling one stops the synthesizer without its `onEnd` or `onError`.
 */
export function createNativeReadAloudEngine(
  native: Pick<RycoReadAloudNativeModule, "speak" | "pause" | "resume" | "stop" | "addListener">,
): ReadAloudEngine {
  let nextId = 0;
  // The player has one utterance in flight at a time.
  let pending: {
    readonly id: string;
    readonly events: { readonly onEnd: () => void; readonly onError: () => void };
  } | null = null;
  native.addListener("onUtterance", (event) => {
    if (pending === null || pending.id !== event.id) return;
    const { events } = pending;
    if (event.state === "finished") {
      pending = null;
      events.onEnd();
    } else if (event.state === "failed") {
      pending = null;
      events.onError();
    }
    // A "cancelled" utterance was stopped by a cancel, which already let it go.
  });
  return {
    speak: (text, options, events): ReadAloudUtterance => {
      nextId += 1;
      const entry = { id: `read-aloud-${nextId}`, events };
      pending = entry;
      try {
        native.speak(entry.id, text, avSpeechRate(options.rate), options.voice || null);
      } catch {
        pending = null;
        queueMicrotask(events.onError);
      }
      return {
        cancel: () => {
          if (pending !== entry) return;
          pending = null;
          native.stop();
        },
      };
    },
    pause: () => native.pause(),
    resume: () => native.resume(),
  };
}

export type AppStateStatusLike = "active" | "background" | "inactive" | "unknown" | "extension";

/**
 * Pauses the player when iOS takes the audio and resumes it after, the way other iOS audio
 * apps do:
 *
 * - an interruption (a call, Siri, an app that takes the audio) pauses a reply being read;
 *   when iOS says it may, the reply resumes, but only if the interruption paused it, not
 *   the person, and only while the app is not in the background;
 * - unplugged headphones pause it, for the person to resume;
 * - the app going to the background pauses it: the app has no background audio, so iOS
 *   would silence it there anyway, and the player must not think it is still speaking.
 *
 * Returns the unsubscribe.
 */
export function bindReadAloudSystemEvents(input: {
  readonly player: Pick<ReadAloudPlayer, "getSnapshot" | "subscribe" | "pause" | "resume">;
  readonly native: Pick<RycoReadAloudNativeModule, "addListener">;
  readonly appState: {
    readonly current: () => AppStateStatusLike;
    readonly subscribe: (listener: (state: AppStateStatusLike) => void) => () => void;
  };
}): () => void {
  const { player } = input;
  // The interruption paused this reply; only then may its end resume it.
  let pausedByInterruption = false;
  const speaking = () => player.getSnapshot().status === "speaking";
  const pauseForSystem = (byInterruption: boolean) => {
    if (!speaking()) return;
    player.pause();
    pausedByInterruption = byInterruption && player.getSnapshot().status === "paused";
  };

  const unsubscribePlayer = player.subscribe(() => {
    // The person resumed, stopped or switched replies: an interruption's end no longer resumes.
    if (player.getSnapshot().status !== "paused") pausedByInterruption = false;
  });
  const audio = input.native.addListener("onAudioEvent", (event) => {
    switch (event.type) {
      case "interruptionBegan":
        pauseForSystem(true);
        return;
      case "interruptionEnded": {
        const resume =
          pausedByInterruption &&
          event.shouldResume &&
          player.getSnapshot().status === "paused" &&
          input.appState.current() !== "background";
        pausedByInterruption = false;
        if (resume) player.resume();
        return;
      }
      case "routeLost":
        pauseForSystem(false);
        return;
    }
  });
  const unsubscribeAppState = input.appState.subscribe((state) => {
    if (state === "background") pauseForSystem(false);
  });
  return () => {
    unsubscribePlayer();
    audio.remove();
    unsubscribeAppState();
  };
}

/**
 * The voices to offer, in picker order: the app language's voices first, then by language
 * name; in each language the best quality first, then by name.
 */
export function orderReadAloudVoices(
  voices: ReadonlyArray<NativeReadAloudVoice>,
  locale: string | undefined,
): ReadonlyArray<NativeReadAloudVoice> {
  const appLanguage = locale?.split(/[-_]/)[0]?.toLowerCase() ?? "";
  const qualityRank = { premium: 0, enhanced: 1, default: 2 } as const;
  const primary = (voice: NativeReadAloudVoice) =>
    voice.language.split(/[-_]/)[0]?.toLowerCase() === appLanguage ? 0 : 1;
  return voices.toSorted(
    (a, b) =>
      primary(a) - primary(b) ||
      a.languageName.localeCompare(b.languageName) ||
      a.language.localeCompare(b.language) ||
      qualityRank[a.quality] - qualityRank[b.quality] ||
      a.name.localeCompare(b.name),
  );
}
