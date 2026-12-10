/**
 * The method names of the Agent Control and automation RPCs and the approval
 * queue's constants. Apart from their schemas (`agentControl.ts`) and RPC
 * definitions (`agentControlRpc.ts`) so that access policy, the RPC client and the
 * shell can use them without loading either: those load with the first Agent
 * Control call.
 *
 * @module agentControlConstants
 */
import type { AgentControlProposalStatus } from "./agentControl.ts";

export const AGENT_CONTROL_WS_METHODS = {
  automationCentre: "agentControl.automationCentre",
  automationCommand: "agentControl.automationCommand",
  automationHook: "agentControl.automationHook",
  listProposals: "agentControl.listProposals",
  getProposal: "agentControl.getProposal",
  acceptProposal: "agentControl.acceptProposal",
  rejectProposal: "agentControl.rejectProposal",
  subscribeProposals: "agentControl.subscribeProposals",
  listIntegrations: "agentControl.listIntegrations",
  createIntegration: "agentControl.createIntegration",
  updateIntegration: "agentControl.updateIntegration",
  resumeIntegrationPairing: "agentControl.resumeIntegrationPairing",
  revokeIntegration: "agentControl.revokeIntegration",
  deleteIntegration: "agentControl.deleteIntegration",
  listMcpInstallations: "agentControl.listMcpInstallations",
  connectMcpInstallation: "agentControl.connectMcpInstallation",
  repairMcpInstallation: "agentControl.repairMcpInstallation",
  disconnectMcpInstallation: "agentControl.disconnectMcpInstallation",
  publishNodeDirectory: "agentControl.publishNodeDirectory",
  reportClientExecution: "agentControl.reportClientExecution",
} as const;

export const AGENT_CONTROL_TERMINAL_PROPOSAL_STATUSES: ReadonlyArray<AgentControlProposalStatus> = [
  "rejected",
  "expired",
  "completed",
  "failed",
  "cancelled",
];

/** Proposals shown in the live approval queue (everything non-terminal). */
export const AGENT_CONTROL_ACTIVE_PROPOSAL_STATUSES: ReadonlyArray<AgentControlProposalStatus> = [
  "pending-user-approval",
  "approved",
  "executing",
];

export const AGENT_CONTROL_QUEUE_ACTIVE_LIMIT_MAX = 100;
export const AGENT_CONTROL_QUEUE_RECENT_LIMIT_MAX = 100;
export const AGENT_CONTROL_QUEUE_ACTIVE_LIMIT_DEFAULT = 50;
export const AGENT_CONTROL_QUEUE_RECENT_LIMIT_DEFAULT = 20;
