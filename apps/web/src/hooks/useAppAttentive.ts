import { useSyncExternalStore } from "react";

import { appAttention } from "../lib/perf/attention";

const alwaysAttentive = () => true;

/** Whether someone is plausibly looking at the app (`lib/perf/attention.ts`). */
export function useAppAttentive(): boolean {
  return useSyncExternalStore(appAttention.subscribe, appAttention.isAttentive, alwaysAttentive);
}
