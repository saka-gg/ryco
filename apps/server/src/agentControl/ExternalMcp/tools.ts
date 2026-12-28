import { createHash } from "node:crypto";

import {
  AGENT_CONTROL_AUTOMATION_MAX_ACTIVE_PER_PROJECT,
  AGENT_CONTROL_AUTOMATION_MAX_HORIZON_MS,
  AGENT_CONTROL_AUTOMATION_MIN_INTERVAL_MS,
  AGENT_CONTROL_AUTOMATION_RUN_HISTORY_MAX,
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS,
  AGENT_CONTROL_EXTERNAL_MCP_TOOL_NAMES,
  AGENT_CONTROL_EXTERNAL_MCP_TOOLS,
  AGENT_CONTROL_MCP_MODELS_PER_INSTANCE_MAX,
  AGENT_CONTROL_MCP_AUTOMATION_LIST_PROMPT_MAX_CHARS,
  AGENT_CONTROL_MCP_USAGE_LIMITS_MAX,
  AgentControlExternalCapabilitiesResult,
  AgentControlExternalCreateWorktreeInput,
  AgentControlExternalCreateTaskInput,
  AgentControlExternalOverviewResult,
  AgentControlExternalTaskIdInput,
  AgentControlExternalWaitForTaskInput,
  AgentControlMcpListProjectsInput,
  AgentControlMcpListProjectsResult,
  AgentControlIntegrationId,
  AgentControlAutomationId,
  AgentControlMcpDiagnosticsSummaryInput,
  AgentControlMcpDiagnosticsSummaryResult,
  AgentControlMcpUsageLimitsInput,
  AgentControlMcpUsageLimitsResult,
  AgentControlMcpListAutomationsInput,
  AgentControlMcpListAutomationsResult,
  AgentControlMcpListAutomationRunsInput,
  AgentControlMcpListAutomationRunsResult,
  AgentControlMcpMutationResult,
  AgentControlMcpOperationalReadInput,
  AgentControlMcpOrchestrationEventsResult,
  AgentControlMcpProviderRuntimeEventsResult,
  AgentControlMcpProposeAutomationCancelInput,
  AgentControlMcpProposeAutomationCreateInput,
  AgentControlMcpProposeAutomationUpdateInput,
  AgentControlMcpReadAutomationInput,
  AgentControlMcpReadAutomationResult,
  AgentControlMcpRecentActivityResult,
  AgentControlMcpListThreadsInput,
  AgentControlMcpReadThreadInput,
  AgentControlMcpReadControlRequestInput,
  AgentControlMcpWaitForControlRequestInput,
  AgentControlInspectThreadInput,
  AgentControlListWorkspacesInput,
  AgentControlReadDiffInput,
  AgentControlReadProjectInput,
  AgentControlReadThreadFileInput,
  AgentControlReadWorkspaceInput,
  AgentControlSearchThreadsInput,
  AgentControlWaitThreadsInput,
  AgentControlMcpSendMessageInput,
  AgentControlMcpInterruptThreadInput,
  AgentControlMcpUpdateThreadInput,
  AgentControlPlanWorkspaceInput,
  AgentControlProposeWorkspaceInput,
  type AgentControlActionPlan,
  type AgentControlAutomation,
  type AgentControlExternalIntegration,
  type AgentControlMcpProviderInstanceSummary,
  type AgentControlCapability,
  type AgentControlProposal,
  type ProjectId,
  type ServerProvider,
  type ServerSettings,
  type CliProxyHubError,
} from "@ryco/contracts";
import { projectKindOf } from "@ryco/shared/projectKind";
import { Clock, Effect, Option, Schema } from "effect";

import type { CheckpointDiffQueryShape } from "../../checkpointing/Services/CheckpointDiffQuery.ts";
import type { CliProxyCachedHub } from "../../cliProxy/CliProxyServiceTag.ts";
import type { OrchestrationEngineShape } from "../../orchestration/Services/OrchestrationEngine.ts";
import {
  type ProjectionSnapshotQueryShape,
  readProjectShells,
} from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { WorkspaceAccessPolicyShape } from "../../workspace/Services/WorkspaceAccessPolicy.ts";
import type { WorkspaceFileSystemShape } from "../../workspace/Services/WorkspaceFileSystem.ts";
import {
  interruptThreadPlan,
  planWorkspaceLifecycle,
  sendMessagePlan,
  updateThreadPlan,
} from "../Mcp/controlPlans.ts";
import { INSPECTION_TOOL_DESCRIPTORS } from "../Mcp/inspectionTools.ts";
import { wakeOnSubscription } from "../eventDrivenWait.ts";
import { computeAgentControlPlanDigest } from "../planDigest.ts";
import {
  agentControlPromptSummaryForPlan,
  agentControlRiskTagsForPlan,
} from "../proposalPresentation.ts";
import { readControlRequestReceipt, waitForControlRequestReceipt } from "../Mcp/proposalReads.ts";
import {
  ToolFailure,
  failTool,
  inspectThread,
  listThreadsPage,
  paginate,
  readThreadDiff,
  readThreadFile,
  readThreadPage,
  sanitizeInspection,
  toProjectPreferences,
  waitThreads,
  type ThreadVisibility,
} from "../Mcp/threadReads.ts";
import { AGENT_CONTROL_MCP_TOOL_DESCRIPTORS } from "../Mcp/tools.ts";
import { agentControlUsageLimits } from "../Mcp/usageLimits.ts";
import type { AgentControlProposalEventsShape } from "../Services/AgentControlProposalEvents.ts";
import type { AgentControlWorkspaces } from "../workspaceLifecycle.ts";
import { agentControlSupportForDriver } from "../ProviderInjection.ts";
import type { AgentControlExternalIntegrationServiceShape } from "../Services/AgentControlExternalIntegration.ts";
import type { AgentControlExternalTaskServiceShape } from "../Services/AgentControlExternalTask.ts";
import type { AgentControlActionValidatorShape } from "../Services/AgentControlActionValidator.ts";
import type { AgentControlAutomationShape } from "../Services/AgentControlAutomation.ts";
import type { AgentControlDiagnosticsShape } from "../Services/AgentControlDiagnostics.ts";
import type { AgentControlProposalServiceShape } from "../Services/AgentControlProposalService.ts";
import { toAgentControlProposalReceipt } from "../Services/AgentControlProposalService.ts";
import {
  automationDefinitionAfterUpdateInput,
  automationDefinitionFromCreateInput,
} from "../automationToolInput.ts";

