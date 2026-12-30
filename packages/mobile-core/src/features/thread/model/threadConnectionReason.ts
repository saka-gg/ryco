import type { HostedHubState } from "@ryco/client-runtime/authorization";
import type { EnvironmentId } from "@ryco/contracts";

import type { CachedHubNodeRecord } from "../../../hostedHub/nodeRoster.ts";
import type { ThreadConnectionDegradedReason } from "./threadCachedViewModel.ts";

/**
 * What an opened chat's machine needs from the Hub, and why it cannot have it. The Expo app's
 * retarget engine (`apps/mobile/src/connection/threadConnectionRetarget.ts`) acts on it; the native
 * app connects a machine for the chats that hold it and only reads the reason.
 */

export type ThreadConnectionRetargetDecision =
  | { readonly kind: "none" }
  | { readonly kind: "wait" }
  | { readonly kind: "retarget"; readonly nodeId: string }
  | { readonly kind: "degraded"; readonly reason: ThreadConnectionDegradedReason };

type RetargetStateInput = Pick<
  HostedHubState,
  | "accountStatus"
  | "directoryStatus"
  | "browserStatus"
  | "selectedNode"
  | "selectionStatus"
  | "nodes"
>;

export interface ThreadConnectionRetargetInput {
  readonly environmentId: EnvironmentId;
  readonly hasDirectEnvironment: boolean;
  /** Omitted by legacy fixtures; false means the selected cursor was evicted. */
  readonly hasHostedConnection?: boolean;
  readonly hostedAvailable: boolean;
  readonly state: RetargetStateInput;
  readonly rosterEntry: CachedHubNodeRecord | null;
}

/**
 * Decide what an opened thread's environment needs from the hosted plane.
 *
 * The rule order is load-bearing; each branch names the constraint it encodes.
 * The `retarget` branch is the important one: its preconditions are exactly
 * `selectNode`'s own guard set (`authorization/state.ts` `selectNode`), so a
 * dispatched retarget can never land on a silent no-op. `threadConnection
 * Reason.test.ts` asserts that mirroring as a property over the whole
 * decision table.
 */
