import {
  chooseDictationLocale,
  normalizeDictationVolume,
  type DictationEngine,
  type DictationErrorCode,
} from "@ryco/client-runtime/dictation";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";
import { Platform } from "react-native";

import { setReadAloudDictationActive } from "../readAloud/readAloud";

/** A recognizer still tearing down refuses deactivation; this waits that long first. */
const AUDIO_SESSION_RELEASE_DELAY_MS = 400;

/**
 * Hands the audio session back once dictation is over. The recognizer turns
 * on a record session and never turns it off, so music paused for dictation
 * would otherwise stay paused.
 */
function releaseAudioSession(): void {
  if (Platform.OS !== "ios") return;
  try {
    ExpoSpeechRecognitionModule.setAudioSessionActiveIOS(false, {
      notifyOthersOnDeactivation: true,
    });
  } catch {
    // Still busy or already inactive: nothing to hand back.
  }
}

function appLocale(): string | null {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return null;
  }
}

const KNOWN_CODES: ReadonlySet<string> = new Set<DictationErrorCode>([
  "aborted",
  "no-speech",
  "speech-timeout",
  "not-allowed",
  "audio-capture",
  "language-not-supported",
  "service-not-allowed",
  "network",
]);

/**
 * iOS speech recognition that runs on the phone only: the request requires
 * on-device recognition, and a device or language without an on-device model
 * fails instead of using Apple's servers (patched into
 * expo-speech-recognition). Partial results stream into the draft.
 *
 * The recognizer's events are app-wide; a run listens only from its own
 * start until it ends or is cancelled.
 */
export const expoDictationEngine: DictationEngine = {
  surface: "phone",
  provider: null,
  start: (events) => {
    let cancelled = false;
    let listening = false;
    // Stops a reply being read aloud, and keeps one from starting, until this run is over.
    setReadAloudDictationActive(true);
    const subscriptions: Array<{ remove: () => void }> = [];
    const unsubscribe = () => {
      for (const subscription of subscriptions.splice(0)) subscription.remove();
    };
    const end = () => {
      unsubscribe();
      setReadAloudDictationActive(false);
      events.onEnd();
    };
    const fail = (code: string) => {
      events.onError(KNOWN_CODES.has(code) ? (code as DictationErrorCode) : "unknown");
    };

    void (async () => {
      try {
        if (!ExpoSpeechRecognitionModule.isRecognitionAvailable()) {
          fail("service-not-allowed");
          return end();
        }
        const permission = await ExpoSpeechRecognitionModule.requestPermissionsAsync();
        if (cancelled) return;
        if (!permission.granted) {
          fail("not-allowed");
          return end();
        }
        const choice = chooseDictationLocale(
          await ExpoSpeechRecognitionModule.getSupportedLocales({}),
          appLocale(),
        );
        if (cancelled) return;
        if (!choice.ok) {
          fail(choice.code);
          return end();
        }
        subscriptions.push(
          ExpoSpeechRecognitionModule.addListener("start", () => events.onListening()),
          ExpoSpeechRecognitionModule.addListener("result", (event) =>
            events.onResult({ text: event.results[0]?.transcript ?? "", isFinal: event.isFinal }),
          ),
          ExpoSpeechRecognitionModule.addListener("volumechange", (event) =>
            events.onLevel(normalizeDictationVolume(event.value)),
          ),
          ExpoSpeechRecognitionModule.addListener("error", (event) => fail(event.error)),
          ExpoSpeechRecognitionModule.addListener("end", () => {
            releaseAudioSession();
            end();
          }),
        );
        listening = true;
        ExpoSpeechRecognitionModule.start({
          lang: choice.lang,
          interimResults: true,
          continuous: true,
          requiresOnDeviceRecognition: true,
          addsPunctuation: true,
          iosTaskHint: "dictation",
          volumeChangeEventOptions: { enabled: true, intervalMillis: 80 },
        });
      } catch {
        if (cancelled) return;
        listening = false;
        fail("unknown");
        end();
      }
    })();

    return {
      finish: () => {
        if (listening) ExpoSpeechRecognitionModule.stop();
        else {
          cancelled = true;
          end();
        }
      },
      cancel: () => {
        cancelled = true;
        unsubscribe();
        setReadAloudDictationActive(false);
        if (!listening) return;
        listening = false;
        ExpoSpeechRecognitionModule.abort();
        // The aborted session's end is no longer this run's: release it once it settles.
        setTimeout(releaseAudioSession, AUDIO_SESSION_RELEASE_DELAY_MS);
      },
    };
  },
};
