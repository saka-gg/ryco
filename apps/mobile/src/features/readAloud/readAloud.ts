// The app's one read-aloud controller: the shared player
// (`@ryco/client-runtime/read-aloud`) speaking through the app's own iOS module
// (AVSpeechSynthesizer), with this device's settings. Read aloud is offered
// only where that module is in the binary: iOS builds made after it was added.
// Android, Expo Go and older dev clients do not show it.

import {
  createReadAloudController,
  READ_ALOUD_IDLE,
  readAloudKey,
  type ReadAloudController,
  type ReadAloudStatus,
} from "@ryco/client-runtime/read-aloud";
import { scopeThreadRef, scopedThreadKey } from "@ryco/client-runtime/scoped";
import type { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { requireOptionalNativeModule } from "expo";
import { useEffect, useState, useSyncExternalStore } from "react";
import { AppState, Platform } from "react-native";

import { getPreferencesSnapshot, readAloudSettingsOf } from "../../state/preferencesStore";
import {
  bindReadAloudSystemEvents,
  createNativeReadAloudEngine,
  orderReadAloudVoices,
  type AppStateStatusLike,
  type NativeReadAloudVoice,
  type RycoReadAloudNativeModule,
} from "@ryco/mobile-core/features/voice/model/nativeReadAloud";

let resolvedNative: RycoReadAloudNativeModule | null | undefined;

function readAloudNative(): RycoReadAloudNativeModule | null {
  if (resolvedNative !== undefined) return resolvedNative;
  try {
    resolvedNative =
      Platform.OS === "ios"
        ? requireOptionalNativeModule<RycoReadAloudNativeModule>("RycoReadAloud")
        : null;
  } catch {
    resolvedNative = null;
  }
  return resolvedNative;
}

/** This build can read replies aloud: iOS, with the read-aloud module in the binary. */
export function readAloudSupported(): boolean {
  return readAloudNative() !== null;
}

function appLocale(): string | undefined {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale;
  } catch {
    return undefined;
  }
}

let controller: ReadAloudController | null = null;

/** The controller, made with its system bindings on first use; null where unsupported. */
function readAloudController(): ReadAloudController | null {
  if (controller) return controller;
  const native = readAloudNative();
  if (!native) return null;
  const made = createReadAloudController({
    engine: () => createNativeReadAloudEngine(native),
    settings: () => readAloudSettingsOf(getPreferencesSnapshot()),
    locale: appLocale,
  });
  // For the app's lifetime: the controller is never replaced.
  bindReadAloudSystemEvents({
    player: made.player(),
    native,
    appState: {
      current: () => AppState.currentState as AppStateStatusLike,
      subscribe: (listener) => {
        const subscription = AppState.addEventListener("change", (state) =>
          listener(state as AppStateStatusLike),
        );
        return () => subscription.remove();
      },
    },
  });
  controller = made;
  return made;
}

/** The thread part of a reply's key, as web keys it. */
export function readAloudThreadKey(environmentId: EnvironmentId, threadId: ThreadId): string {
  return scopedThreadKey(scopeThreadRef(environmentId, threadId));
}

export function readAloudMessageKey(
  environmentId: EnvironmentId,
  threadId: ThreadId,
  messageId: string,
): string {
  return readAloudKey(readAloudThreadKey(environmentId, threadId), messageId);
}

// Dictation records with its own audio session; reading aloud would take it over.
let dictating = false;
const dictationListeners = new Set<() => void>();

/**
 * Dictation started or ended. Starting it stops a reply being read, and no reply starts while
 * it records: both want the audio session, and the person is talking.
 */
export function setReadAloudDictationActive(active: boolean): void {
  if (dictating === active) return;
  dictating = active;
  if (active) controller?.stop();
  for (const listener of dictationListeners) listener();
}

function subscribeDictation(listener: () => void): () => void {
  dictationListeners.add(listener);
  return () => dictationListeners.delete(listener);
}

const isDictating = () => dictating;

/** Whether dictation records now, so read aloud cannot start. */
export function useReadAloudBlockedByDictation(): boolean {
  return useSyncExternalStore(subscribeDictation, isDictating, isDictating);
}

/** Reads a reply aloud, or stops it when it is the one being read. */
export function toggleReadAloud(key: string, markdown: string): void {
  if (dictating) return;
  readAloudController()?.toggle(key, markdown);
}

export function pauseReadAloud(): void {
  controller?.player().pause();
}

export function resumeReadAloud(): void {
  controller?.player().resume();
}

export function stopReadAloud(): void {
  controller?.stop();
}

/** Stops reading when the reply being read belongs to `threadKey` (leaving the thread). */
export function stopReadAloudInThread(threadKey: string): void {
  controller?.stopInThread(threadKey);
}

const subscribeNothing = () => () => undefined;

/**
 * How the reply `key` is being read: "idle" unless it is the reply being read. A primitive, so a
 * message re-renders only when its own state changes, not for every segment of another reply.
 */
export function useReadAloudStatus(key: string): ReadAloudStatus {
  const current = readAloudController();
  const read = () => {
    const snapshot = current?.player().getSnapshot() ?? READ_ALOUD_IDLE;
    return snapshot.key === key ? snapshot.status : "idle";
  };
  return useSyncExternalStore(current?.player().subscribe ?? subscribeNothing, read, read);
}

/** The iOS voices in picker order; empty until loaded, and where read aloud is unsupported. */
export function useReadAloudVoices(): ReadonlyArray<NativeReadAloudVoice> {
  const [voices, setVoices] = useState<ReadonlyArray<NativeReadAloudVoice>>([]);
  useEffect(() => {
    const native = readAloudNative();
    if (!native) return;
    let live = true;
    native
      .voices()
      .then((loaded) => {
        if (live) setVoices(orderReadAloudVoices(loaded, appLocale()));
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, []);
  return voices;
}
