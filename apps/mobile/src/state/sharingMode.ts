import {
  createSharingPrivacy,
  isSharingModeActive,
  visibleThreadsWhileSharing,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import { useMemo } from "react";
import { create } from "zustand";

import {
  arePreferencesUnreadable,
  getPreferencesSnapshot,
  usePreferences,
  type Preferences,
} from "./preferencesStore";

/**
 * Sharing mode on the phone (docs/sharing-mode.md): on while iOS reports the screen as recorded,
 * mirrored or shared (`UIScreen.isCaptured`, through the app-runtime module), or while the person
 * turned it on in Settings. Android and builds without the module rely on the switch alone. The
 * rule itself is the client runtime's (`createSharingPrivacy`).
 */
interface SharingModeState {
  /** iOS reports a capture now. */
  readonly captured: boolean;
  /** Private threads the person chose to show anyway while this sharing session lasts. */
  readonly revealedThreadKeys: ReadonlySet<string>;
}

const NO_REVEALED: ReadonlySet<string> = new Set();

export const useSharingModeStore = create<SharingModeState>(() => ({
  captured: false,
  revealedThreadKeys: NO_REVEALED,
}));

/** What the OS capture flag says now (`sharingModeBridge`). */
export function setScreenCaptured(captured: boolean): void {
  const state = useSharingModeStore.getState();
  if (state.captured === captured) return;
  const stillSharing = isSharingModeActive({
    manual: getPreferencesSnapshot().sharingMode === true,
    captured,
  });
  useSharingModeStore.setState({
    captured,
    revealedThreadKeys: stillSharing ? state.revealedThreadKeys : NO_REVEALED,
  });
}

export function revealThreadWhileSharing(threadKey: string): void {
  const state = useSharingModeStore.getState();
  if (state.revealedThreadKeys.has(threadKey)) return;
  useSharingModeStore.setState({
    revealedThreadKeys: new Set([...state.revealedThreadKeys, threadKey]),
  });
}

/** Forgets reveals once sharing mode is off; call after turning the switch off. */
export function endSharingSessionIfOff(): void {
  const active = isSharingModeActive({
    manual: getPreferencesSnapshot().sharingMode === true,
    captured: useSharingModeStore.getState().captured,
  });
  if (!active) useSharingModeStore.setState({ revealedThreadKeys: NO_REVEALED });
}

/** Holds every tag: which ones are private cannot be read, so each may be. */
class EveryTag extends Set<string> {
  override has(): boolean {
    return true;
  }
}
const EVERY_TAG_PRIVATE: SharingPrivacy = {
  active: true,
  // Not empty, which would say that nothing is private.
  privateTagKeys: new EveryTag(["*"]),
};

function privacyOf(preferences: Preferences, captured: boolean): SharingPrivacy {
  // Also with tags chosen since: they join the stored ones, which nobody can read yet.
  if (arePreferencesUnreadable()) {
    return captured || preferences.sharingMode === true
      ? EVERY_TAG_PRIVATE
      : createSharingPrivacy({ active: false, privateTags: [] });
  }
  return createSharingPrivacy({
    active: isSharingModeActive({ manual: preferences.sharingMode === true, captured }),
    privateTags: preferences.privateThreadTags ?? [],
  });
}

export function useSharingPrivacy(): SharingPrivacy {
  const preferences = usePreferences();
  const captured = useSharingModeStore((state) => state.captured);
  return useMemo(() => privacyOf(preferences, captured), [captured, preferences]);
}

/** The same, outside React (alerts). */
export function readSharingPrivacy(): SharingPrivacy {
  return privacyOf(getPreferencesSnapshot(), useSharingModeStore.getState().captured);
}

/** `threads` without the ones sharing mode hides now; the same array when none is hidden. */
export function useThreadsVisibleWhileSharing<
  T extends { readonly title: string; readonly tags?: ReadonlyArray<string> | undefined },
>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  const privacy = useSharingPrivacy();
  return useMemo(() => visibleThreadsWhileSharing(threads, privacy), [privacy, threads]);
}
