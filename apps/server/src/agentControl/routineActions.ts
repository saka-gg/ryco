import type { AgentControlActionPlan, AgentControlPrincipal } from "@ryco/contracts";

import { changesOnlyProjectMetadata, isRoutineConnectedAppPlan } from "./connectedApps.ts";
import { isRoutineLinkedNodeWrite, linkedNodeOfPlan } from "./linkedNodes.ts";

/**
 * Only the private, validated provider-session path can use routine authorization, and a connected
 * app whose validated principal says that both its access and this node allow it
 * (`docs/hub-apps.md`). A standalone integration never does.
 */
export const isRoutineAgentControlAction = (
  principal: AgentControlPrincipal,
  plan: AgentControlActionPlan,
): boolean => {
  if (principal.kind === "external-integration") {
    return (
      principal.hubConnectionId !== undefined &&
      principal.routine === true &&
      isRoutineConnectedAppPlan(plan)
    );
  }
  if (principal.kind !== "provider-session") return false;
  // On a linked node, the owner's per-link setting decides: `auto` runs like here, `ask` asks.
  const node = linkedNodeOfPlan(plan);
  if (node !== undefined && !isRoutineLinkedNodeWrite(principal, node)) return false;
  switch (plan.kind) {
    case "changeSettings":
      // Turning provider update checks on while the owner's automatic updates are on would let
      // Ryco install provider CLIs on its own: that waits for the owner. So does an MCP server:
      // a command this node runs in every session.
      if (plan.change.kind === "mcpServer") return false;
      return (
        plan.change.kind !== "providerUpdateChecks" || plan.change.startsAutomaticUpdates !== true
      );
    case "createThreads":
    case "linkedQueueChange":
    case "sendMessage":
    case "interruptThread":
    case "pullRequestWatch":
    case "worktreeHandoff":
      // The validator checks caller runtime privileges and worktree isolation (and keeps a
      // handoff to the caller's own chat, out of the shared checkout into a new worktree).
      return true;
    case "updateThread":
      return plan.runtimeMode === undefined && plan.archived !== true;
    case "updateProject":
      return changesOnlyProjectMetadata(plan);
    case "deviceBoot":
    case "deviceAttach":
    case "deviceDetach":
    case "deviceShutdown":
    case "deviceInstall":
    case "deviceLaunch":
    case "deviceOpenUrl":
    case "deviceTap":
    case "deviceSwipe":
    case "devicePressButton":
    case "deviceStartRecording":
    case "deviceStopRecording":
      // A Full access chat controls simulators and emulators without asking, as it drives
      // `ryco_device` input without a consent: the validator keeps each plan to the caller's own
      // thread, project and provider (installs to its workspace, URLs to the safe-URL policy),
      // and execution rechecks the device state the agent saw. Other modes ask the user.
      return principal.originRuntimeMode === "full-access";
    case "pullRequestAction":
      // Always the user's decision: it posts, changes or merges something on the forge that other
      // people see, under the node's own sign-in, in every runtime mode.
      return false;
    case "importProject":
    case "copyProjectToNode":
      // Always the user's decision: a network clone into a new folder, setup commands, and
      // for a copy, content leaving this node.
      return false;
    default:
      // Includes `deviceControlConsent`: the user grants routine device input for a task,
      // never the agent itself (a Full access chat never asks for it in `ryco_device`).
      // Includes `terminalControlConsent`: the user lets the agent type in a terminal they
      // opened, for one task; the agent's own terminals never need it.
      return false;
  }
};