export interface ExternalMcpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
}

export interface ExternalMcpToolResult {
  readonly content: ReadonlyArray<{ readonly type: "text"; readonly text: string }>;
  readonly structuredContent?: unknown;
  readonly isError?: boolean;
}

export interface ExternalMcpTools {
  readonly descriptorsFor: (
    integration: AgentControlExternalIntegration,
  ) => ReadonlyArray<ExternalMcpToolDescriptor>;
  readonly hasTool: (name: string) => boolean;
  readonly callTool: (
    integrationId: AgentControlIntegrationId,
    name: string,
    args: unknown,
  ) => Effect.Effect<ExternalMcpToolResult>;
}

const descriptors: ReadonlyArray<ExternalMcpToolDescriptor> = [
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.overview,
    description: "Describe this paired Ryco integration and its approval boundary.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.capabilities,
    description: "List granted tools, provider instances, and task limits.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.settingsSummary,
    description:
      "Read this machine's streaming, update and worktree defaults. No credentials, paths, provider configuration or settings writes.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.createWorktree,
    description:
      "Request approval to create a registered Git worktree on a new branch in an allowed project on this machine. No chat or project setup script starts. baseRef defaults to HEAD. Reuse requestId on retries. Follow the proposalId with ryco_read_control_request.",
    inputSchema: {
      type: "object",
      required: ["requestId", "projectId", "branch"],
      properties: {
        requestId: { type: "string", minLength: 1, maxLength: 128 },
        projectId: { type: "string", minLength: 1 },
        branch: { type: "string", minLength: 1, maxLength: 256 },
        baseRef: { type: "string", minLength: 1, maxLength: 256 },
      },
      additionalProperties: false,
    },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAllowedProjects,
    description: "List projects this integration is explicitly allowed to target.",
    inputSchema: {
      type: "object",
      properties: {
        limit: { type: "integer", minimum: 1, maximum: 50 },
        cursor: { type: "string", minLength: 1, maxLength: 1024 },
      },
      additionalProperties: false,
    },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.createTask,
    description: "Create one immutable task proposal. Ryco user approval is always required.",
    inputSchema: {
      type: "object",
      required: ["requestId", "projectId", "providerInstanceId", "model", "options", "prompt"],
      properties: {
        requestId: { type: "string", minLength: 1, maxLength: 128 },
        projectId: { type: "string", minLength: 1 },
        providerInstanceId: { type: "string", minLength: 1 },
        model: { type: "string", minLength: 1 },
        options: { type: "array" },
        title: { type: "string", minLength: 1, maxLength: 200 },
        prompt: { type: "string", minLength: 1, maxLength: 120000 },
        environment: { type: "string", enum: ["worktree", "local"] },
        runtimeMode: { type: "string", enum: ["approval-required", "full-access"] },
        tokenMode: { type: "string", enum: ["off", "balanced", "aggressive"] },
      },
      additionalProperties: false,
    },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readTask,
    description: "Read the approval, execution, and terminal state of a task created here.",
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: { taskId: { type: "string", minLength: 1, maxLength: 128 } },
      additionalProperties: false,
    },
  },
  {
    name: AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitForTask,
    description: "Wait boundedly for a task decision or terminal outcome.",
    inputSchema: {
      type: "object",
      required: ["taskId"],
      properties: {
        taskId: { type: "string", minLength: 1, maxLength: 128 },
        waitFor: { type: "string", enum: ["decided", "terminal"] },
        timeoutMs: { type: "integer", minimum: 1, maximum: 50000 },
      },
      additionalProperties: false,
    },
  },
  ...(
    [
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAutomations,
        "List bounded automations in one allowed project.",
        ["projectId"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readAutomation,
        "Read one automation in the integration's project scope.",
        ["automationId"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAutomationRuns,
        "List bounded run outcomes for one authorized automation.",
        ["automationId"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.recentActivity,
        "Read bounded payload-free activity for one allowed project/provider.",
        ["projectId", "providerInstanceId"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.orchestrationEvents,
        "Read bounded payload-free orchestration event metadata.",
        ["projectId", "providerInstanceId"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.providerRuntimeEvents,
        "Read bounded payload-free provider runtime event metadata.",
        ["projectId", "providerInstanceId"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.diagnosticsSummary,
        "Read a redacted count-only health summary.",
        ["projectId", "providerInstanceId"],
      ],
    ] as const
  ).map(([name, description, required]) => ({
    name: name!,
    description: description!,
    inputSchema: {
      type: "object",
      properties: {
        automationId: { type: "string", maxLength: 128 },
        projectId: { type: "string", maxLength: 256 },
        providerInstanceId: { type: "string", maxLength: 256 },
        threadId: { type: "string", maxLength: 256 },
        includeDisabled: { type: "boolean" },
        since: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 50 },
      },
      required,
      additionalProperties: false,
    },
  })),
  ...(
    [
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCreate,
        "Request approval for a bounded schedule definition; every due run needs fresh approval. Each run starts a new thread, or with targetThreadId queues its prompt in that existing thread of the same project.",
        [
          "requestId",
          "projectId",
          "providerInstanceId",
          "title",
          "prompt",
          "model",
          "options",
          "runtimeMode",
          "envMode",
          "schedule",
        ],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationUpdate,
        "Request approval for an exact revision-guarded automation update.",
        ["requestId", "automationId", "expectedRevision"],
      ],
      [
        AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCancel,
        "Request approval to cancel future runs without interrupting accepted work.",
        ["requestId", "automationId", "expectedRevision"],
      ],
    ] as const
  ).map(([name, description, required]) => ({
    name: name!,
    description: description!,
    inputSchema: {
      type: "object",
      properties: {
        requestId: { type: "string", maxLength: 128 },
        automationId: { type: "string", maxLength: 128 },
        expectedRevision: { type: "integer", minimum: 1 },
        projectId: { type: "string", maxLength: 256 },
        providerInstanceId: { type: "string", maxLength: 256 },
        title: { type: "string", maxLength: 200 },
        prompt: { type: "string", maxLength: 12000 },
        model: { type: "string" },
        options: { type: "array" },
        runtimeMode: { type: "string" },
        tokenMode: { type: "string", enum: ["off", "balanced", "aggressive"] },
        envMode: { type: "string", enum: ["local", "worktree"] },
        baseRef: { anyOf: [{ type: "string", maxLength: 256 }, { type: "null" }] },
        targetThreadId: { anyOf: [{ type: "string", maxLength: 256 }, { type: "null" }] },
        schedule: { type: "object" },
        enabled: { type: "boolean" },
      },
      required,
      additionalProperties: false,
    },
  })),
];

const internalInputSchema = (name: string): Readonly<Record<string, unknown>> => {
  const descriptor = [...AGENT_CONTROL_MCP_TOOL_DESCRIPTORS, ...INSPECTION_TOOL_DESCRIPTORS].find(
    (candidate) => candidate.name === name,
  );
  if (descriptor === undefined) throw new Error(`Missing Agent Control descriptor: ${name}`);
  // `node` (a linked node to act on) is the private sessions' only: an integration acts here.
  const { node: _node, ...properties } = (descriptor.inputSchema.properties ?? {}) as Record<
    string,
    unknown
  >;
  return { ...descriptor.inputSchema, properties };
};

/**
 * The internal schema, without what only a provider session may send: `goalStatus` reports on the
 * caller's own thread's goal, and an external integration has no thread of its own.
 */
const externalInputSchema = (name: string): Readonly<Record<string, unknown>> => {
  const schema = internalInputSchema(name);
  if (name !== AGENT_CONTROL_EXTERNAL_MCP_TOOLS.updateThread) return schema;
  const { goalStatus: _goalStatus, ...properties } = schema.properties as Record<string, unknown>;
  return { ...schema, properties };
};

/** Standalone inspection omits terminal output, the likeliest carrier of secrets. */
const EXTERNAL_INSPECT_SECTIONS = ["info", "agents", "activities", "plans", "review"] as const;

const readDescriptors: ReadonlyArray<ExternalMcpToolDescriptor> = (
  [
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readControlRequest,
      "Read the approval and dispatch receipt of a request this integration created, such as an automation proposal. Requests from other callers read as not found.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitForControlRequest,
      "Wait boundedly until a request this integration created is decided or reaches a terminal dispatch outcome.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listThreads,
      "List threads in allowed projects with status (bounded page; cursor-based; archived threads excluded unless requested).",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThread,
      "Read one thread's status header and a bounded, newest-first page of its messages. Threads outside allowed projects read as not found. A message cut short carries version and nextOffsetChars: pass them with its messageId as message to read the rest.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.searchThreads,
      "Search conversation content in allowed projects, optionally scoped to one project or thread. Returns message snippets and thread identifiers.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitThreads,
      "Wait for any of up to eight threads in allowed projects to finish or require attention. timeoutMs: 0 gives an immediate snapshot.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.inspectThread,
      "Inspect a thread in an allowed project: info, agents, activities, plans, or review checkpoints (review requires review access). Terminal output is not available to standalone integrations.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThreadDiff,
      "Read a thread's checkpoint diff through a turn count from ryco_inspect_thread section review. Large patches are truncated.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThreadFile,
      "Read a text file relative to a thread's workspace or worktree in an allowed project. Paths escaping the workspace are rejected; large files are truncated.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readProject,
      "Read an allowed project's preferences and revision: system prompt, scripts and preferred remote.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listWorkspaces,
      "List a bounded page of registered workspaces and synthetic session groups in one allowed project, including archived and missing checkouts. Read-only.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readWorkspace,
      "Inspect one workspace in an allowed project: sessions, protection, and Git lifecycle status. Read-only.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.usageLimits,
      "Read the usage limits Ryco last read for each enabled provider instance and each CLIProxyAPI hub's accounts: per window the percent used, the reset time and the pace. Never asks a provider or a hub.",
    ],
  ] as const
).map(([name, description]) => {
  const inputSchema = internalInputSchema(name);
  if (name !== AGENT_CONTROL_EXTERNAL_MCP_TOOLS.inspectThread) {
    return { name, description, inputSchema };
  }
  const properties = inputSchema.properties as Record<string, unknown>;
  return {
    name,
    description,
    inputSchema: {
      ...inputSchema,
      properties: {
        ...properties,
        section: { type: "string", enum: [...EXTERNAL_INSPECT_SECTIONS] },
      },
    },
  };
});

/** Thread and workspace control; every request still waits for Ryco user approval. */
const controlDescriptors: ReadonlyArray<ExternalMcpToolDescriptor> = (
  [
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.sendMessage,
      "Request approval to queue or steer a message into a thread in an allowed project. Targets above this integration's runtime or checkout grants are refused.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.interruptThread,
      "Request approval to interrupt the running turn of a thread in an allowed project.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.updateThread,
      "Request approval to rename, archive or restore, or change the model, goal, or modes of a thread in an allowed project. Runtime modes cannot exceed this integration's grants.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.planWorkspace,
      "Read-only lifecycle preflight for a workspace in an allowed project. Returns the exact plan, digest, and blockers. Nothing changes.",
    ],
    [
      AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeWorkspace,
      "Request approval for the exact plan returned by ryco_plan_workspace_lifecycle. Conversations are never deleted without an explicit sessions: delete plan. Reuse requestId for retries.",
    ],
  ] as const
).map(([name, description]) => ({ name, description, inputSchema: externalInputSchema(name) }));

