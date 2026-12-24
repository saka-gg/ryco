import { hostedHubStore } from "@ryco/client-runtime/authorization";
import type { KVService } from "@ryco/client-runtime/platform";

import { subscribeAll } from "../../bridge/source.ts";
import {
  deriveRetainedHubSession,
  isHubLaunchCheckSettled,
  readHubSessionConfirmedAt,
  readStoredHubSession,
  subscribeHubLaunchState,
} from "../../hostedHub/retainedSessionAccess.ts";
import { HOSTED_LAUNCH_DECISION_DEADLINE_MS, type AppAccessFacts } from "./model/appAccess.ts";

/**
 * The Hub's half of the gate. Whether anybody may enter on it is the shared
 * rules' (`appAccess.ts`, `retainedSessionAccess.ts`). Everything is measured
 * from the start of the app, however late a view asks.
 */
export function createHubLaunchFacts(kv: Pick<KVService, "getItem">) {
  const launchedAt = Date.now();
  let confirmedAt: number | null = null;
  // The retained sign-in needs the stamp, so the plane has not decided before it is read.
  let stampRead = false;
  let deadlinePassed = false;
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of [...listeners]) listener();
  };
  void readHubSessionConfirmedAt(kv).then((stamp) => {
    confirmedAt = stamp;
    stampRead = true;
    notify();
  });
  setTimeout(() => {
    deadlinePassed = true;
    notify();
  }, HOSTED_LAUNCH_DECISION_DEADLINE_MS);

  return {
    read: (): Pick<
      AppAccessFacts,
      "hostedHydrated" | "hostedSessionRetained" | "hostedSessionRevalidated"
    > => {
      const { accountStatus } = hostedHubStore.getState();
      const accessCheckSettled = isHubLaunchCheckSettled();
      return {
        hostedHydrated: deadlinePassed || (accessCheckSettled && stampRead),
        hostedSessionRevalidated: accountStatus === "authenticated",
        hostedSessionRetained: deriveRetainedHubSession({
          storedSession: readStoredHubSession(),
          confirmedAt,
          now: launchedAt,
          accessCheckSettled,
          accountStatus,
        }),
      };
    },
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          (changed) => {
            listeners.add(changed);
            return () => listeners.delete(changed);
          },
          subscribeHubLaunchState,
          (changed) => hostedHubStore.subscribe(changed),
        ],
        listener,
      ),
  };
}
