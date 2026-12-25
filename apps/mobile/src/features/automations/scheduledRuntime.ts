// The phone's scheduled tasks runtime (`createScheduledRuntime`, shared with the SwiftUI app)
// bound to this app's connections, with the hooks its screens read it through.
import { createScheduledRuntime } from "@ryco/mobile-core/features/automations/runtime";
import { readEnvironmentMutationReady } from "@ryco/mobile-core/connection/environmentMutationReady";
import type { AutomationCountsState } from "@ryco/client-runtime/state/automations/projectCounts";
import type { AgentControlProposalId } from "@ryco/contracts";
import { useSyncExternalStore } from "react";

import { readEnvironmentApi } from "../../connection/environmentApi";
import { uuidv4 } from "../../lib/uuid";

export {
  SCHEDULE_RECONNECT,
  type ScheduleActionResult,
} from "@ryco/mobile-core/features/automations/runtime";

const runtime = createScheduledRuntime({
  readEnvironmentApi,
  readEnvironmentMutationReady,
  newId: uuidv4,
});

export const {
  dismissScheduleProposals,
  loadSavedScheduled,
  requestScheduled,
  sendScheduleCommand,
  decideScheduleProposal,
} = runtime;

/** Every checkout's snapshot read so far (or saved on this device), by `automationCheckoutKey`. */
export function useScheduledEntries(): AutomationCountsState {
  const { read, subscribe } = runtime.entries;
  return useSyncExternalStore(subscribe, read, read);
}

/** Environments with a saved snapshot: listed even before they connect. */
export function useSavedScheduleEnvironments(): ReadonlySet<string> {
  const { read, subscribe } = runtime.savedEnvironments;
  return useSyncExternalStore(subscribe, read, read);
}

/** Expired or failed schedule proposals the user dismissed, and missed-run notices, this session. */
export function useDismissedScheduleProposals(): ReadonlySet<AgentControlProposalId> {
  const { read, subscribe } = runtime.dismissed;
  return useSyncExternalStore(subscribe, read, read);
}
