import type { ThreadGoalCommandPlan } from "@ryco/client-runtime/state/threads";
import type { ThreadGoal } from "@ryco/contracts/thread-goal";

import type { NodeMethodCapability } from "../../../connection/nodeMethodCapability.ts";

/**
 * Why a chat's goal cannot be changed now, or null. Asked right before each change, whatever asked
 * for it (`/goal`, or the goal's own buttons): a connected machine may still refuse this phone.
 */
export function threadGoalBlock(input: {
  /** The machine's socket is open. */
  readonly connected: boolean;
  /** What the machine takes from this phone (`readNodeMethodCapability`). */
  readonly capability: NodeMethodCapability;
}): string | null {
  const { connected, capability } = input;
  // Reconnecting would not change a role.
  if (!capability.allowed && capability.kind === "role") {
    return capability.reason ?? "This machine is read-only.";
  }
  if (!connected) return "Reconnect to change the goal.";
  return capability.allowed ? null : (capability.reason ?? "Reconnect to change the goal.");
}

/** The goal's last change again: a clear is cleared again, anything else is sent as it stands. */
export function retryThreadGoalPlan(
  goal: Pick<ThreadGoal, "status" | "synchronization">,
  running: boolean,
): Extract<ThreadGoalCommandPlan, { readonly kind: "set" | "clear" }> {
  return goal.synchronization?.action === "clear"
    ? { kind: "clear" }
    : { kind: "set", update: {}, startTurn: goal.status === "active" && !running };
}