export function deriveThreadConnectionRetarget(
  input: ThreadConnectionRetargetInput,
): ThreadConnectionRetargetDecision {
  const { environmentId, hasDirectEnvironment, hostedAvailable, state, rosterEntry } = input;

  // 1. The direct plane owns this environment id. Dual-plane is fatal: the
  //    hosted connection would be built and then rejected by
  //    `supervisor.register` (connection/supervision.ts:431), leaking a live
  //    socket with no owner. Same guard as hostedHub/nodeLifecycle.ts:36.
  if (hasDirectEnvironment) return { kind: "none" };

  // 2. Already targeted — unless the selection is terminally dead. The relay
  //    reports revocation by patching `selectionStatus` while `selectedNode`
  //    stays set until the next 20s directory poll tears it down; declaring
  //    satisfaction inside that window would consume the one-shot intent with
  //    no stated reason. A healthy match is how a landed retarget is
  //    recognised — the engine consumes its intent here, never on the
  //    `selectNode` promise resolving. A terminal match falls through so the
  //    directory rules can name the reason or retarget a re-enrolled
  //    replacement.
  const selectionTerminal =
    state.selectionStatus === "revoked" ||
    state.selectionStatus === "authorization-removed" ||
    state.selectionStatus === "incompatible";
  if (
    state.selectedNode?.environmentId === environmentId &&
    !selectionTerminal &&
    input.hasHostedConnection !== false
  ) {
    return { kind: "none" };
  }

  // 3. Plane evidence. The persisted roster and the live directory are the
  //    only proofs an environment is hub-hosted — but their *absence* is
  //    authoritative only once someone could have answered. At cold start the
  //    roster hydrates from SQLite behind fire-and-forget dynamic imports and
  //    the directory starts empty, and the engine consumes a "none"
  //    terminally, so deciding "not our plane" from that silence would
  //    permanently strand a deep-linked thread. Prefer a live (non-revoked)
  //    directory record so a revoked entry cannot shadow its re-enrolled
  //    replacement (web's nodeRouteOrchestrator does the same).
  const directoryNode =
    state.nodes.find(
      (candidate) => candidate.environmentId === environmentId && candidate.revokedAt === null,
    ) ??
    state.nodes.find((candidate) => candidate.environmentId === environmentId) ??
    null;
  if (!rosterEntry && !directoryNode) {
    // No hosted surface can ever answer on this build; roster hydration is
    // the only thing that could still prove hub-ness, and the engine
    // re-evaluates when it does.
    if (!hostedAvailable) return { kind: "none" };
    if (state.accountStatus !== "authenticated") {
      // A sign-in in flight may yet produce a directory; a terminal account
      // state cannot prove hub-ness for an unknown environment either way.
      return state.accountStatus === "authenticating" || state.accountStatus === "signing-out"
        ? { kind: "wait" }
        : { kind: "none" };
    }
    return state.directoryStatus === "ready" ? { kind: "none" } : { kind: "wait" };
  }

  // 4. The roster knows the node, but this build/device cannot open hosted
  //    sessions at all (no hosted config, or no usable hardware key). Fail
  //    closed with a stated reason rather than a spinner that never settles.
  if (!hostedAvailable) return { kind: "degraded", reason: "hosted-unavailable" };

  // 5. Account. Signed out / expired are terminal for this attempt and the
  //    user has an action to take. `unavailable` is terminal for it too, but
  //    the session is still held and the Hub simply did not answer: the app
  //    keeps retrying, and the thread says so instead of asking for a sign-in.
  //    The signing-in and signing-out transients resolve on their own, so
  //    wait them out.
  if (state.accountStatus !== "authenticated") {
    if (state.accountStatus === "signed-out" || state.accountStatus === "session-expired") {
      return { kind: "degraded", reason: "signed-out" };
    }
    if (state.accountStatus === "unavailable") {
      return { kind: "degraded", reason: "hub-unreachable" };
    }
    return { kind: "wait" };
  }

  // 6. Directory. "stale" means the last refresh failed: the node list cannot
  //    be trusted to decide anything, so fail closed exactly like web's node
  //    route orchestrator does. "idle"/"loading" are the bootstrap transients
  //    and simply have no answer yet.
  if (state.directoryStatus === "stale") {
    return { kind: "degraded", reason: "directory-unavailable" };
  }
  if (state.directoryStatus !== "ready") return { kind: "wait" };

  // 7. Browser status leaves "current" on every app background and comes back
  //    on resume. A retarget requested inside that window is a bounded wait,
  //    never a failure (web's node route orchestrator waits the same way).
  if (state.browserStatus !== "current") return { kind: "wait" };

  // 8. Directory is authoritative, so absence and revocation are now facts
  //    rather than transients, and both are terminal for the opened thread.
  if (!directoryNode) return { kind: "degraded", reason: "node-missing" };
  if (directoryNode.revokedAt !== null) return { kind: "degraded", reason: "revoked" };

  // 9. Retarget. Presence-offline still retargets: a thread tap is interactive
  //    intent, so it skips the presence fail-fast, as web's thread routes
  //    select their node whatever its presence. Offline belongs on the row as
  //    provenance, not as a gate on the tap.
  //
  //    One exception keeps the guard mirror intact: a terminal selection (rule
  //    2's fall-through) whose own node the directory still lists as live is a
  //    contradiction the 20s poll resolves — and `selectNode` would silently
  //    no-op on its already-selected (id, environmentId) match, so dispatching
  //    it is forbidden. Wait for the poll.
  if (
    state.selectedNode?.id === directoryNode.id &&
    state.selectedNode.environmentId === directoryNode.environmentId &&
    input.hasHostedConnection !== false
  ) {
    return { kind: "wait" };
  }
  return { kind: "retarget", nodeId: directoryNode.id };
}
