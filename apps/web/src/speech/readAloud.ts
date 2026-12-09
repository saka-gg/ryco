import {
  createReadAloudPlayer,
  speakableSegments,
  READ_ALOUD_IDLE,
  type ReadAloudEngine,
  type ReadAloudPlayer,
  type ReadAloudSnapshot,
} from "@ryco/client-runtime/read-aloud";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getClientSettings } from "../hooks/useSettings";

function synthesis(): SpeechSynthesis | null {
  return typeof window !== "undefined" && "speechSynthesis" in window
    ? window.speechSynthesis
    : null;
}

/** This browser or desktop app can speak with the system's voices. */
export function readAloudSupported(): boolean {
  return synthesis() !== null && typeof SpeechSynthesisUtterance !== "undefined";
}

// Chrome collects an utterance nobody references before its `end` fires; keep the live ones.
const liveUtterances = new Set<SpeechSynthesisUtterance>();

/**
 * Speaks with the browser's `speechSynthesis`, which uses the operating
 * system's voices: nothing leaves the device unless the person picked one of
 * the browser's own online voices.
 */
const speechSynthesisEngine: ReadAloudEngine = {
  speak: (text, options, events) => {
    const speech = synthesis();
    if (!speech) {
      queueMicrotask(events.onError);
      return { cancel: () => undefined };
    }
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = options.rate;
    const voice = options.voice
      ? speech.getVoices().find((candidate) => candidate.voiceURI === options.voice)
      : undefined;
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    let settled = false;
    const settle = (callback: () => void) => {
      if (settled) return;
      settled = true;
      liveUtterances.delete(utterance);
      callback();
    };
    utterance.addEventListener("end", () => settle(events.onEnd));
    utterance.addEventListener("error", (event) => {
      // Cancelling (ours or another tab's) is not a failure of the reply.
      settle(
        event.error === "interrupted" || event.error === "canceled" ? events.onEnd : events.onError,
      );
    });
    liveUtterances.add(utterance);
    speech.speak(utterance);
    // Some engines stay paused across `cancel`; a new utterance must play.
    if (speech.paused) speech.resume();
    return {
      cancel: () => {
        settled = true;
        liveUtterances.delete(utterance);
        speech.cancel();
      },
    };
  },
  pause: () => synthesis()?.pause(),
  resume: () => synthesis()?.resume(),
};

let player: ReadAloudPlayer | null = null;

/** The app's one read-aloud player: starting another reply stops the current one. */
export function readAloudPlayer(): ReadAloudPlayer {
  player ??= createReadAloudPlayer({
    engine: speechSynthesisEngine,
    settings: () => {
      const settings = getClientSettings();
      return { rate: settings.readAloudRate, voice: settings.readAloudVoice };
    },
  });
  return player;
}

const subscribeIdle = () => () => undefined;
const idleSnapshot = () => READ_ALOUD_IDLE;

export function useReadAloudSnapshot(): ReadAloudSnapshot {
  const current = readAloudSupported() ? readAloudPlayer() : null;
  return useSyncExternalStore(
    current?.subscribe ?? subscribeIdle,
    current?.getSnapshot ?? idleSnapshot,
    // Server-rendered markup (exports, tests) never shows a reply being read.
    idleSnapshot,
  );
}

/** Reads a reply aloud, or stops it when it is the one being read. */
export function toggleReadAloud(key: string, markdown: string): void {
  readAloudPlayer().toggle(key, () => {
    const settings = getClientSettings();
    return speakableSegments(markdown, {
      skipCode: settings.readAloudSkipCode,
      ...(globalThis.navigator?.language ? { locale: navigator.language } : {}),
    });
  });
}

export function stopReadAloud(): void {
  player?.stop();
}

/** The player key for a reply: its thread, then its message. */
export function readAloudKey(threadKey: string, messageId: string): string {
  return `${threadKey}\n${messageId}`;
}

/** Stops reading when the reply being read belongs to `threadKey` (leaving the thread). */
export function stopReadAloudInThread(threadKey: string): void {
  const key = player?.getSnapshot().key;
  if (key?.startsWith(`${threadKey}\n`)) player?.stop();
}

/** The system voices, refreshed when the browser finishes loading them. */
export function useSystemVoices(): ReadonlyArray<SpeechSynthesisVoice> {
  const [voices, setVoices] = useState<ReadonlyArray<SpeechSynthesisVoice>>(
    () => synthesis()?.getVoices() ?? [],
  );
  useEffect(() => {
    const speech = synthesis();
    if (!speech) return;
    const refresh = () => setVoices(speech.getVoices());
    refresh();
    speech.addEventListener("voiceschanged", refresh);
    return () => speech.removeEventListener("voiceschanged", refresh);
  }, []);
  return voices;
}