/** Automation proposals also need task authority: every automation lifecycle plan is refused without it. */
const AUTOMATION_PROPOSAL_TOOLS: ReadonlySet<string> = new Set([
  AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCreate,
  AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationUpdate,
  AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCancel,
]);

const toolCapability = (name: string): AgentControlCapability | null => {
  switch (name) {
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.settingsSummary:
      return AGENT_CONTROL_CAPABILITIES.externalReadSettings;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.createWorktree:
      return AGENT_CONTROL_CAPABILITIES.externalCreateWorktree;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAllowedProjects:
      return AGENT_CONTROL_CAPABILITIES.externalListProjects;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.createTask:
      return AGENT_CONTROL_CAPABILITIES.externalCreateTask;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readTask:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitForTask:
      return AGENT_CONTROL_CAPABILITIES.externalReadTask;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAutomations:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readAutomation:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAutomationRuns:
      return AGENT_CONTROL_CAPABILITIES.externalReadAutomations;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCreate:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationUpdate:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCancel:
      return AGENT_CONTROL_CAPABILITIES.externalManageAutomations;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.recentActivity:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.orchestrationEvents:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.providerRuntimeEvents:
      return AGENT_CONTROL_CAPABILITIES.externalReadActivity;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.diagnosticsSummary:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.usageLimits:
      return AGENT_CONTROL_CAPABILITIES.externalReadDiagnostics;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listThreads:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThread:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.searchThreads:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitThreads:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.inspectThread:
      return AGENT_CONTROL_CAPABILITIES.externalReadThreads;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThreadDiff:
      return AGENT_CONTROL_CAPABILITIES.externalReadReviews;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThreadFile:
      return AGENT_CONTROL_CAPABILITIES.externalReadFiles;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readProject:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listWorkspaces:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readWorkspace:
      return AGENT_CONTROL_CAPABILITIES.externalReadWorkspaces;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.sendMessage:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.interruptThread:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.updateThread:
      return AGENT_CONTROL_CAPABILITIES.externalControlThreads;
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.planWorkspace:
    case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeWorkspace:
      return AGENT_CONTROL_CAPABILITIES.externalManageWorkspaces;
    default:
      return null;
  }
};

