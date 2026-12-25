import { useSyncExternalStore } from "react";
import { createPullRequestTabStateStore } from "@ryco/mobile-core/features/pullRequests/pullRequestTabState";
import type { PullRequestTabState } from "@ryco/mobile-core/features/pullRequests/model/pullRequestTabStateModel";

import { mobileKV } from "../../platform/kv";

const store = createPullRequestTabStateStore(mobileKV);

export const updatePullRequestTabState = store.update;
export const resetPullRequestTabState = store.reset;

export function usePullRequestTabState(): PullRequestTabState {
  return useSyncExternalStore(store.subscribe, store.read, store.read);
}

/** Whether the saved state has been read (the picker waits for it before choosing). */
export function usePullRequestTabStateLoaded(): boolean {
  return useSyncExternalStore(store.subscribe, store.isLoaded, store.isLoaded);
}
