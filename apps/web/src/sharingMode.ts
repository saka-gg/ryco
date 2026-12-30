import {
  createSharingPrivacy,
  isSharingModeActive,
  threadTitleWhileSharing,
  visibleThreadsWhileSharing,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import { useMemo } from "react";
import { create } from "zustand";

import { getClientSettingsSnapshot } from "./hooks/clientSettingsStore";
import { appLocalStorage } from "./hooks/useLocalStorage";
import { useSettings } from "./hooks/useSettings";

/**
 * Sharing mode on web and desktop (docs/sharing-mode.md). A browser tab cannot tell that the
 * screen is shared or recorded, and Electron exposes no dependable signal either, so here it is
 * the manual toggle only: the command palette, `sharingMode.toggle` (`sharingModeNotice.ts`, loaded on first use)
 * and Settings. The toggle is
 * kept in this browser's storage (memory in hosted builds) so a reload mid-presentation keeps it.
 */
const STORAGE_KEY = "ryco:sharing-mode";

function readStoredManual(): boolean {
  try {
    return appLocalStorage.getItem(STORAGE_KEY) === "on";
  } catch {
    return false;
  }
}

interface SharingModeState {
  /** The manual toggle. */
  readonly manual: boolean;
  /** A capture the platform reported; never set where there is no dependable signal. */
  readonly captured: boolean;
  /** Private threads the person chose to show anyway while this sharing session lasts. */
  readonly revealedThreadKeys: ReadonlySet<string>;
}

const NO_REVEALED: ReadonlySet<string> = new Set();

export const useSharingModeStore = create<SharingModeState>(() => ({
  manual: readStoredManual(),
  captured: false,
  revealedThreadKeys: NO_REVEALED,
}));

if (typeof window !== "undefined") {
  // An old "off" notification can arrive after another window has
  // re-enabled privacy. A stale event must never uncover a private pane.
  window.addEventListener("storage", (event) => {
    if (event.key !== STORAGE_KEY || (event.storageArea && event.storageArea !== appLocalStorage))
      return;
    try {
      setManual(appLocalStorage.getItem(STORAGE_KEY) === "on", { persist: false });
    } catch {
      if (event.newValue === "on") setManual(true, { persist: false });
    }
  });
}

function setManual(manual: boolean, options: { readonly persist: boolean }): void {
  const state = useSharingModeStore.getState();
  if (state.manual === manual) return;
  const active = isSharingModeActive({ manual, captured: state.captured });
  useSharingModeStore.setState({
    manual,
    // A reveal lasts one sharing session.
    revealedThreadKeys: active ? state.revealedThreadKeys : NO_REVEALED,
  });
  if (!options.persist) return;
  try {
    if (manual) appLocalStorage.setItem(STORAGE_KEY, "on");
    else appLocalStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage full or blocked: the toggle still holds for this window.
  }
}

export function setSharingMode(on: boolean): void {
  setManual(on, { persist: true });
}

/** Turns the manual toggle over; returns whether sharing mode is now on. */
export function toggleSharingMode(): boolean {
  const next = !useSharingModeStore.getState().manual;
  setSharingMode(next);
  return isSharingModeActive({ manual: next, captured: useSharingModeStore.getState().captured });
}

/** Shows one private thread anyway until sharing mode ends. */
export function revealThreadWhileSharing(threadKey: string): void {
  const state = useSharingModeStore.getState();
  if (state.revealedThreadKeys.has(threadKey)) return;
  useSharingModeStore.setState({
    revealedThreadKeys: new Set([...state.revealedThreadKeys, threadKey]),
  });
}

export function useSharingModeActive(): boolean {
  return useSharingModeStore((state) => isSharingModeActive(state));
}

/** Sharing mode with this app's private tags, for lists and titles. */
export function useSharingPrivacy(): SharingPrivacy {
  const active = useSharingModeActive();
  const privateTags = useSettings((settings) => settings.privateThreadTags);
  return useMemo(() => createSharingPrivacy({ active, privateTags }), [active, privateTags]);
}

/** The same, outside React (notifications). */
export function readSharingPrivacy(): SharingPrivacy {
  return createSharingPrivacy({
    active: isSharingModeActive(useSharingModeStore.getState()),
    privateTags: getClientSettingsSnapshot().privateThreadTags,
  });
}

/** A thread's title as a dialog or toast may show it now. */
export function shownThreadTitle(thread: Parameters<typeof threadTitleWhileSharing>[0]): string {
  return threadTitleWhileSharing(thread, readSharingPrivacy());
}

/** `threads` without the ones sharing mode hides now; the same array when none is hidden. */
export function useThreadsVisibleWhileSharing<
  T extends { readonly title: string; readonly tags?: ReadonlyArray<string> | undefined },
>(threads: ReadonlyArray<T>): ReadonlyArray<T> {
  const privacy = useSharingPrivacy();
  return useMemo(() => visibleThreadsWhileSharing(threads, privacy), [privacy, threads]);
}
