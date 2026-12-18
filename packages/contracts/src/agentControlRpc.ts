/**
 * The Agent Control and automation RPCs: the approval queue and its stream,
 * external integrations, MCP installations and the Automations centre. Their
 * method names are `AGENT_CONTROL_WS_METHODS` (`agentControlConstants.ts`).
 *
 * A group of its own so the app's boot never loads their schemas: the server
 * serves it with the rest (`WsApplicationRpcGroup`), and a client builds this
 * group's RPC client on the socket it already has with the first Agent Control
 * call (`lazyRpcGroup.ts`).
 *
 * Exported as `@ryco/contracts/agent-control-rpc`.
 *
 * @module agentControlRpc
 */
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import {
  AgentControlAcceptProposalInput,
  AgentControlDecideProposalInput,
  AgentControlExternalIntegrationCreateInput,
  AgentControlExternalIntegrationDeleteResult,
  AgentControlExternalIntegrationIdInput,
  AgentControlExternalIntegrationListResult,
  AgentControlExternalIntegrationMutationResult,
  AgentControlExternalIntegrationUpdateInput,
  AgentControlExternalCreateResult,
  AgentControlExternalPairingResult,
  AgentControlExternalRpcError,
  AgentControlGetProposalInput,
  AgentControlGetProposalResultView,
  AgentControlListProposalsInput,
  AgentControlMcpInstallationConnectInput,
  AgentControlMcpInstallationIdInput,
  AgentControlMcpInstallationListResult,
  AgentControlMcpInstallationMutationResult,
  AgentControlProposalQueueView,
  AgentControlProposalReceiptView,
  AgentControlProposalStreamEventView,
  AgentControlRpcError,
  AgentControlSubscribeProposalsInput,
} from "./agentControl.ts";
import { AGENT_CONTROL_WS_METHODS } from "./agentControlConstants.ts";
import { AuthRpcError } from "./auth.ts";
import {
  AutomationCentreCommand,
  AutomationCentreInput,
  AutomationCentreSnapshot,
  AutomationHookInput,
  AutomationHookView,
} from "./automationCentre.ts";

export const WsAutomationCentreRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.automationCentre, {
  payload: AutomationCentreInput,
  success: AutomationCentreSnapshot,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAutomationCommandRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.automationCommand, {
  payload: AutomationCentreCommand,
  success: AutomationCentreSnapshot,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAutomationHookRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.automationHook, {
  payload: AutomationHookInput,
  success: AutomationHookView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

// The proposal reads, the stream and the decisions answer with the tolerant
// views, so a plan kind this build does not know arrives as `unsupported`.
export const WsAgentControlListProposalsRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.listProposals, {
  payload: AgentControlListProposalsInput,
  success: AgentControlProposalQueueView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlGetProposalRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.getProposal, {
  payload: AgentControlGetProposalInput,
  success: AgentControlGetProposalResultView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlAcceptProposalRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.acceptProposal, {
  payload: AgentControlAcceptProposalInput,
  success: AgentControlProposalReceiptView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlRejectProposalRpc = Rpc.make(AGENT_CONTROL_WS_METHODS.rejectProposal, {
  payload: AgentControlDecideProposalInput,
  success: AgentControlProposalReceiptView,
  error: Schema.Union([AgentControlRpcError, AuthRpcError]),
});

export const WsAgentControlSubscribeProposalsRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.subscribeProposals,
  {
    payload: AgentControlSubscribeProposalsInput,
    success: AgentControlProposalStreamEventView,
    error: Schema.Union([AgentControlRpcError, AuthRpcError]),
    stream: true,
  },
);

export const WsAgentControlListIntegrationsRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.listIntegrations,
  {
    payload: Schema.Struct({}),
    success: AgentControlExternalIntegrationListResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlCreateIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.createIntegration,
  {
    payload: AgentControlExternalIntegrationCreateInput,
    success: AgentControlExternalCreateResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlUpdateIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.updateIntegration,
  {
    payload: AgentControlExternalIntegrationUpdateInput,
    success: AgentControlExternalIntegrationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlResumeIntegrationPairingRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.resumeIntegrationPairing,
  {
    payload: AgentControlExternalIntegrationIdInput,
    success: AgentControlExternalPairingResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlRevokeIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.revokeIntegration,
  {
    payload: AgentControlExternalIntegrationIdInput,
    success: AgentControlExternalIntegrationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlDeleteIntegrationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.deleteIntegration,
  {
    payload: AgentControlExternalIntegrationIdInput,
    success: AgentControlExternalIntegrationDeleteResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlListMcpInstallationsRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.listMcpInstallations,
  {
    payload: Schema.Struct({}),
    success: AgentControlMcpInstallationListResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlConnectMcpInstallationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.connectMcpInstallation,
  {
    payload: AgentControlMcpInstallationConnectInput,
    success: AgentControlMcpInstallationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlRepairMcpInstallationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.repairMcpInstallation,
  {
    payload: AgentControlMcpInstallationIdInput,
    success: AgentControlMcpInstallationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlDisconnectMcpInstallationRpc = Rpc.make(
  AGENT_CONTROL_WS_METHODS.disconnectMcpInstallation,
  {
    payload: AgentControlMcpInstallationIdInput,
    success: AgentControlMcpInstallationMutationResult,
    error: Schema.Union([AgentControlExternalRpcError, AuthRpcError]),
  },
);

export const WsAgentControlRpcGroup = RpcGroup.make(
  WsAutomationCentreRpc,
  WsAutomationCommandRpc,
  WsAutomationHookRpc,
  WsAgentControlListProposalsRpc,
  WsAgentControlGetProposalRpc,
  WsAgentControlAcceptProposalRpc,
  WsAgentControlRejectProposalRpc,
  WsAgentControlSubscribeProposalsRpc,
  WsAgentControlListIntegrationsRpc,
  WsAgentControlCreateIntegrationRpc,
  WsAgentControlUpdateIntegrationRpc,
  WsAgentControlResumeIntegrationPairingRpc,
  WsAgentControlRevokeIntegrationRpc,
  WsAgentControlDeleteIntegrationRpc,
  WsAgentControlListMcpInstallationsRpc,
  WsAgentControlConnectMcpInstallationRpc,
  WsAgentControlRepairMcpInstallationRpc,
  WsAgentControlDisconnectMcpInstallationRpc,
);
