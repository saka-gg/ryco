import { hostedHubStore } from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts/base-schemas";

import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import {
  getCachedHubNodeRoster,
  subscribeCachedHubNodeRoster,
} from "../../hostedHub/nodeRoster.ts";
import {
  isHubLaunchCheckSettled,
  resolveLaunchAccountStatus,
  subscribeHubLaunchState,
} from "../../hostedHub/retainedSessionAccess.ts";
import {
  isMobileHostedModeAvailable,
  subscribeMobileHostedModeAvailability,
} from "../../hostedHub/runtimeAvailability.ts";
import type { ThreadConnectionDegradedReason } from "./model/threadCachedViewModel.ts";
import { deriveThreadConnectionRetarget } from "./model/threadConnectionReason.ts";
import type { ThreadTexts } from "./texts.ts";

/**
 * Why the machine of a saved chat cannot be connected through the Hub, or null while it is
 * connected, may still be, or is not the Hub's. It only looks: the open chat asks for the machine by
 * holding it, and who may connect and change is decided where that is.
 */
export function readConnectionReason(
  registry: PhoneConnectionRegistry,
  environmentId: EnvironmentId,
): ThreadConnectionDegradedReason | null {
  // A connection of its own says itself how it is.
  if (registry.driver.supervisor.read(environmentId) !== null) return null;
  const state = hostedHubStore.getState();
  const decision = deriveThreadConnectionRetarget({
    environmentId,
    hasDirectEnvironment: registry.catalog.get(environmentId) !== null,
    hasHostedConnection: false,
    hostedAvailable: isMobileHostedModeAvailable(),
    state: { ...state, accountStatus: resolveLaunchAccountStatus(state.accountStatus) },
    rosterEntry:
      getCachedHubNodeRoster().find((record) => record.environmentId === environmentId) ?? null,
  });
  if (decision.kind !== "degraded") return null;
  // The Hub's side starts after the saved chats show: until then it only looks unavailable.
  if (decision.reason === "hosted-unavailable" && !isHubLaunchCheckSettled()) return null;
  return decision.reason;
}

export const subscribeConnectionReasons = (listener: () => void) =>
  subscribeAll(
    [
      (changed) => hostedHubStore.subscribe(changed),
      subscribeHubLaunchState,
      subscribeCachedHubNodeRoster,
      subscribeMobileHostedModeAvailability,
    ],
    listener,
  );

export const connectionReasonCopy = (
  t: ThreadTexts,
): Record<ThreadConnectionDegradedReason, string> => ({
  revoked: t("cached.revoked"),
  "node-missing": t("cached.missing"),
  "directory-unavailable": t("cached.directory"),
  "signed-out": t("cached.signedOut"),
  "hub-unreachable": t("cached.unreachable"),
  "hosted-unavailable": t("cached.unavailable"),
});

/** It ends by itself, like any lost connection: a message can wait for it on the phone. */
export const isPassingReason = (reason: ThreadConnectionDegradedReason | null) =>
  reason === "hub-unreachable" || reason === "directory-unavailable";
