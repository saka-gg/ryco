import { parseScopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  applyThreadPin,
  type PinnedThreadKeys,
} from "@ryco/client-runtime/state/threads/threadPins";
import { createDeviceThreadPinStore } from "@ryco/mobile-core/features/chats/model/threadPinStore";
import * as Haptics from "expo-haptics";
import { useSyncExternalStore } from "react";

import { mobileKV } from "../platform/kv";
import { sidebarUndo } from "./sidebarUndo";

export const deviceThreadPinStore = createDeviceThreadPinStore(mobileKV);

export const isThreadPinned = deviceThreadPinStore.isPinned;
export const setThreadPinned = deviceThreadPinStore.setPinned;

export function useThreadPins(): PinnedThreadKeys {
  return useSyncExternalStore(
    deviceThreadPinStore.subscribe,
    deviceThreadPinStore.read,
    deviceThreadPinStore.read,
  );
}

/**
 * Pins or unpins a thread from a swipe or a menu. Unpinning offers Undo; pinning
 * supersedes the thread's older notices, like web.
 */
export function changeThreadPin(threadKey: string, pinned: boolean): void {
  const target = parseScopedThreadKey(threadKey);
  if (!target || isThreadPinned(threadKey) === pinned) return;
  void Haptics.selectionAsync();
  applyThreadPin({ target, threadKey, pinned }, deviceThreadPinStore, sidebarUndo);
}