const isControlRequestTool = (name: string) =>
  name === AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readControlRequest ||
  name === AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitForControlRequest;

const isControlTool = (name: string) =>
  controlDescriptors.some((descriptor) => descriptor.name === name);

/** Control requests are only reachable by integrations that can create them. */
const canCreateRequests = (integration: AgentControlExternalIntegration) =>
  [
    AGENT_CONTROL_CAPABILITIES.externalCreateTask,
    AGENT_CONTROL_CAPABILITIES.externalManageAutomations,
    AGENT_CONTROL_CAPABILITIES.externalControlThreads,
    AGENT_CONTROL_CAPABILITIES.externalCreateWorktree,
    AGENT_CONTROL_CAPABILITIES.externalManageWorkspaces,
  ].some((capability) => integration.capabilities.includes(capability));

const providerSummary = (provider: ServerProvider): AgentControlMcpProviderInstanceSummary => {
  const support = agentControlSupportForDriver(provider.driver);
  const unavailableReason =
    provider.enabled && provider.status === "ready" && provider.availability !== "unavailable"
      ? null
      : "Provider instance is unavailable.";
  return {
    instanceId: provider.instanceId,
    driver: provider.driver,
    displayName: provider.displayName ?? null,
    enabled: provider.enabled,
    status: provider.status,
    availability: provider.availability ?? "available",
    models: provider.models
      .slice(0, AGENT_CONTROL_MCP_MODELS_PER_INSTANCE_MAX)
      .map((model) => ({ slug: model.slug, name: model.name })),
    agentControl: { ...support, available: unavailableReason === null, unavailableReason },
  };
};

export const externalDescriptorsFor = (integration: AgentControlExternalIntegration) =>
  [...descriptors, ...readDescriptors, ...controlDescriptors].filter((descriptor) => {
    if (isControlRequestTool(descriptor.name)) return canCreateRequests(integration);
    if (
      AUTOMATION_PROPOSAL_TOOLS.has(descriptor.name) &&
      !integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalCreateTask)
    )
      return false;
    const capability = toolCapability(descriptor.name);
    return capability === null || integration.capabilities.includes(capability);
  });

