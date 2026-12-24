import {
  createSnoozeWokeSeenStore,
  type SnoozeWokeSeen,
} from "@ryco/mobile-core/features/chats/model/snoozeWokeSeen";
import { useSyncExternalStore } from "react";

import { mobileKV } from "../platform/kv";

const store = createSnoozeWokeSeenStore(mobileKV);

export const markSnoozeWokeSeen = store.mark;

export function useSnoozeWokeSeen(): SnoozeWokeSeen {
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}