export const makeExternalMcpTools = (deps: {
  readonly integrations: AgentControlExternalIntegrationServiceShape;
  readonly tasks: AgentControlExternalTaskServiceShape;
  readonly projections: ProjectionSnapshotQueryShape;
  /** Wakes `ryco_wait_threads` when a waited thread settles. */
  readonly domainEvents: Pick<OrchestrationEngineShape, "subscribeDomainEvents">;
  readonly getEnvironment: Effect.Effect<{
    readonly label: string;
    readonly environmentId: string;
  }>;
  readonly getSettings: Effect.Effect<ServerSettings, Error>;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  /** Enabled CLIProxyAPI hubs as earlier reads cached them (`CliProxyService.cachedQuotas`). */
  readonly getCliProxyHubs?: Effect.Effect<ReadonlyArray<CliProxyCachedHub>, CliProxyHubError>;
  readonly validator?: AgentControlActionValidatorShape;
  readonly proposals?: Pick<AgentControlProposalServiceShape, "submit"> &
    Partial<Pick<AgentControlProposalServiceShape, "getProposal" | "findByRequest">>;
  readonly proposalEvents?: Pick<AgentControlProposalEventsShape, "subscribe">;
  readonly automations?: AgentControlAutomationShape;
  readonly diagnostics?: AgentControlDiagnosticsShape;
  readonly workspaces?: typeof AgentControlWorkspaces.Service;
  readonly diffs?: CheckpointDiffQueryShape;
  readonly files?: WorkspaceFileSystemShape;
  readonly workspaceAccess?: WorkspaceAccessPolicyShape;
}): ExternalMcpTools => {
  const names = new Set<string>(AGENT_CONTROL_EXTERNAL_MCP_TOOL_NAMES);
  // The shared decoders accept the private sessions' `node`; an integration never acts on a
  // linked node, so a call that names one is refused rather than run here.
  const decode = <S extends Schema.Top>(schema: S, args: unknown) =>
    typeof args === "object" && args !== null && "node" in args
      ? Effect.fail(new ToolFailure("node is not available to external integrations."))
      : Schema.decodeUnknownEffect(schema)(args ?? {});

  const toAutomationSummary = (automation: AgentControlAutomation, fullPrompt = false) => {
    const prompt = automation.definition.execution.prompt;
    const promptTruncated =
      !fullPrompt && prompt.length > AGENT_CONTROL_MCP_AUTOMATION_LIST_PROMPT_MAX_CHARS;
    return {
      automationId: automation.automationId,
      projectId: automation.projectId,
      providerInstanceId: automation.providerInstanceId,
      execution: {
        ...automation.definition.execution,
        prompt: promptTruncated
          ? prompt.slice(0, AGENT_CONTROL_MCP_AUTOMATION_LIST_PROMPT_MAX_CHARS)
          : prompt,
      },
      promptTruncated,
      schedule: automation.definition.schedule,
      revision: automation.revision,
      enabled: automation.enabled,
      cancelled: automation.cancelled,
      nextRunAt: automation.nextRunAt,
      createdAt: automation.createdAt,
      updatedAt: automation.updatedAt,
    };
  };

  const allowedProject = (integration: AgentControlExternalIntegration, projectId: ProjectId) =>
    integration.projectScope.kind === "all" ||
    integration.projectScope.projectIds.includes(projectId);

  const threadVisibility =
    (integration: AgentControlExternalIntegration): ThreadVisibility =>
    (thread) =>
      thread.temporary === undefined && allowedProject(integration, thread.projectId);

  /** Rate admission and capability first; project scope is checked per resolved thread. */
  const authorizeRead = (
    integrationId: AgentControlIntegrationId,
    name: string,
    requiredCapability: AgentControlCapability,
  ) => deps.integrations.authorizeTool({ integrationId, tool: name, requiredCapability });

  /** A project outside scope reads exactly like a missing project. */
  const requireAllowedProject = (
    integration: AgentControlExternalIntegration,
    projectId: ProjectId,
  ) =>
    Effect.gen(function* () {
      const project = allowedProject(integration, projectId)
        ? yield* deps.projections.getProjectShellById(projectId)
        : Option.none();
      if (Option.isNone(project)) return yield* failTool("Project not found.");
      return project.value;
    });

  const readTool = (integrationId: AgentControlIntegrationId, name: string, args: unknown) =>
    Effect.gen(function* () {
      const capability = toolCapability(name);
      if (capability === null) return yield* Effect.fail(new Error("Unknown external MCP tool"));
      const integration = yield* authorizeRead(integrationId, name, capability);
      const visible = threadVisibility(integration);
      switch (name) {
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listThreads: {
          const input = yield* decode(AgentControlMcpListThreadsInput, args);
          if (input.projectId !== undefined) {
            yield* requireAllowedProject(integration, input.projectId);
          }
          return yield* listThreadsPage(deps.projections, input, visible);
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThread:
          return yield* readThreadPage(
            deps.projections,
            yield* decode(AgentControlMcpReadThreadInput, args),
            visible,
          );
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.searchThreads: {
          const input = yield* decode(AgentControlSearchThreadsInput, args);
          const limit = input.limit ?? 20;
          if (input.threadId !== undefined) {
            const thread = yield* deps.projections.getThreadShellById(input.threadId);
            if (Option.isNone(thread) || !visible(thread.value)) {
              return yield* failTool("Thread not found.");
            }
          }
          if (input.projectId !== undefined) {
            yield* requireAllowedProject(integration, input.projectId);
          }
          const scoped =
            integration.projectScope.kind === "all" ||
            input.threadId !== undefined ||
            input.projectId !== undefined;
          if (scoped) {
            return sanitizeInspection(
              yield* deps.projections.searchThreadMessages({ ...input, limit }),
            );
          }
          // Selected scope without a narrower target: search each allowed
          // project, then merge newest-first like the unscoped query orders.
          const projects = yield* readProjectShells(deps.projections);
          const allowedProjects = projects.filter((project) =>
            allowedProject(integration, project.id),
          );
          const pages = yield* Effect.forEach(
            allowedProjects,
            (project) =>
              deps.projections.searchThreadMessages({ ...input, projectId: project.id, limit }),
            { concurrency: 4 },
          );
          return sanitizeInspection(
            pages
              .flat()
              .toSorted((a, b) =>
                a.timestamp === b.timestamp
                  ? b.messageId.localeCompare(a.messageId)
                  : b.timestamp.localeCompare(a.timestamp),
              )
              .slice(0, limit),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitThreads: {
          const input = yield* decode(AgentControlWaitThreadsInput, args);
          // Re-check the integration before every check. Revocation, rotation and a
          // narrowed scope publish an integration change, which wakes the wait at
          // once; expiry and a disabled policy end it at the next 5 s re-check.
          const access = Effect.suspend(() => deps.integrations.revalidate(integrationId)).pipe(
            Effect.flatMap((current) =>
              current.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalReadThreads)
                ? Effect.succeed(threadVisibility(current))
                : failTool("Thread access was revoked."),
            ),
          );
          return sanitizeInspection(
            yield* waitThreads(deps.projections, input, access, {
              domainEvents: deps.domainEvents,
              extra: [
                wakeOnSubscription(
                  deps.integrations.subscribeChanges,
                  (changed) => changed === integrationId,
                ),
              ],
            }),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.inspectThread: {
          const input = yield* decode(AgentControlInspectThreadInput, args);
          if (input.section === "terminals") return yield* failTool("Section unavailable.");
          if (
            input.section === "review" &&
            !integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalReadReviews)
          ) {
            return yield* failTool("Review access is not granted.");
          }
          return sanitizeInspection(
            yield* inspectThread({ projections: deps.projections }, input, visible),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThreadDiff:
          return sanitizeInspection(
            yield* readThreadDiff(
              { projections: deps.projections, ...(deps.diffs ? { diffs: deps.diffs } : {}) },
              yield* decode(AgentControlReadDiffInput, args),
              visible,
            ),
          );
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readThreadFile:
          return sanitizeInspection(
            yield* readThreadFile(
              {
                projections: deps.projections,
                ...(deps.files ? { files: deps.files } : {}),
                ...(deps.workspaceAccess ? { workspaceAccess: deps.workspaceAccess } : {}),
              },
              yield* decode(AgentControlReadThreadFileInput, args),
              visible,
            ),
          );
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readProject: {
          const input = yield* decode(AgentControlReadProjectInput, args);
          return sanitizeInspection(
            toProjectPreferences(yield* requireAllowedProject(integration, input.projectId)),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listWorkspaces: {
          if (deps.workspaces === undefined)
            return yield* failTool("Workspace service unavailable.");
          const input = yield* decode(AgentControlListWorkspacesInput, args);
          yield* requireAllowedProject(integration, input.projectId);
          return yield* deps.workspaces
            .list(input.projectId, null, input.after, input.limit)
            .pipe(Effect.mapError((error) => new ToolFailure(error.detail.slice(0, 500))));
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readWorkspace: {
          if (deps.workspaces === undefined)
            return yield* failTool("Workspace service unavailable.");
          const input = yield* decode(AgentControlReadWorkspaceInput, args);
          yield* requireAllowedProject(integration, input.projectId);
          return yield* deps.workspaces
            .read(input.projectId, input.workspaceId, null)
            .pipe(Effect.mapError((error) => new ToolFailure(error.detail.slice(0, 500))));
        }
        default:
          return yield* Effect.fail(new Error("Unknown external MCP tool"));
      }
    });

  const controlRequestTool = (
    integrationId: AgentControlIntegrationId,
    name: string,
    args: unknown,
  ) =>
    Effect.gen(function* () {
      const getProposal = deps.proposals?.getProposal;
      if (getProposal === undefined || deps.proposalEvents === undefined) {
        return yield* failTool("Control requests are unavailable.");
      }
      const integration = yield* deps.integrations.authorizeTool({ integrationId, tool: name });
      if (!canCreateRequests(integration)) return yield* failTool("Control request not found.");
      const visible = (proposal: AgentControlProposal) =>
        proposal.principal.kind === "external-integration" &&
        proposal.principal.integrationId === integrationId;
      if (name === AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readControlRequest) {
        const input = yield* decode(AgentControlMcpReadControlRequestInput, args);
        return yield* readControlRequestReceipt({ getProposal }, input.proposalId, visible);
      }
      const input = yield* decode(AgentControlMcpWaitForControlRequestInput, args);
      return yield* waitForControlRequestReceipt({
        proposals: { getProposal },
        proposalEvents: deps.proposalEvents,
        proposalId: input.proposalId,
        waitFor: input.waitFor,
        timeoutMs: input.timeoutMs,
        visible,
      });
    });

  const findAutomation = (
    integration: AgentControlExternalIntegration,
    automationId: AgentControlAutomation["automationId"],
  ) =>
    Effect.gen(function* () {
      if (deps.automations === undefined) return yield* Effect.fail(new Error("Unavailable"));
      for (const project of yield* readProjectShells(deps.projections)) {
        if (!allowedProject(integration, project.id)) continue;
        const found = yield* Effect.option(
          deps.automations.get(automationId, { projectId: project.id }),
        );
        if (found._tag === "Some") return found.value;
      }
      return yield* Effect.fail(new Error("Unavailable"));
    });

  /**
   * Submit an immutable proposal. External principals never qualify for
   * routine authorization, so every plan waits for a Ryco user's approval.
   * Validation details are presentation-safe and surface to the caller.
   */
  const submitExternal = (
    integration: AgentControlExternalIntegration,
    requestId: Parameters<AgentControlProposalServiceShape["submit"]>[0]["requestId"],
    plan: AgentControlActionPlan,
  ) =>
    Effect.gen(function* () {
      if (deps.validator === undefined || deps.proposals === undefined) {
        return yield* failTool("Control request creation is unavailable.");
      }
      // A retry after the target changed (for example once executed) must
      // recover the original receipt instead of failing revalidation.
      if (deps.proposals.findByRequest !== undefined) {
        const existing = yield* deps.proposals.findByRequest(
          { kind: "external-integration", integrationId: integration.integrationId },
          requestId,
        );
        if (Option.isSome(existing)) {
          if (existing.value.planDigest !== computeAgentControlPlanDigest(plan)) {
            return yield* failTool("Request ID was already used with a different plan.");
          }
          return Schema.encodeSync(AgentControlMcpMutationResult)({
            receipt: toAgentControlProposalReceipt(existing.value),
            replayed: true,
          });
        }
      }
      const principal = yield* deps.validator.validateExternalSubmission({ integration, plan });
      const now = new Date();
      const submitted = yield* deps.proposals.submit({
        principal,
        requestId,
        plan,
        riskTags: agentControlRiskTagsForPlan(plan),
        promptSummary: agentControlPromptSummaryForPlan(plan),
        now: now.toISOString(),
        expiresAt: new Date(now.getTime() + AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS).toISOString(),
      });
      return Schema.encodeSync(AgentControlMcpMutationResult)({
        receipt: toAgentControlProposalReceipt(submitted.proposal),
        replayed: submitted.replayed,
      });
    }).pipe(
      Effect.mapError((error) => {
        switch (error._tag) {
          case "AgentControlPlanValidationError":
            return new ToolFailure(error.detail.slice(0, 500));
          case "AgentControlDuplicateRequestError":
            return new ToolFailure("Request ID was already used with a different plan.");
          default:
            return error;
        }
      }),
    );

  const controlTool = (integrationId: AgentControlIntegrationId, name: string, args: unknown) =>
    Effect.gen(function* () {
      const capability = toolCapability(name);
      if (capability === null) return yield* Effect.fail(new Error("Unknown external MCP tool"));
      const integration = yield* deps.integrations.authorizeTool({
        integrationId,
        tool: name,
        requiredCapability: capability,
      });
      switch (name) {
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.sendMessage: {
          const input = yield* decode(AgentControlMcpSendMessageInput, args);
          return yield* submitExternal(integration, input.requestId, sendMessagePlan(input));
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.interruptThread: {
          const input = yield* decode(AgentControlMcpInterruptThreadInput, args);
          return yield* submitExternal(integration, input.requestId, interruptThreadPlan(input));
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.updateThread: {
          const input = yield* decode(AgentControlMcpUpdateThreadInput, args);
          return yield* submitExternal(integration, input.requestId, updateThreadPlan(input));
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.planWorkspace: {
          if (deps.workspaces === undefined)
            return yield* failTool("Workspace service unavailable.");
          const input = yield* decode(AgentControlPlanWorkspaceInput, args);
          yield* requireAllowedProject(integration, input.projectId);
          return yield* planWorkspaceLifecycle(deps.workspaces, input, null).pipe(
            Effect.mapError((error) => new ToolFailure(error.detail.slice(0, 500))),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeWorkspace: {
          const input = yield* decode(AgentControlProposeWorkspaceInput, args);
          yield* requireAllowedProject(integration, input.plan.projectId);
          return yield* submitExternal(integration, input.requestId, input.plan);
        }
        default:
          return yield* Effect.fail(new Error("Unknown external MCP tool"));
      }
    });

  const execute = (integrationId: AgentControlIntegrationId, name: string, args: unknown) =>
    Effect.gen(function* () {
      switch (name) {
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.overview: {
          const integration = yield* deps.integrations.authorizeTool({ integrationId, tool: name });
          const environment = yield* deps.getEnvironment;
          return Schema.encodeSync(AgentControlExternalOverviewResult)({
            machine: environment.label,
            environmentId: environment.environmentId,
            integrationId,
            displayName: integration.displayName,
            clientKind: integration.clientKind,
            notice:
              "Every request from this integration, including tasks, thread control, and workspace changes, waits for explicit approval by a Ryco user before anything changes.",
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.capabilities: {
          const integration = yield* deps.integrations.authorizeTool({ integrationId, tool: name });
          const providers = yield* deps.getProviders;
          return Schema.encodeSync(AgentControlExternalCapabilitiesResult)({
            tools: externalDescriptorsFor(integration).map((descriptor) => descriptor.name),
            grantedCapabilities: integration.capabilities,
            projectScope: integration.projectScope,
            rateLimitPerMinute: integration.rateLimitPerMinute,
            activeTaskLimit: integration.activeTaskLimit,
            activeTaskCount: integration.activeTaskCount,
            providerInstances: providers.map(providerSummary),
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.settingsSummary: {
          yield* authorizeRead(
            integrationId,
            name,
            AGENT_CONTROL_CAPABILITIES.externalReadSettings,
          );
          yield* decode(Schema.Struct({}), args);
          const settings = yield* deps.getSettings;
          // Even MCP command lines and URLs can carry secrets. Only return enums and booleans.
          return {
            redacted: true,
            responseStreamingMode: settings.responseStreamingMode,
            enableProviderUpdateChecks: settings.enableProviderUpdateChecks,
            automaticUpdates: settings.automaticUpdates,
            runSetupScript: settings.runSetupScript,
            worktreeSubmodules: settings.worktreeSubmodules,
            worktreeDependencyReuse: settings.worktreeDependencyReuse,
            worktreeBranchChangeTypes: settings.worktreeBranchChangeTypes,
          };
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.createWorktree: {
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalCreateWorktree,
          });
          const input = yield* decode(AgentControlExternalCreateWorktreeInput, args);
          const project = yield* requireAllowedProject(integration, input.projectId);
          return yield* submitExternal(integration, input.requestId, {
            kind: "createWorktree",
            projectId: input.projectId,
            workspaceRoot: project.workspaceRoot,
            branch: input.branch,
            baseRef: input.baseRef ?? "HEAD",
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAllowedProjects: {
          const input = yield* decode(AgentControlMcpListProjectsInput, args);
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalListProjects,
          });
          const projects = yield* readProjectShells(deps.projections);
          const allowed = projects.filter(
            (project) =>
              integration.projectScope.kind === "all" ||
              integration.projectScope.projectIds.includes(project.id),
          );
          const page = paginate({
            kind: "projects",
            rows: allowed,
            order: (project) => ({ createdAt: project.createdAt, id: project.id }),
            limit: Math.min(Math.max(1, input.limit ?? 20), 50),
            cursor: input.cursor,
          });
          if (page === null) return yield* failTool("Invalid cursor.");
          return Schema.encodeSync(AgentControlMcpListProjectsResult)({
            projects: page.items.map((project) => ({
              projectId: project.id,
              kind: projectKindOf(project),
              title: project.title,
              createdAt: project.createdAt,
              updatedAt: project.updatedAt,
            })),
            nextCursor: page.nextCursor,
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAutomations: {
          if (deps.automations === undefined) return yield* Effect.fail(new Error("Unavailable"));
          const input = yield* decode(AgentControlMcpListAutomationsInput, args);
          if (input.projectId === undefined)
            return yield* Effect.fail(new Error("Project required"));
          yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalReadAutomations,
            projectId: input.projectId,
          });
          const automations = yield* deps.automations.list({
            projectId: input.projectId,
            includeDisabled: input.includeDisabled ?? false,
            limit: Math.min(input.limit ?? 20, 50),
          });
          return Schema.encodeSync(AgentControlMcpListAutomationsResult)({
            automations: automations.map((automation) => toAutomationSummary(automation)),
            limits: {
              maxActivePerProject: AGENT_CONTROL_AUTOMATION_MAX_ACTIVE_PER_PROJECT,
              minIntervalMs: AGENT_CONTROL_AUTOMATION_MIN_INTERVAL_MS,
              maxHorizonMs: AGENT_CONTROL_AUTOMATION_MAX_HORIZON_MS,
              runHistoryMax: AGENT_CONTROL_AUTOMATION_RUN_HISTORY_MAX,
            },
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readAutomation: {
          const input = yield* decode(AgentControlMcpReadAutomationInput, args);
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalReadAutomations,
          });
          const automation = yield* findAutomation(integration, input.automationId);
          return Schema.encodeSync(AgentControlMcpReadAutomationResult)({
            automation: toAutomationSummary(automation, true),
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.listAutomationRuns: {
          if (deps.automations === undefined) return yield* Effect.fail(new Error("Unavailable"));
          const input = yield* decode(AgentControlMcpListAutomationRunsInput, args);
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalReadAutomations,
          });
          const automation = yield* findAutomation(integration, input.automationId);
          const runs = yield* deps.automations.listRuns(input.automationId, {
            projectId: automation.projectId,
            providerInstanceId: automation.providerInstanceId,
            limit: Math.min(input.limit ?? 20, AGENT_CONTROL_AUTOMATION_RUN_HISTORY_MAX),
          });
          return Schema.encodeSync(AgentControlMcpListAutomationRunsResult)({
            runs,
            historyLimit: AGENT_CONTROL_AUTOMATION_RUN_HISTORY_MAX,
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCreate: {
          const input = yield* decode(AgentControlMcpProposeAutomationCreateInput, args);
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalManageAutomations,
            projectId: input.projectId,
          });
          if (!integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalCreateTask)) {
            return yield* Effect.fail(new Error("Task capability required"));
          }
          const automationId = AgentControlAutomationId.make(
            `automation-${createHash("sha256")
              .update(`${integrationId}:${input.requestId}`)
              .digest("hex")
              .slice(0, 32)}`,
          );
          return yield* submitExternal(integration, input.requestId, {
            kind: "createAutomation",
            automationId,
            definition: automationDefinitionFromCreateInput(input),
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationUpdate: {
          const input = yield* decode(AgentControlMcpProposeAutomationUpdateInput, args);
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalManageAutomations,
          });
          if (!integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalCreateTask)) {
            return yield* Effect.fail(new Error("Task capability required"));
          }
          const current = yield* findAutomation(integration, input.automationId);
          if (current.revision !== input.expectedRevision) {
            return yield* Effect.fail(new Error("Revision changed"));
          }
          return yield* submitExternal(integration, input.requestId, {
            kind: "updateAutomation",
            automationId: current.automationId,
            before: {
              revision: current.revision,
              definition: current.definition,
              cancelled: current.cancelled,
              updatedAt: current.updatedAt,
            },
            after: automationDefinitionAfterUpdateInput(current, input),
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.proposeAutomationCancel: {
          const input = yield* decode(AgentControlMcpProposeAutomationCancelInput, args);
          const integration = yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalManageAutomations,
          });
          if (!integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalCreateTask)) {
            return yield* Effect.fail(new Error("Task capability required"));
          }
          const current = yield* findAutomation(integration, input.automationId);
          if (current.revision !== input.expectedRevision) {
            return yield* Effect.fail(new Error("Revision changed"));
          }
          return yield* submitExternal(integration, input.requestId, {
            kind: "cancelAutomation",
            automationId: current.automationId,
            expected: {
              revision: current.revision,
              definition: current.definition,
              cancelled: current.cancelled,
              updatedAt: current.updatedAt,
            },
          });
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.recentActivity:
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.orchestrationEvents:
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.providerRuntimeEvents: {
          if (deps.diagnostics === undefined) return yield* Effect.fail(new Error("Unavailable"));
          const input = yield* decode(AgentControlMcpOperationalReadInput, args);
          if (input.projectId === undefined || input.providerInstanceId === undefined) {
            return yield* Effect.fail(new Error("Project and provider required"));
          }
          yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalReadActivity,
            projectId: input.projectId,
          });
          const scope = {
            projectId: input.projectId,
            providerInstanceId: input.providerInstanceId,
          };
          if (name === AGENT_CONTROL_EXTERNAL_MCP_TOOLS.recentActivity) {
            return Schema.encodeSync(AgentControlMcpRecentActivityResult)(
              yield* deps.diagnostics.recentActivity(scope, input),
            );
          }
          if (name === AGENT_CONTROL_EXTERNAL_MCP_TOOLS.orchestrationEvents) {
            return Schema.encodeSync(AgentControlMcpOrchestrationEventsResult)(
              yield* deps.diagnostics.orchestrationEvents(scope, input),
            );
          }
          return Schema.encodeSync(AgentControlMcpProviderRuntimeEventsResult)(
            yield* deps.diagnostics.providerRuntimeEvents(scope, input),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.diagnosticsSummary: {
          if (deps.diagnostics === undefined) return yield* Effect.fail(new Error("Unavailable"));
          const input = yield* decode(AgentControlMcpDiagnosticsSummaryInput, args);
          if (input.projectId === undefined || input.providerInstanceId === undefined) {
            return yield* Effect.fail(new Error("Project and provider required"));
          }
          yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalReadDiagnostics,
            projectId: input.projectId,
          });
          return Schema.encodeSync(AgentControlMcpDiagnosticsSummaryResult)(
            yield* deps.diagnostics.summary({
              projectId: input.projectId,
              providerInstanceId: input.providerInstanceId,
            }),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.usageLimits: {
          const input = yield* decode(AgentControlMcpUsageLimitsInput, args);
          // Node-wide like the provider list of `ryco_capabilities`: limits belong to no project.
          yield* deps.integrations.authorizeTool({
            integrationId,
            tool: name,
            requiredCapability: AGENT_CONTROL_CAPABILITIES.externalReadDiagnostics,
          });
          return Schema.encodeSync(AgentControlMcpUsageLimitsResult)(
            agentControlUsageLimits({
              providers: yield* deps.getProviders,
              hubs: yield* deps.getCliProxyHubs ?? Effect.succeed([]),
              instanceId: input.instanceId,
              nowMs: yield* Clock.currentTimeMillis,
              max: AGENT_CONTROL_MCP_USAGE_LIMITS_MAX,
            }),
          );
        }
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.createTask:
          return yield* deps.tasks.create({
            integrationId,
            request: yield* decode(AgentControlExternalCreateTaskInput, args),
          });
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readTask:
          return yield* deps.tasks.read({
            integrationId,
            taskId: (yield* decode(AgentControlExternalTaskIdInput, args)).taskId,
          });
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitForTask:
          return yield* deps.tasks.wait({
            integrationId,
            request: yield* decode(AgentControlExternalWaitForTaskInput, args),
          });
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.readControlRequest:
        case AGENT_CONTROL_EXTERNAL_MCP_TOOLS.waitForControlRequest:
          return yield* controlRequestTool(integrationId, name, args);
        default:
          return isControlTool(name)
            ? yield* controlTool(integrationId, name, args)
            : yield* readTool(integrationId, name, args);
      }
    });

  const callTool: ExternalMcpTools["callTool"] = (integrationId, name, args) =>
    execute(integrationId, name, args).pipe(
      Effect.map((value) => ({
        content: [{ type: "text" as const, text: JSON.stringify(value) }],
        structuredContent: value,
      })),
      // Tool failures carry presentation-safe reasons; everything else,
      // including authorization, collapses to one indistinguishable refusal.
      Effect.catch((error) =>
        Effect.succeed({
          content: [
            {
              type: "text" as const,
              text:
                error instanceof ToolFailure
                  ? error.reason
                  : "External Agent Control request was refused.",
            },
          ],
          isError: true,
        }),
      ),
      Effect.catchDefect(() =>
        Effect.succeed({
          content: [{ type: "text" as const, text: "External Agent Control request failed." }],
          isError: true,
        }),
      ),
    );

  return { descriptorsFor: externalDescriptorsFor, hasTool: (name) => names.has(name), callTool };
};
