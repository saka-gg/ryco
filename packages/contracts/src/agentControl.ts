/**
 * Agent Control contracts.
 *
 * Schema-only definitions for the Agent Control control plane: principals,
 * capabilities, immutable action plans, approval proposals, and durable
 * execution operations. Agents never receive ambient write access — every
 * mutation is first captured as an immutable `AgentControlProposal`. Routine private-session
 * actions may be authorized by policy; other actions require user approval. Only the executor moves an accepted
 * proposal into execution.
 *
 * Extension rules
 * ---------------
 * These schemas are designed for additive extension:
 *
 *   - `AgentControlActionPlan` is a closed union discriminated by `kind`.
 *     New action kinds are added as new union members; previously persisted
 *     plans keep decoding unchanged. On the wire, clients decode proposals
 *     through `AgentControlPlanView`, which turns a kind they do not know into
 *     `unsupported`; kinds outside `AGENT_CONTROL_LEGACY_PLAN_KINDS` go only to
 *     clients that ask for that view.
 *   - Capabilities, risk tags, and error codes are open branded slugs (the
 *     same forward-compatibility posture as `ProviderDriverKind`): payloads
 *     persisted by a newer build must decode on this build. Authorization is
 *     the runtime's job and fails closed on capabilities it does not grant.
 *   - Target selection always uses `ProviderInstanceId` + `ModelSelection`.
 *     A static provider-kind targeting API would lose configured provider
 *     instances and is deliberately not part of this contract.
 *
 * @module agentControl
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Struct from "effect/Struct";
import { AgentMcpServerConfig, AgentMcpServerName } from "./agentTools.ts";
import {
  CommandId,
  EnvironmentId,
  MessageId,
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  RuntimeSessionId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
  UuidV4,
  rejectExcessProperties,
} from "./baseSchemas.ts";
import {
  GitBranchName,
  PortableProjectId,
  ProjectCopyAbsolutePath,
  ProjectCopyDestinationPath,
  ProjectCopyDirectoryName,
  ProjectCopyRemoteUrl,
  ProjectImportId,
  ProjectImportSetup,
} from "./projectCopyPrimitives.ts";
import {
  ModelSelection,
  AgentTokenMode,
  ProviderInteractionMode,
  ProjectCustomSystemPrompt,
  ProjectScript,
  OrchestrationSessionStatus,
  ProjectMetadataDir,
  RuntimeMode,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  MAX_FOLLOW_UP_QUEUE_ENTRIES,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "./orchestration.ts";
import { HubAppCommandLine } from "./hubAppCommandLine.ts";
import { HubAppBrand, HubAppConnectionId } from "./hubAppPrimitives.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { McpServerName, McpWorkspaceId } from "./mcp.ts";
import { ThreadEnvMode } from "./settings.ts";
import { WorktreeId } from "./worktree.ts";
import { NodeLinkAgentWrites, NodeLinkId } from "./nodeLinks.ts";
import {
  DeviceBootSource,
  DeviceBundleId,
  DeviceHardwareButton,
  DeviceRuntimeState,
  DeviceUdid,
  DEVICE_SWIPE_DURATION_MAX_MS,
  DEVICE_SWIPE_DURATION_MIN_MS,
} from "./device.ts";
import { LocalTaskId, LocalTaskTitle } from "./localTasks.ts";
import { TerminalId } from "./terminal.ts";

// ── Identifiers ───────────────────────────────────────────────────────

export const AgentControlProposalId = TrimmedNonEmptyString.pipe(
  Schema.brand("AgentControlProposalId"),
);
export type AgentControlProposalId = typeof AgentControlProposalId.Type;

export const AgentControlOperationId = TrimmedNonEmptyString.pipe(
  Schema.brand("AgentControlOperationId"),
);
export type AgentControlOperationId = typeof AgentControlOperationId.Type;

export const AgentControlIntegrationId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("AgentControlIntegrationId"),
);
export type AgentControlIntegrationId = typeof AgentControlIntegrationId.Type;

export const AgentControlExternalTaskId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("AgentControlExternalTaskId"),
);
export type AgentControlExternalTaskId = typeof AgentControlExternalTaskId.Type;

export const AgentControlMcpInstallationId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
).pipe(Schema.brand("AgentControlMcpInstallationId"));
export type AgentControlMcpInstallationId = typeof AgentControlMcpInstallationId.Type;

export const AgentControlAutomationId = TrimmedNonEmptyString.check(Schema.isMaxLength(128)).pipe(
  Schema.brand("AgentControlAutomationId"),
);
export type AgentControlAutomationId = typeof AgentControlAutomationId.Type;

export const AgentControlAutomationRunId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
).pipe(Schema.brand("AgentControlAutomationRunId"));
export type AgentControlAutomationRunId = typeof AgentControlAutomationRunId.Type;

/**
 * Caller-chosen idempotency key. Unique within one principal's request-id
 * scope: retrying an identical plan under the same id must return the
 * original proposal, and reusing an id with a different plan must fail.
 */
export const AGENT_CONTROL_REQUEST_ID_MAX_CHARS = 128;
export const AgentControlRequestId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_REQUEST_ID_MAX_CHARS),
).pipe(Schema.brand("AgentControlRequestId"));
export type AgentControlRequestId = typeof AgentControlRequestId.Type;

// ── Principals ────────────────────────────────────────────────────────

/**
 * An agent already running inside a Ryco thread. Its credential is
 * per-provider-runtime, in-memory, thread-bound, and revoked on runtime
 * teardown — none of that credential material appears in this contract.
 */
/** Audit-safe target thread state captured at submission and used to reject stale approved plans. */
export const AgentControlTargetThreadSnapshot = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  runtimeMode: RuntimeMode,
  envMode: ThreadEnvMode,
  archived: Schema.Boolean,
  activeTurnId: Schema.NullOr(TurnId),
});
export type AgentControlTargetThreadSnapshot = typeof AgentControlTargetThreadSnapshot.Type;

export const AgentControlProviderSessionPrincipal = Schema.Struct({
  kind: Schema.Literal("provider-session"),
  threadId: ThreadId,
  providerInstanceId: ProviderInstanceId,
  /** Runtime epoch of the session that issued the request, when known. */
  runtimeSessionId: Schema.optional(RuntimeSessionId),
  /** The exact running turn the request was bound to, when known. */
  turnId: Schema.optional(TurnId),
  /** Immutable caller privilege/scope evidence captured when the proposal is created. */
  originProjectId: Schema.optional(ProjectId),
  /** A further hop from a chat that received linked work always needs a person. */
  linkedOrigin: Schema.optional(Schema.Literal(true)),
  originRuntimeMode: Schema.optional(RuntimeMode),
  originEnvMode: Schema.optional(ThreadEnvMode),
  /** Audit-safe target state used to reject stale approved plans. */
  targetSnapshots: Schema.optional(Schema.Array(AgentControlTargetThreadSnapshot)),
});
export type AgentControlProviderSessionPrincipal = typeof AgentControlProviderSessionPrincipal.Type;

/**
 * A separately paired local MCP client. It has no caller thread, so its
 * privilege evidence is the integration's grant ceiling at submission.
 */
export const AgentControlExternalIntegrationPrincipal = Schema.Struct({
  kind: Schema.Literal("external-integration"),
  integrationId: AgentControlIntegrationId,
  label: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  /**
   * Immutable execution-policy evidence captured when the proposal is created:
   * the task's own policy for created threads, or the integration's runtime
   * and checkout ceiling for thread control.
   */
  projectId: Schema.optional(ProjectId),
  runtimeMode: Schema.optional(RuntimeMode),
  envMode: Schema.optional(ThreadEnvMode),
  /** Audit-safe target state for thread control, used to reject stale approved plans. */
  targetSnapshots: Schema.optional(Schema.Array(AgentControlTargetThreadSnapshot)),
  /** A connected app (`docs/hub-apps.md`): the Hub's id for it. */
  hubConnectionId: Schema.optionalKey(HubAppConnectionId),
  /** The connected app's brand, for its logo beside what it did. */
  hubAppBrand: Schema.optionalKey(HubAppBrand),
  /**
   * The app and the node both let this routine change run without asking when it was requested.
   * Checked again at execution, so lowering either one stops it.
   */
  routine: Schema.optionalKey(Schema.Literal(true)),
});
export type AgentControlExternalIntegrationPrincipal =
  typeof AgentControlExternalIntegrationPrincipal.Type;

/** Owner-authored automation only; never accepted from an MCP principal. */
export const AgentControlAutomationOwnerPrincipal = Schema.Struct({
  kind: Schema.Literal("automation-owner"),
  projectId: ProjectId,
  runtimeMode: RuntimeMode,
  envMode: ThreadEnvMode,
});

export const AgentControlPrincipal = Schema.Union([
  AgentControlAutomationOwnerPrincipal,
  AgentControlProviderSessionPrincipal,
  AgentControlExternalIntegrationPrincipal,
]);
export type AgentControlPrincipal = typeof AgentControlPrincipal.Type;

// ── Capabilities ──────────────────────────────────────────────────────

const AGENT_CONTROL_SLUG_MAX_CHARS = 64;
const agentControlSlug = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_SLUG_MAX_CHARS),
  Schema.isPattern(/^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)*$/),
);

/**
 * Open branded capability slug. Grants persisted by a newer build must
 * decode here; the policy layer only ever authorizes capabilities it
 * knows and grants, so unknown slugs fail closed at evaluation time.
 */
export const AgentControlCapability = agentControlSlug.pipe(Schema.brand("AgentControlCapability"));
export type AgentControlCapability = typeof AgentControlCapability.Type;

export const AGENT_CONTROL_CAPABILITIES = {
  read: AgentControlCapability.make("read"),
  attachFile: AgentControlCapability.make("files.attach"),
  /** Preview HTML pages in Ryco's headless browser and show them inline in the caller's thread. */
  renderHtml: AgentControlCapability.make("html.render"),
  createThreads: AgentControlCapability.make("threads.create"),
  sendMessage: AgentControlCapability.make("threads.send-message"),
  interruptThread: AgentControlCapability.make("threads.interrupt"),
  updateThread: AgentControlCapability.make("threads.update"),
  createProject: AgentControlCapability.make("projects.create"),
  updateProject: AgentControlCapability.make("projects.update"),
  removeProject: AgentControlCapability.make("projects.remove"),
  manageWorkspaces: AgentControlCapability.make("workspaces.manage"),
  readSettings: AgentControlCapability.make("settings.read"),
  changeSettings: AgentControlCapability.make("settings.change"),
  readAutomations: AgentControlCapability.make("automations.read"),
  manageAutomations: AgentControlCapability.make("automations.manage"),
  readActivity: AgentControlCapability.make("activity.read"),
  readDiagnostics: AgentControlCapability.make("diagnostics.read"),
  readDevices: AgentControlCapability.make("devices.read"),
  readDeviceContent: AgentControlCapability.make("devices.content.read"),
  controlDevices: AgentControlCapability.make("devices.control"),
  controlComputer: AgentControlCapability.make("computer.control"),
  controlBrowser: AgentControlCapability.make("browser.control"),
  /**
   * Use the caller's own thread's terminals through `ryco_terminal`: run commands, read, type;
   * terminals the user opened need a per-task consent.
   */
  controlTerminals: AgentControlCapability.make("terminals.control"),
  /** Read the node's Tasks (the user's to-do list, not delegated runs). */
  readLocalTasks: AgentControlCapability.make("local-tasks.read"),
  /** Create, edit, complete, delete (with approval) Tasks and start their chats. */
  manageLocalTasks: AgentControlCapability.make("local-tasks.manage"),
  /** Start or stop the server's pull request watch that wakes a chat with news. */
  watchPullRequests: AgentControlCapability.make("pull-requests.watch"),
  /**
   * Read the pull requests of the caller's own chat (details, reviews, failing CI logs) and
   * propose replies, updates, check re-runs and merges, each of which waits for the user.
   */
  managePullRequests: AgentControlCapability.make("pull-requests.manage"),
  /** Start, list and stop command watches on the caller's own chat (`ryco_watch_command`). */
  watchCommands: AgentControlCapability.make("commands.watch"),
  /**
   * Ask the user for a secret through a private card (`ryco_request_secret`); the node writes the
   * answer into a Git-ignored dotenv file of the caller's own checkout.
   */
  requestSecrets: AgentControlCapability.make("secrets.request"),
  /** Clone a repository into a folder on this node and register it as a project. */
  importProject: AgentControlCapability.make("projects.import"),
  /** Copy a project or repository to another node, run by the approving client. */
  copyProjectToNode: AgentControlCapability.make("projects.copy"),
  /** Read the node directory owner clients publish, and threads on linked nodes. */
  readNodes: AgentControlCapability.make("nodes.read"),
  /**
   * Create, message and interrupt threads on a linked node, over the link the owner created
   * (each write also needs its own thread grant). `ask` links wait for the user's approval.
   */
  controlNodes: AgentControlCapability.make("nodes.control"),
  externalListProjects: AgentControlCapability.make("external.projects.list"),
  externalCreateTask: AgentControlCapability.make("external.tasks.create"),
  externalReadTask: AgentControlCapability.make("external.tasks.read"),
  externalSharedCheckout: AgentControlCapability.make("external.checkout.shared"),
  externalFullAccess: AgentControlCapability.make("external.runtime.full-access"),
  externalReadAutomations: AgentControlCapability.make("external.automations.read"),
  externalManageAutomations: AgentControlCapability.make("external.automations.manage"),
  externalReadActivity: AgentControlCapability.make("external.activity.read"),
  externalReadDiagnostics: AgentControlCapability.make("external.diagnostics.read"),
  externalReadThreads: AgentControlCapability.make("external.threads.read"),
  externalReadReviews: AgentControlCapability.make("external.reviews.read"),
  externalReadFiles: AgentControlCapability.make("external.files.read"),
  externalReadWorkspaces: AgentControlCapability.make("external.workspaces.read"),
  externalControlThreads: AgentControlCapability.make("external.threads.control"),
  externalReadSettings: AgentControlCapability.make("external.settings.read"),
  externalCreateWorktree: AgentControlCapability.make("external.worktrees.create"),
  externalManageWorkspaces: AgentControlCapability.make("external.workspaces.manage"),
  /**
   * Connected apps only (`docs/hub-apps.md`); a standalone integration is never granted these. The
   * runtime ceilings between `approval-required` and `externalFullAccess`, projects, and routine
   * changes that run without a proposal waiting for a person.
   */
  externalAutoAcceptEdits: AgentControlCapability.make("external.runtime.auto-accept-edits"),
  externalAutoRuntime: AgentControlCapability.make("external.runtime.auto"),
  externalManageProjects: AgentControlCapability.make("external.projects.manage"),
  /** A connected app only: remove follow-ups it did not queue itself. */
  externalManageQueue: AgentControlCapability.make("external.queue.manage"),
  /** A connected app only: run a command in a thread's folder. */
  externalRunCommands: AgentControlCapability.make("external.commands.run"),
  /** With it and `external.routine`, such a command runs without a person approving it. */
  externalRoutineCommands: AgentControlCapability.make("external.commands.routine"),
  externalRoutine: AgentControlCapability.make("external.routine"),
} as const;

// ── Action plans ──────────────────────────────────────────────────────

export const AgentControlActionKind = Schema.Literals([
  "createThreads",
  "sendMessage",
  "interruptThread",
  "updateThread",
  "linkedQueueChange",
  "removeQueuedMessages",
  "runCommand",
  "createProject",
  "updateProject",
  "removeProject",
  "createWorktree",
  "workspaceLifecycle",
  "changeSettings",
  "createAutomation",
  "updateAutomation",
  "cancelAutomation",
  "automationRun",
  "deviceBoot",
  "deviceAttach",
  "deviceDetach",
  "deviceInstall",
  "deviceLaunch",
  "deviceOpenUrl",
  "deviceTap",
  "deviceSwipe",
  "devicePressButton",
  "deviceStartRecording",
  "deviceStopRecording",
  "deviceShutdown",
  "deviceControlConsent",
  "deleteLocalTask",
  "pullRequestWatch",
  "worktreeHandoff",
  "importProject",
  "copyProjectToNode",
  "terminalControlConsent",
  "pullRequestAction",
]);
export type AgentControlActionKind = typeof AgentControlActionKind.Type;

/**
 * The plan kinds every client built before `importProject` and
 * `copyProjectToNode` can decode: the 29 kinds released clients know, frozen
 * here. Proposals of any other kind, including every kind added later, reach
 * only subscribers that ask for the tolerant plan view (`planView: "tolerant"`).
 */
export const AGENT_CONTROL_LEGACY_PLAN_KINDS = [
  "createThreads",
  "sendMessage",
  "interruptThread",
  "updateThread",
  "createProject",
  "updateProject",
  "removeProject",
  "workspaceLifecycle",
  "changeSettings",
  "createAutomation",
  "updateAutomation",
  "cancelAutomation",
  "automationRun",
  "deviceBoot",
  "deviceAttach",
  "deviceDetach",
  "deviceInstall",
  "deviceLaunch",
  "deviceOpenUrl",
  "deviceTap",
  "deviceSwipe",
  "devicePressButton",
  "deviceStartRecording",
  "deviceStopRecording",
  "deviceShutdown",
  "deviceControlConsent",
  "deleteLocalTask",
  "pullRequestWatch",
  "worktreeHandoff",
] as const satisfies ReadonlyArray<AgentControlActionKind>;
export type AgentControlLegacyPlanKind = (typeof AGENT_CONTROL_LEGACY_PLAN_KINDS)[number];

/**
 * Executed by the owner client that approves them (`acceptProposal` with
 * `executeOnClient`), which reports the outcome back; never by the node's executor.
 */
export const AGENT_CONTROL_CLIENT_EXECUTED_PLAN_KINDS = [
  "copyProjectToNode",
] as const satisfies ReadonlyArray<AgentControlActionKind>;
export type AgentControlClientExecutedPlanKind =
  (typeof AGENT_CONTROL_CLIENT_EXECUTED_PLAN_KINDS)[number];

export const AGENT_CONTROL_DEVICE_ACTION_KINDS = [
  "deviceBoot",
  "deviceAttach",
  "deviceDetach",
  "deviceInstall",
  "deviceLaunch",
  "deviceOpenUrl",
  "deviceTap",
  "deviceSwipe",
  "devicePressButton",
  "deviceStartRecording",
  "deviceStopRecording",
  "deviceShutdown",
] as const satisfies ReadonlyArray<AgentControlActionKind>;
export type AgentControlDeviceActionKind = (typeof AGENT_CONTROL_DEVICE_ACTION_KINDS)[number];

/** Required capability per mutation action kind. */
export const AGENT_CONTROL_ACTION_CAPABILITIES: Record<
  AgentControlActionKind,
  AgentControlCapability
> = {
  createThreads: AGENT_CONTROL_CAPABILITIES.createThreads,
  sendMessage: AGENT_CONTROL_CAPABILITIES.sendMessage,
  interruptThread: AGENT_CONTROL_CAPABILITIES.interruptThread,
  updateThread: AGENT_CONTROL_CAPABILITIES.updateThread,
  linkedQueueChange: AGENT_CONTROL_CAPABILITIES.sendMessage,
  removeQueuedMessages: AGENT_CONTROL_CAPABILITIES.sendMessage,
  runCommand: AGENT_CONTROL_CAPABILITIES.controlTerminals,
  createProject: AGENT_CONTROL_CAPABILITIES.createProject,
  updateProject: AGENT_CONTROL_CAPABILITIES.updateProject,
  removeProject: AGENT_CONTROL_CAPABILITIES.removeProject,
  createWorktree: AGENT_CONTROL_CAPABILITIES.manageWorkspaces,
  workspaceLifecycle: AGENT_CONTROL_CAPABILITIES.manageWorkspaces,
  changeSettings: AGENT_CONTROL_CAPABILITIES.changeSettings,
  createAutomation: AGENT_CONTROL_CAPABILITIES.manageAutomations,
  updateAutomation: AGENT_CONTROL_CAPABILITIES.manageAutomations,
  cancelAutomation: AGENT_CONTROL_CAPABILITIES.manageAutomations,
  automationRun: AGENT_CONTROL_CAPABILITIES.manageAutomations,
  deviceBoot: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceAttach: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceDetach: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceInstall: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceLaunch: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceOpenUrl: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceTap: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceSwipe: AGENT_CONTROL_CAPABILITIES.controlDevices,
  devicePressButton: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceStartRecording: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceStopRecording: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceShutdown: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deviceControlConsent: AGENT_CONTROL_CAPABILITIES.controlDevices,
  deleteLocalTask: AGENT_CONTROL_CAPABILITIES.manageLocalTasks,
  pullRequestWatch: AGENT_CONTROL_CAPABILITIES.watchPullRequests,
  worktreeHandoff: AGENT_CONTROL_CAPABILITIES.manageWorkspaces,
  importProject: AGENT_CONTROL_CAPABILITIES.importProject,
  copyProjectToNode: AGENT_CONTROL_CAPABILITIES.copyProjectToNode,
  terminalControlConsent: AGENT_CONTROL_CAPABILITIES.controlTerminals,
  pullRequestAction: AGENT_CONTROL_CAPABILITIES.managePullRequests,
};

export const AGENT_CONTROL_PLAN_VERSION = 1;
/** Matches `PROVIDER_SEND_TURN_MAX_INPUT_CHARS` — a plan prompt becomes a turn input. */
export const AGENT_CONTROL_PROMPT_MAX_CHARS = 120_000;
export const AGENT_CONTROL_TITLE_MAX_CHARS = 200;
export const AGENT_CONTROL_CREATE_THREADS_MAX_ENTRIES = 10;
/** The largest `maxConcurrent` a `createThreads` request may ask for. */
export const AGENT_CONTROL_CREATE_THREADS_MAX_CONCURRENT = 8;
export const AGENT_CONTROL_PERSISTENT_GOAL_MAX_CHARS = 4_000;
export const AGENT_CONTROL_AUTOMATION_PROMPT_MAX_CHARS = 12_000;
export const AGENT_CONTROL_AUTOMATION_MIN_INTERVAL_MS = 15 * 60_000;
export const AGENT_CONTROL_AUTOMATION_MAX_ACTIVE_PER_PROJECT = 25;
export const AGENT_CONTROL_AUTOMATION_MAX_HORIZON_MS = 90 * 24 * 60 * 60_000;
export const AGENT_CONTROL_AUTOMATION_RUN_HISTORY_MAX = 50;
export const AGENT_CONTROL_AUTOMATION_PROPOSAL_TTL_MS = 15 * 60_000;
export const AGENT_CONTROL_AUTOMATION_SAFE_FAILURE_MAX_CHARS = 256;
export const AGENT_CONTROL_DEVICE_ARTIFACT_PATH_MAX_CHARS = 1_024;
export const AGENT_CONTROL_DEVICE_URL_MAX_CHARS = 2_048;

export const AgentControlPrompt = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_PROMPT_MAX_CHARS),
);
export const AgentControlTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_TITLE_MAX_CHARS),
);

/** As many artifacts as one message can carry. */
export const AGENT_CONTROL_HANDOFF_ARTIFACTS_MAX = PROVIDER_SEND_TURN_MAX_ATTACHMENTS;

/**
 * One of the calling thread's artifacts, `messageId:attachmentId` as
 * `ryco_list_artifacts` lists it (`@ryco/shared/threadArtifacts`).
 */
export const AgentControlArtifactId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(512),
  Schema.isPattern(/^.+:[a-z0-9_-]{1,128}$/i),
);
export type AgentControlArtifactId = typeof AgentControlArtifactId.Type;

export const AgentControlCreateThreadEntry = Schema.Struct({
  /** Return only this initial run to the exact originating provider turn. */
  returnToOrigin: Schema.optional(Schema.Boolean),
  /**
   * The caller's own artifacts to hand over: copied into the new thread and
   * attached to its first message. Provider-session callers only.
   */
  artifacts: Schema.optional(
    Schema.Array(AgentControlArtifactId).check(
      Schema.isMaxLength(AGENT_CONTROL_HANDOFF_ARTIFACTS_MAX),
    ),
  ),
  projectId: ProjectId,
  title: AgentControlTitle,
  prompt: AgentControlPrompt,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  tokenMode: Schema.optional(AgentTokenMode),
  /** Isolated worktree vs the project's shared local checkout. */
  envMode: ThreadEnvMode,
  /** Base ref for worktree creation; the project default when absent. */
  baseRef: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  /**
   * Starts the thread as this Task's chat: the node records it under the task and
   * attaches the task's files to the first message. Provider-session callers only.
   */
  localTaskId: Schema.optional(LocalTaskId),
}).pipe(rejectExcessProperties);
export type AgentControlCreateThreadEntry = typeof AgentControlCreateThreadEntry.Type;

/**
 * The linked node a thread plan acts on, resolved by the node from its own outbound link when the
 * plan was built (`docs/plans/2026-12-12-linked-nodes.md`). `agentWrites` is the link's setting
 * then: `auto` plans are routine, `ask` plans wait for the user. Absent: this node.
 */
export const AgentControlLinkedNodeTarget = Schema.Struct({
  environmentId: EnvironmentId.check(Schema.isMaxLength(128)),
  linkId: NodeLinkId,
  label: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  agentWrites: NodeLinkAgentWrites,
}).pipe(rejectExcessProperties);
export type AgentControlLinkedNodeTarget = typeof AgentControlLinkedNodeTarget.Type;

/** One exact immutable batch — never a generic spawning loop. */
export const AgentControlCreateThreadsPlan = Schema.Struct({
  kind: Schema.Literal("createThreads"),
  /** Creates the threads on this linked node instead of here. */
  node: Schema.optional(AgentControlLinkedNodeTarget),
  entries: Schema.Array(AgentControlCreateThreadEntry).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(AGENT_CONTROL_CREATE_THREADS_MAX_ENTRIES),
  ),
  /**
   * At most this many entries work at once. The first ones start; each later one waits, held,
   * in its chat's follow-up queue and starts, in entry order, when an earlier one stops working.
   * Absent: every entry starts at once.
   */
  maxConcurrent: Schema.optional(
    Schema.Int.check(
      Schema.isBetween({ minimum: 1, maximum: AGENT_CONTROL_CREATE_THREADS_MAX_CONCURRENT }),
    ),
  ),
}).pipe(rejectExcessProperties);
export type AgentControlCreateThreadsPlan = typeof AgentControlCreateThreadsPlan.Type;

export const AgentControlSendMessageDelivery = Schema.Literals(["queue", "steer"]);
export type AgentControlSendMessageDelivery = typeof AgentControlSendMessageDelivery.Type;

export const AgentControlSendMessagePlan = Schema.Struct({
  kind: Schema.Literal("sendMessage"),
  /** The thread is on this linked node. */
  node: Schema.optional(AgentControlLinkedNodeTarget),
  threadId: ThreadId,
  text: AgentControlPrompt,
  delivery: AgentControlSendMessageDelivery,
}).pipe(rejectExcessProperties);
export type AgentControlSendMessagePlan = typeof AgentControlSendMessagePlan.Type;

export const AgentControlInterruptThreadPlan = Schema.Struct({
  kind: Schema.Literal("interruptThread"),
  /** The thread is on this linked node. */
  node: Schema.optional(AgentControlLinkedNodeTarget),
  threadId: ThreadId,
  /** When present, only this exact turn may be interrupted. */
  turnId: Schema.optional(TurnId),
}).pipe(rejectExcessProperties);
export type AgentControlInterruptThreadPlan = typeof AgentControlInterruptThreadPlan.Type;

export const AgentControlThreadPreferences = Schema.Struct({
  modelSelection: Schema.optional(ModelSelection),
  runtimeMode: Schema.optional(RuntimeMode),
  interactionMode: Schema.optional(ProviderInteractionMode),
  tokenMode: Schema.optional(AgentTokenMode),
});

export const AgentControlProjectPreferences = Schema.Struct({
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  scripts: Schema.optional(Schema.Array(ProjectScript).check(Schema.isMaxLength(100))),
  preferredRemoteName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type AgentControlProjectPreferences = typeof AgentControlProjectPreferences.Type;

/** What an agent may report about its own thread's goal. */
export const AgentControlGoalStatusUpdate = Schema.Literals(["complete", "blocked"]);
export type AgentControlGoalStatusUpdate = typeof AgentControlGoalStatusUpdate.Type;

export const AgentControlUpdateThreadPlan = Schema.Struct({
  kind: Schema.Literal("updateThread"),
  node: Schema.optional(AgentControlLinkedNodeTarget),
  threadId: ThreadId,
  ...AgentControlThreadPreferences.fields,
  title: Schema.optional(AgentControlTitle),
  archived: Schema.optional(Schema.Boolean),
  /** An explicitly requested persistent goal; `null` clears it. */
  persistentGoal: Schema.optional(
    Schema.NullOr(
      TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_CONTROL_PERSISTENT_GOAL_MAX_CHARS)),
    ),
  ),
  /** The caller marks its own thread's goal finished or blocked, which ends goal continuation. */
  goalStatus: Schema.optional(AgentControlGoalStatusUpdate),
}).pipe(rejectExcessProperties);
export type AgentControlUpdateThreadPlan = typeof AgentControlUpdateThreadPlan.Type;

export const AgentControlWorkspaceRoot = TrimmedNonEmptyString.check(Schema.isMaxLength(4_096));
const AgentControlRepositoryIdentityKey = Schema.NullOr(
  TrimmedNonEmptyString.check(Schema.isMaxLength(2_048)),
);

/** Canonical project state captured when a mutable project proposal is created. */
export const AgentControlProjectState = Schema.Struct({
  ...AgentControlProjectPreferences.fields,
  title: AgentControlTitle,
  workspaceRoot: AgentControlWorkspaceRoot,
  repositoryIdentityKey: AgentControlRepositoryIdentityKey,
  /** The project's own default model, only in a plan that changes it; `null`: it has none. */
  initialModelSelection: Schema.optionalKey(Schema.NullOr(ModelSelection)),
  updatedAt: IsoDateTime,
}).pipe(rejectExcessProperties);
export type AgentControlProjectState = typeof AgentControlProjectState.Type;

export const AgentControlProjectTarget = Schema.Struct({
  ...AgentControlProjectPreferences.fields,
  title: AgentControlTitle,
  workspaceRoot: AgentControlWorkspaceRoot,
  repositoryIdentityKey: AgentControlRepositoryIdentityKey,
  /** The project's new default model, only in a plan that changes it. */
  initialModelSelection: Schema.optionalKey(ModelSelection),
}).pipe(rejectExcessProperties);
export type AgentControlProjectTarget = typeof AgentControlProjectTarget.Type;

/** Creates only Ryco's project record for an already-existing authorized directory. */
export const AgentControlCreateProjectPlan = Schema.Struct({
  kind: Schema.Literal("createProject"),
  projectId: ProjectId,
  title: AgentControlTitle,
  workspaceRoot: AgentControlWorkspaceRoot,
  projectMetadataDir: ProjectMetadataDir,
  repositoryIdentityKey: AgentControlRepositoryIdentityKey,
}).pipe(rejectExcessProperties);
export type AgentControlCreateProjectPlan = typeof AgentControlCreateProjectPlan.Type;

/** Exact before/after project metadata and preference update. */
export const AgentControlUpdateProjectPlan = Schema.Struct({
  kind: Schema.Literal("updateProject"),
  projectId: ProjectId,
  before: AgentControlProjectState,
  after: AgentControlProjectTarget,
}).pipe(rejectExcessProperties);
export type AgentControlUpdateProjectPlan = typeof AgentControlUpdateProjectPlan.Type;

/**
 * Unlinks Ryco's project record. `force` may also remove the exact listed
 * Ryco thread records, but never deletes the workspace directory or repository.
 */
export const AgentControlRemoveProjectPlan = Schema.Struct({
  kind: Schema.Literal("removeProject"),
  projectId: ProjectId,
  expected: AgentControlProjectState,
  expectedThreadIds: Schema.Array(ThreadId),
  force: Schema.Boolean,
}).pipe(rejectExcessProperties);
export type AgentControlRemoveProjectPlan = typeof AgentControlRemoveProjectPlan.Type;

/** Audit-safe workspace inventory and immutable lifecycle evidence. */
export const AgentControlWorkspaceState = Schema.Struct({
  workspaceId: TrimmedNonEmptyString,
  projectId: ProjectId,
  registration: Schema.Literals(["registered", "synthetic"]),
  mainWorkspaceId: Schema.NullOr(WorktreeId),
  checkoutIdentity: Schema.NullOr(Schema.String),
  rootIdentity: Schema.NullOr(Schema.String),
  worktreeId: Schema.NullOr(WorktreeId),
  title: Schema.String,
  origin: Schema.String,
  branch: Schema.NullOr(Schema.String),
  path: Schema.String,
  projectRoot: Schema.String,
  projectUpdatedAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime),
  main: Schema.Boolean,
  current: Schema.Boolean,
  checkout: Schema.Literals(["present", "missing", "unavailable"]),
  gitRegistered: Schema.NullOr(Schema.Boolean),
  repository: Schema.NullOr(Schema.String),
  repositoryIdentity: Schema.NullOr(Schema.String),
  head: Schema.NullOr(Schema.String),
  branchHead: Schema.NullOr(Schema.String),
  baseHead: Schema.NullOr(Schema.String),
  dirty: Schema.NullOr(Schema.Boolean),
  unmerged: Schema.NullOr(Schema.Boolean),
  sessions: Schema.Array(
    Schema.Struct({
      threadId: ThreadId,
      updatedAt: IsoDateTime,
      archived: Schema.Boolean,
      active: Schema.Boolean,
    }),
  ).check(Schema.isMaxLength(500)),
  blockers: Schema.Array(Schema.String),
});
export type AgentControlWorkspaceState = typeof AgentControlWorkspaceState.Type;

export const AgentControlWorkspaceLifecycleOptions = Schema.Struct({
  action: Schema.Literals(["archive", "restore", "delete"]),
  checkoutMode: Schema.Literals(["record-only", "remove-checkout", "restore-checkout"]),
  sessions: Schema.Literals(["preserve", "delete"]),
  deleteBranch: Schema.Boolean,
});
export const AgentControlWorkspaceLifecyclePlan = Schema.Struct({
  kind: Schema.Literal("workspaceLifecycle"),
  ...AgentControlWorkspaceLifecycleOptions.fields,
  projectId: ProjectId,
  expected: AgentControlWorkspaceState,
}).pipe(rejectExcessProperties);
export type AgentControlWorkspaceLifecyclePlan = typeof AgentControlWorkspaceLifecyclePlan.Type;

export const AgentControlListWorkspacesInput = Schema.Struct({
  projectId: ProjectId,
  after: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  limit: Schema.optional(PositiveInt.check(Schema.isLessThanOrEqualTo(50))),
});
export const AgentControlReadWorkspaceInput = Schema.Struct({
  projectId: ProjectId,
  workspaceId: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export const AgentControlPlanWorkspaceInput = Schema.Struct({
  ...AgentControlReadWorkspaceInput.fields,
  ...AgentControlWorkspaceLifecycleOptions.fields,
});
export const AgentControlProposeWorkspaceInput = /* @__PURE__ */ Schema.Struct({
  requestId: AgentControlRequestId,
  plan: AgentControlWorkspaceLifecyclePlan,
}).pipe(rejectExcessProperties);

export const AgentControlLegacyTokenStreamingChange = Schema.Struct({
  kind: Schema.Literal("legacyTokenStreaming"),
  before: Schema.Boolean,
  after: Schema.Boolean,
}).pipe(rejectExcessProperties);
export type AgentControlLegacyTokenStreamingChange =
  typeof AgentControlLegacyTokenStreamingChange.Type;

export const AgentControlProviderUpdateChecksChange = Schema.Struct({
  kind: Schema.Literal("providerUpdateChecks"),
  before: Schema.Boolean,
  after: Schema.Boolean,
  /**
   * Turning checks on also starts the node's automatic provider updates (its owner turned
   * `automaticUpdates` on): Ryco would install provider CLIs on its own, so the owner approves.
   */
  startsAutomaticUpdates: Schema.optionalKey(Schema.Literal(true)),
}).pipe(rejectExcessProperties);
export type AgentControlProviderUpdateChecksChange =
  typeof AgentControlProviderUpdateChecksChange.Type;

/**
 * Adds, replaces or removes one of Ryco's own MCP servers (`agentTools.ts`). Its variables only
 * name environment variables (`${NAME}`), so the plan, its approval card and the proposal store
 * never hold a secret: the node reads the value when a session starts. Always waits for the
 * owner: a server is a command this node runs or an address it sends headers to.
 */
export const AgentControlMcpServerChange = Schema.Struct({
  kind: Schema.Literal("mcpServer"),
  name: AgentMcpServerName,
  /** Whether a server of this name existed when the request was prepared. */
  replaces: Schema.Boolean,
  /** The server after the change; null removes it. */
  server: Schema.NullOr(AgentMcpServerConfig),
  /** Also switched on for this project's threads. */
  projectId: Schema.optionalKey(ProjectId),
}).pipe(rejectExcessProperties);
export type AgentControlMcpServerChange = typeof AgentControlMcpServerChange.Type;

/** Finite, non-secret settings allowlist. It is intentionally not a key/value patch. */
export const AgentControlSettingsChange = Schema.Union([
  AgentControlLegacyTokenStreamingChange,
  AgentControlProviderUpdateChecksChange,
  AgentControlMcpServerChange,
]);
export type AgentControlSettingsChange = typeof AgentControlSettingsChange.Type;

export const AgentControlChangeSettingsPlan = Schema.Struct({
  kind: Schema.Literal("changeSettings"),
  change: AgentControlSettingsChange,
}).pipe(rejectExcessProperties);
export type AgentControlChangeSettingsPlan = typeof AgentControlChangeSettingsPlan.Type;

// ── Governed automation plans ─────────────────────────────────────────

/**
 * A deliberately narrow future thread action. It is data only: no command,
 * URL, webhook, browser/device operation, RPC method, or arbitrary code field
 * exists in this schema. Each due occurrence copies this exact template into
 * a fresh `automationRun` proposal that still requires user approval.
 */
export { AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID } from "./automationScope.ts";

/**
 * Where a scheduled run goes: absent, a new chat each time; `thread`, the follow-up queue of one
 * existing chat of the same project (a heartbeat), as an `automation` entry the chat's queue
 * holds and sends like its other follow-ups, with the chat's current model and modes. In the
 * "No project" scope (`AGENT_CONTROL_CHATS_AUTOMATION_PROJECT_ID`) the chat is any open chat
 * without a project.
 */
export const AgentControlAutomationTarget = Schema.Struct({
  kind: Schema.Literal("thread"),
  threadId: ThreadId,
}).pipe(rejectExcessProperties);
export type AgentControlAutomationTarget = typeof AgentControlAutomationTarget.Type;

export const AgentControlAutomationExecutionTemplate = Schema.Struct({
  projectId: ProjectId,
  title: AgentControlTitle,
  prompt: TrimmedNonEmptyString.check(
    Schema.isMaxLength(AGENT_CONTROL_AUTOMATION_PROMPT_MAX_CHARS),
  ),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  tokenMode: Schema.optional(AgentTokenMode),
  envMode: ThreadEnvMode,
  baseRef: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  target: Schema.optional(AgentControlAutomationTarget),
}).pipe(rejectExcessProperties);
export type AgentControlAutomationExecutionTemplate =
  typeof AgentControlAutomationExecutionTemplate.Type;

/** The schedules that run at times: the triggers agents may create or switch to. */
export const AGENT_CONTROL_AUTOMATION_TIMED_SCHEDULES = [
  Schema.Struct({
    kind: Schema.Literal("once"),
    runAt: IsoDateTime,
  }).pipe(rejectExcessProperties),
  Schema.Struct({
    kind: Schema.Literal("fixed-interval"),
    startsAt: IsoDateTime,
    intervalMs: PositiveInt,
    /** Required finite end: recurring schedules are never unbounded. */
    endsAt: IsoDateTime,
  }).pipe(rejectExcessProperties),
  /**
   * Runs at one wall-clock time on chosen weekdays in a named zone, from the first such
   * time at or after `startsAt` until `endsAt` (`@ryco/shared/automationCalendar`). A
   * time a clock change skips is skipped that day; a repeated time runs once.
   */
  Schema.Struct({
    kind: Schema.Literal("calendar"),
    /** IANA zone, e.g. "Europe/Berlin". */
    timeZone: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
    /** 24-hour "HH:MM". */
    localTime: TrimmedNonEmptyString.check(Schema.isPattern(/^([01]\d|2[0-3]):[0-5]\d$/)),
    /** 0 = Sunday … 6 = Saturday; at least one. */
    weekdays: Schema.Array(Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 6 }))).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(7),
    ),
    startsAt: IsoDateTime,
    /** Required finite end, like a fixed interval's. */
    endsAt: IsoDateTime,
  }).pipe(rejectExcessProperties),
] as const;

export const AgentControlAutomationSchedule = Schema.Union([
  ...AGENT_CONTROL_AUTOMATION_TIMED_SCHEDULES,
  /**
   * Runs when its webhook is called (`docs/automation-webhooks.md`): no next run and no end.
   * The hook (its id and secret) is node state, never part of the definition. Only the owner
   * creates one or switches a schedule to it; agents read it but never see the hook.
   */
  Schema.Struct({ kind: Schema.Literal("webhook") }).pipe(rejectExcessProperties),
]);
export type AgentControlAutomationSchedule = typeof AgentControlAutomationSchedule.Type;

/**
 * Whether a schedule's runs ask first. `approve-each` (also when absent, so every stored
 * definition keeps it) makes every due run a proposal a person approves. With
 * `run-without-asking` the scheduler approves each run on the owner's standing decision:
 * only the owner-authored principal of Project settings may set it, never an agent, and an
 * agent's edit of the schedule drops it. The run still uses exactly the definition's
 * project, provider, model, runtime mode and checkout.
 */
export const AgentControlAutomationRunPolicy = Schema.Literals([
  "approve-each",
  "run-without-asking",
]);
export type AgentControlAutomationRunPolicy = typeof AgentControlAutomationRunPolicy.Type;

/** A schedule that runs unattended pauses itself after this many failed runs in a row. */
export const AGENT_CONTROL_AUTOMATION_UNATTENDED_FAILURES_MAX = 3;

export const AgentControlAutomationDefinition = Schema.Struct({
  execution: AgentControlAutomationExecutionTemplate,
  schedule: AgentControlAutomationSchedule,
  enabled: Schema.Boolean,
  /** Absent: `approve-each`. Written only when it is `run-without-asking`. */
  runPolicy: Schema.optional(AgentControlAutomationRunPolicy),
}).pipe(rejectExcessProperties);
export type AgentControlAutomationDefinition = typeof AgentControlAutomationDefinition.Type;

/** Exact persisted definition revision captured in update/cancel plans. */
export const AgentControlAutomationRevisionState = Schema.Struct({
  revision: PositiveInt,
  definition: AgentControlAutomationDefinition,
  cancelled: Schema.Boolean,
  updatedAt: IsoDateTime,
}).pipe(rejectExcessProperties);
export type AgentControlAutomationRevisionState = typeof AgentControlAutomationRevisionState.Type;

export const AgentControlCreateAutomationPlan = Schema.Struct({
  kind: Schema.Literal("createAutomation"),
  automationId: AgentControlAutomationId,
  definition: AgentControlAutomationDefinition,
}).pipe(rejectExcessProperties);
export type AgentControlCreateAutomationPlan = typeof AgentControlCreateAutomationPlan.Type;

export const AgentControlUpdateAutomationPlan = Schema.Struct({
  kind: Schema.Literal("updateAutomation"),
  automationId: AgentControlAutomationId,
  before: AgentControlAutomationRevisionState,
  after: AgentControlAutomationDefinition,
}).pipe(rejectExcessProperties);
export type AgentControlUpdateAutomationPlan = typeof AgentControlUpdateAutomationPlan.Type;

export const AgentControlCancelAutomationPlan = Schema.Struct({
  kind: Schema.Literal("cancelAutomation"),
  automationId: AgentControlAutomationId,
  expected: AgentControlAutomationRevisionState,
}).pipe(rejectExcessProperties);
export type AgentControlCancelAutomationPlan = typeof AgentControlCancelAutomationPlan.Type;

/** Server-materialized exact occurrence. No MCP mutation tool accepts this plan. */
export const AgentControlAutomationRunPlan = Schema.Struct({
  kind: Schema.Literal("automationRun"),
  automationId: AgentControlAutomationId,
  runId: AgentControlAutomationRunId,
  automationRevision: PositiveInt,
  scheduledFor: IsoDateTime,
  coalescedOccurrences: NonNegativeInt,
  execution: AgentControlAutomationExecutionTemplate,
}).pipe(rejectExcessProperties);
export type AgentControlAutomationRunPlan = typeof AgentControlAutomationRunPlan.Type;

// ── Governed iOS Simulator plans ────────────────────────────────────

export const AgentControlDeviceRiskClass = Schema.Literals([
  "device-control",
  "device-lifecycle",
  "open-world",
]);
export type AgentControlDeviceRiskClass = typeof AgentControlDeviceRiskClass.Type;

export const AgentControlDeviceArtifactPath = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_DEVICE_ARTIFACT_PATH_MAX_CHARS),
  // `s`: the lookaheads see past line terminators, which the body accepts.
  Schema.isPattern(
    /^(?!\/)(?!~)(?![A-Za-z]:)(?!.*(?:^|\/)\.\.(?:\/|$))(?!.*\\)[^\0]+\.(?:app|apk)$/su,
  ),
);
export type AgentControlDeviceArtifactPath = typeof AgentControlDeviceArtifactPath.Type;

const AgentControlDeviceExecutionSummary = TrimmedNonEmptyString.check(Schema.isMaxLength(240));
export const AgentControlDeviceCoordinate = Schema.Finite.check(
  Schema.isBetween({ minimum: 0, maximum: 20_000 }),
);

/**
 * Exact device and attachment state captured at proposal creation. Device
 * mutations fail closed if any of these values changes before execution.
 */
export const AgentControlDevicePlanTarget = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  expectedProjectUpdatedAt: IsoDateTime,
  providerInstanceId: ProviderInstanceId,
  udid: DeviceUdid,
  expectedThreadDeviceVersion: NonNegativeInt,
  expectedAttachedDeviceUdid: Schema.NullOr(DeviceUdid),
  expectedDeviceState: DeviceRuntimeState,
  expectedDeviceBootSource: DeviceBootSource,
  expectedRecording: Schema.Boolean,
  executionSummary: AgentControlDeviceExecutionSummary,
  riskClass: AgentControlDeviceRiskClass,
});
export type AgentControlDevicePlanTarget = typeof AgentControlDevicePlanTarget.Type;

export const AgentControlDeviceBootPlan = Schema.Struct({
  kind: Schema.Literal("deviceBoot"),
  ...AgentControlDevicePlanTarget.fields,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceBootPlan = typeof AgentControlDeviceBootPlan.Type;

export const AgentControlDeviceAttachPlan = Schema.Struct({
  kind: Schema.Literal("deviceAttach"),
  ...AgentControlDevicePlanTarget.fields,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceAttachPlan = typeof AgentControlDeviceAttachPlan.Type;

export const AgentControlDeviceDetachPlan = Schema.Struct({
  kind: Schema.Literal("deviceDetach"),
  ...AgentControlDevicePlanTarget.fields,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceDetachPlan = typeof AgentControlDeviceDetachPlan.Type;

export const AgentControlDeviceInstallPlan = Schema.Struct({
  kind: Schema.Literal("deviceInstall"),
  ...AgentControlDevicePlanTarget.fields,
  artifactPath: AgentControlDeviceArtifactPath,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceInstallPlan = typeof AgentControlDeviceInstallPlan.Type;

/** Launch arguments are deliberately absent: they may contain user secrets. */
export const AgentControlDeviceLaunchPlan = Schema.Struct({
  kind: Schema.Literal("deviceLaunch"),
  ...AgentControlDevicePlanTarget.fields,
  bundleId: DeviceBundleId,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceLaunchPlan = typeof AgentControlDeviceLaunchPlan.Type;

export const AgentControlDeviceOpenUrlPlan = Schema.Struct({
  kind: Schema.Literal("deviceOpenUrl"),
  ...AgentControlDevicePlanTarget.fields,
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_CONTROL_DEVICE_URL_MAX_CHARS)),
}).pipe(rejectExcessProperties);
export type AgentControlDeviceOpenUrlPlan = typeof AgentControlDeviceOpenUrlPlan.Type;

export const AgentControlDeviceTapPlan = Schema.Struct({
  kind: Schema.Literal("deviceTap"),
  ...AgentControlDevicePlanTarget.fields,
  x: AgentControlDeviceCoordinate,
  y: AgentControlDeviceCoordinate,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceTapPlan = typeof AgentControlDeviceTapPlan.Type;

export const AgentControlDeviceSwipePlan = Schema.Struct({
  kind: Schema.Literal("deviceSwipe"),
  ...AgentControlDevicePlanTarget.fields,
  fromX: AgentControlDeviceCoordinate,
  fromY: AgentControlDeviceCoordinate,
  toX: AgentControlDeviceCoordinate,
  toY: AgentControlDeviceCoordinate,
  durationMs: Schema.Int.check(
    Schema.isBetween({
      minimum: DEVICE_SWIPE_DURATION_MIN_MS,
      maximum: DEVICE_SWIPE_DURATION_MAX_MS,
    }),
  ),
}).pipe(rejectExcessProperties);
export type AgentControlDeviceSwipePlan = typeof AgentControlDeviceSwipePlan.Type;

export const AgentControlDevicePressButtonPlan = Schema.Struct({
  kind: Schema.Literal("devicePressButton"),
  ...AgentControlDevicePlanTarget.fields,
  button: DeviceHardwareButton,
}).pipe(rejectExcessProperties);
export type AgentControlDevicePressButtonPlan = typeof AgentControlDevicePressButtonPlan.Type;

export const AgentControlDeviceStartRecordingPlan = Schema.Struct({
  kind: Schema.Literal("deviceStartRecording"),
  ...AgentControlDevicePlanTarget.fields,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceStartRecordingPlan = typeof AgentControlDeviceStartRecordingPlan.Type;

export const AgentControlDeviceStopRecordingPlan = Schema.Struct({
  kind: Schema.Literal("deviceStopRecording"),
  ...AgentControlDevicePlanTarget.fields,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceStopRecordingPlan = typeof AgentControlDeviceStopRecordingPlan.Type;

export const AgentControlDeviceShutdownPlan = Schema.Struct({
  kind: Schema.Literal("deviceShutdown"),
  ...AgentControlDevicePlanTarget.fields,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceShutdownPlan = typeof AgentControlDeviceShutdownPlan.Type;

export const AgentControlDeviceActionPlan = Schema.Union([
  AgentControlDeviceBootPlan,
  AgentControlDeviceAttachPlan,
  AgentControlDeviceDetachPlan,
  AgentControlDeviceInstallPlan,
  AgentControlDeviceLaunchPlan,
  AgentControlDeviceOpenUrlPlan,
  AgentControlDeviceTapPlan,
  AgentControlDeviceSwipePlan,
  AgentControlDevicePressButtonPlan,
  AgentControlDeviceStartRecordingPlan,
  AgentControlDeviceStopRecordingPlan,
  AgentControlDeviceShutdownPlan,
]);
export type AgentControlDeviceActionPlan = typeof AgentControlDeviceActionPlan.Type;

/**
 * One user consent for routine input (tap, swipe, type, hardware buttons, scroll to
 * element, launch, simulator settings) on the device attached to the requesting
 * thread, for the exact provider turn that asked. Carries no coordinates, text,
 * labels or bundle ids: the actions it allows run directly and are never persisted.
 * Not a device action plan: approving it changes nothing on the device.
 */
export const AgentControlDeviceControlConsentPlan = Schema.Struct({
  kind: Schema.Literal("deviceControlConsent"),
  threadId: ThreadId,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  udid: DeviceUdid,
}).pipe(rejectExcessProperties);
export type AgentControlDeviceControlConsentPlan = typeof AgentControlDeviceControlConsentPlan.Type;

/** The private-session tool that runs commands in, reads and types into the caller's terminals. */
export const AGENT_CONTROL_TERMINAL_MCP_TOOL = "ryco_terminal";

/**
 * One user consent for input (run commands, type, send keys, interrupt) into one terminal the
 * user opened in the requesting thread, for the exact provider turn that asked. Terminals the
 * agent opened itself never need it. Carries no command text, keys or output: what it allows
 * runs directly and is never persisted. Approving it changes nothing in the terminal.
 */
export const AgentControlTerminalControlConsentPlan = Schema.Struct({
  kind: Schema.Literal("terminalControlConsent"),
  threadId: ThreadId,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  terminalId: TerminalId,
}).pipe(rejectExcessProperties);
export type AgentControlTerminalControlConsentPlan =
  typeof AgentControlTerminalControlConsentPlan.Type;

/**
 * Deletes one of the node's Tasks with its files and its record of started chats
 * (the chats themselves stay). Always approved by the user.
 */
export const AgentControlDeleteLocalTaskPlan = Schema.Struct({
  kind: Schema.Literal("deleteLocalTask"),
  taskId: LocalTaskId,
  /** The revision the user approves deleting; a task edited since fails closed. */
  expectedRevision: NonNegativeInt,
  /** Shown on the approval card. */
  title: LocalTaskTitle,
}).pipe(rejectExcessProperties);
export type AgentControlDeleteLocalTaskPlan = typeof AgentControlDeleteLocalTaskPlan.Type;

/** A pull request's web address, as a host shows it. */
export const AgentControlPullRequestUrl = TrimmedNonEmptyString.check(
  Schema.isMaxLength(2_048),
  Schema.isPattern(/^https?:\/\//i),
);

/**
 * Start or stop waking a chat with its pull request's news (failed checks, passing required
 * checks, other people's comments and reviews, a conflict). Without `number` and `url` it is the
 * pull request of the chat's workspace; a named one may belong to any workspace of the chat's
 * project. Auto-fix CI is the user's switch and never part of a plan.
 */
export const AgentControlPullRequestWatchPlan = Schema.Struct({
  kind: Schema.Literal("pullRequestWatch"),
  threadId: ThreadId,
  number: Schema.optional(PositiveInt),
  url: Schema.optional(AgentControlPullRequestUrl),
  watching: Schema.Boolean,
}).pipe(rejectExcessProperties);
export type AgentControlPullRequestWatchPlan = typeof AgentControlPullRequestWatchPlan.Type;

/** Private-session tools that move the caller's own chat into a worktree (loaded on first use). */
export const AGENT_CONTROL_WORKTREE_MCP_TOOLS = {
  handoff: "ryco_worktree_handoff",
  status: "ryco_worktree_status",
} as const;

export const AgentControlGitRefName = TrimmedNonEmptyString.check(Schema.isMaxLength(256));

/** A standalone checkout. Only the server supplies the project root the user approves. */
export const AgentControlCreateWorktreePlan = Schema.Struct({
  kind: Schema.Literal("createWorktree"),
  projectId: ProjectId,
  workspaceRoot: AgentControlWorkspaceRoot,
  branch: AgentControlGitRefName,
  baseRef: AgentControlGitRefName,
}).pipe(rejectExcessProperties);
export type AgentControlCreateWorktreePlan = typeof AgentControlCreateWorktreePlan.Type;

/**
 * Moves the calling chat itself into a new worktree on a new branch, created from `baseRef` (the
 * branch the project's checkout has when absent), and queues `continuationPrompt` as its next
 * turn there. Changes in the shared checkout stay there. Provider-session callers only, and only
 * for their own chat; the defaults are resolved before the plan is made.
 */
export const AgentControlWorktreeHandoffPlan = Schema.Struct({
  kind: Schema.Literal("worktreeHandoff"),
  threadId: ThreadId,
  branch: AgentControlGitRefName,
  baseRef: Schema.optional(AgentControlGitRefName),
  startFromOrigin: Schema.Boolean,
  runSetupScript: Schema.Boolean,
  continuationPrompt: Schema.optional(AgentControlPrompt),
}).pipe(rejectExcessProperties);
export type AgentControlWorktreeHandoffPlan = typeof AgentControlWorktreeHandoffPlan.Type;

/** How a handoff went once the chat moved: no paths (the chat reads its own). */
export const AgentControlWorktreeHandoffOutcome = Schema.Struct({
  branch: AgentControlGitRefName,
  baseRef: AgentControlGitRefName,
  startedFromOrigin: Schema.Boolean,
  setupScript: Schema.Literals(["started", "no-script", "skipped", "failed"]),
  /** `held`: queued, with the queue held (the turn that asked was stopped, or Ryco restarted). */
  continuation: Schema.Literals(["queued", "held", "skipped", "failed"]),
  /**
   * Whether the moved chat was linked to the worktree's record (`thread.attach-to-worktree`);
   * the move stands either way. Absent in outcomes recorded before it was reported.
   */
  worktreeAttached: Schema.optional(Schema.Boolean),
});
export type AgentControlWorktreeHandoffOutcome = typeof AgentControlWorktreeHandoffOutcome.Type;

// ── Pull request actions ──────────────────────────────────────────────

/** Text an agent posts on a pull request; GitHub refuses comments over 65,536 characters. */
export const AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS = 60_000;
export const AgentControlPullRequestBody = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS),
);
/** A host's identifier (review thread node id, workflow run id, commit SHA). */
export const AgentControlForgeId = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
const AgentControlForgeName = TrimmedNonEmptyString.check(Schema.isMaxLength(300));
/** Workflow runs one `rerunChecks` plan re-runs at most. */
export const AGENT_CONTROL_PULL_REQUEST_RERUN_RUNS_MAX = 20;
/** Open layers below a pull request one stack merge lands at most. */
export const AGENT_CONTROL_PULL_REQUEST_STACK_LAYERS_MAX = 50;
/** Pull requests one chain merge (`mergeChain`) merges at most, one after the other. */
export const AGENT_CONTROL_PULL_REQUEST_CHAIN_MAX = 10;

/** The pull request a plan acts on, as Ryco resolved it for the calling chat. */
export const AgentControlPullRequestTarget = Schema.Struct({
  number: PositiveInt,
  url: Schema.NullOr(AgentControlPullRequestUrl),
  title: Schema.NullOr(AgentControlForgeName),
}).pipe(rejectExcessProperties);
export type AgentControlPullRequestTarget = typeof AgentControlPullRequestTarget.Type;

export const AgentControlPullRequestMergeMethod = Schema.Literals(["merge", "squash", "rebase"]);
export type AgentControlPullRequestMergeMethod = typeof AgentControlPullRequestMergeMethod.Type;

/**
 * What a pull request action does on the host, exactly as the approval card shows it. Every
 * action is posted with the node's own forge sign-in.
 */
export const AgentControlPullRequestAction = Schema.Union([
  /** A comment on the pull request's conversation. */
  Schema.Struct({
    kind: Schema.Literal("comment"),
    body: AgentControlPullRequestBody,
  }).pipe(rejectExcessProperties),
  /** A reply in one review thread, and/or resolving or reopening it. */
  Schema.Struct({
    kind: Schema.Literal("reply"),
    reviewThreadId: AgentControlForgeId,
    /** Where the thread is anchored, for the card. */
    path: Schema.NullOr(AgentControlForgeName),
    body: Schema.optional(AgentControlPullRequestBody),
    resolved: Schema.optional(Schema.Boolean),
  }).pipe(rejectExcessProperties),
  /** Title, description, draft state, or close/reopen. */
  Schema.Struct({
    kind: Schema.Literal("update"),
    title: Schema.optional(AgentControlForgeName),
    /** The new description; an empty string clears it. */
    body: Schema.optional(
      Schema.String.check(Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_BODY_MAX_CHARS)),
    ),
    draft: Schema.optional(Schema.Boolean),
    state: Schema.optional(Schema.Literals(["open", "closed"])),
  }).pipe(rejectExcessProperties),
  /** Re-run the failed jobs of these workflow runs (the checks that failed on the head). */
  Schema.Struct({
    kind: Schema.Literal("rerunChecks"),
    runs: Schema.Array(
      Schema.Struct({
        runId: AgentControlForgeId,
        workflowName: AgentControlForgeName,
        failedJobs: Schema.Array(AgentControlForgeName).check(Schema.isMaxLength(50)),
      }).pipe(rejectExcessProperties),
    ).check(Schema.isMinLength(1), Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_RERUN_RUNS_MAX)),
  }).pipe(rejectExcessProperties),
  /**
   * Merge the pull request at exactly `expectedHeadSha`. `stackLayersBelow` lists the open
   * layers of its native stack below it, which the same merge lands (GitHub); empty for a
   * single pull request. Execution refuses when the head or the open layers below changed.
   */
  Schema.Struct({
    kind: Schema.Literal("merge"),
    method: AgentControlPullRequestMergeMethod,
    expectedHeadSha: AgentControlForgeId,
    deleteBranch: Schema.Boolean,
    stackLayersBelow: Schema.Array(PositiveInt).check(
      Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_STACK_LAYERS_MAX),
    ),
  }).pipe(rejectExcessProperties),
  /**
   * Merge a chain of ordinary pull requests (each based on the one before's head branch, not a
   * native stack) into the bottom one's base, bottom first, each at exactly its
   * `expectedHeadSha`. Before each merge the next one is retargeted onto that base. Execution
   * stops at the first pull request that moved, changed base or cannot merge.
   */
  Schema.Struct({
    kind: Schema.Literal("mergeChain"),
    method: AgentControlPullRequestMergeMethod,
    deleteBranch: Schema.Boolean,
    pullRequests: Schema.Array(
      Schema.Struct({
        ...AgentControlPullRequestTarget.fields,
        headRefName: AgentControlForgeName,
        baseRefName: AgentControlForgeName,
        expectedHeadSha: AgentControlForgeId,
      }).pipe(rejectExcessProperties),
    ).check(Schema.isMinLength(2), Schema.isMaxLength(AGENT_CONTROL_PULL_REQUEST_CHAIN_MAX)),
  }).pipe(rejectExcessProperties),
]);
export type AgentControlPullRequestAction = typeof AgentControlPullRequestAction.Type;

/**
 * An outward-facing action on a pull request of the calling chat (its workspace's, or one it
 * names in its project): it posts or changes something other people see, so it always waits for
 * the user. Provider-session callers only, and only for their own chat.
 */
export const AgentControlPullRequestActionPlan = Schema.Struct({
  kind: Schema.Literal("pullRequestAction"),
  threadId: ThreadId,
  pullRequest: AgentControlPullRequestTarget,
  action: AgentControlPullRequestAction,
}).pipe(rejectExcessProperties);
export type AgentControlPullRequestActionPlan = typeof AgentControlPullRequestActionPlan.Type;

// ── Cross-node project plans ──────────────────────────────────────────

/** A node label as owner clients publish it and approval cards show it. */
export const AgentControlNodeLabel = TrimmedNonEmptyString.check(Schema.isMaxLength(120));
export const AgentControlNodeEnvironmentId = EnvironmentId.check(Schema.isMaxLength(128));

const agentControlFollowUpThreadFields = {
  title: AgentControlTitle,
  prompt: AgentControlPrompt,
  /** At most the caller's own runtime mode. */
  runtimeMode: RuntimeMode,
  /** `worktree` when the caller is worktree-isolated. */
  envMode: ThreadEnvMode,
};

/**
 * Clones a repository into a folder on this node, registers it as a project and
 * optionally runs a setup command and starts a thread that finishes setup. The
 * node executes it; it is always approved by the user.
 */
export const AgentControlImportProjectPlan = Schema.Struct({
  kind: Schema.Literal("importProject"),
  projectId: PortableProjectId,
  title: AgentControlTitle,
  /** Absolute (bounded like `AgentControlWorkspaceRoot`), resolved and previewed when proposed. */
  destinationPath: ProjectCopyAbsolutePath,
  remoteUrl: ProjectCopyRemoteUrl,
  branch: Schema.NullOr(GitBranchName),
  /** The exact command that will run, shown verbatim on the card. */
  setup: Schema.NullOr(ProjectImportSetup),
  followUpThread: Schema.NullOr(
    Schema.Struct({
      ...agentControlFollowUpThreadFields,
      /** Validated against this node's providers. */
      modelSelection: ModelSelection,
    }).pipe(rejectExcessProperties),
  ),
}).pipe(rejectExcessProperties);
export type AgentControlImportProjectPlan = typeof AgentControlImportProjectPlan.Type;

export const AgentControlCopyProjectSource = Schema.Union([
  /** A non-chat project on this node, as it was when the proposal was built. */
  Schema.Struct({
    kind: Schema.Literal("project"),
    projectId: ProjectId,
    title: AgentControlTitle,
    expectedUpdatedAt: IsoDateTime,
  }).pipe(rejectExcessProperties),
  Schema.Struct({
    kind: Schema.Literal("repository"),
    remoteUrl: ProjectCopyRemoteUrl,
    title: AgentControlTitle,
  }).pipe(rejectExcessProperties),
]);
export type AgentControlCopyProjectSource = typeof AgentControlCopyProjectSource.Type;

/** Another node from the published node directory; never this node. */
export const AgentControlCopyProjectTarget = Schema.Struct({
  environmentId: AgentControlNodeEnvironmentId,
  label: AgentControlNodeLabel,
}).pipe(rejectExcessProperties);
export type AgentControlCopyProjectTarget = typeof AgentControlCopyProjectTarget.Type;

/** Resolved on the target by the approving client, from the target's path hints. */
export const AgentControlCopyProjectDestination = Schema.Union([
  /** `<defaultProjectDirectory>/<source folder name>`. */
  Schema.Struct({ kind: Schema.Literal("default") }).pipe(rejectExcessProperties),
  Schema.Struct({
    kind: Schema.Literal("child-of-default"),
    name: ProjectCopyDirectoryName,
  }).pipe(rejectExcessProperties),
  Schema.Struct({
    kind: Schema.Literal("path"),
    path: ProjectCopyDestinationPath,
  }).pipe(rejectExcessProperties),
]);
export type AgentControlCopyProjectDestination = typeof AgentControlCopyProjectDestination.Type;

/**
 * Copies a project on this node (or a repository) to another node. The owner
 * client that approves it runs the copy against the target and reports the
 * outcome back; this node never executes it.
 */
export const AgentControlCopyProjectToNodePlan = Schema.Struct({
  kind: Schema.Literal("copyProjectToNode"),
  source: AgentControlCopyProjectSource,
  target: AgentControlCopyProjectTarget,
  destination: AgentControlCopyProjectDestination,
  bringCommits: Schema.Boolean,
  bringChanges: Schema.Boolean,
  copySettings: Schema.Boolean,
  /**
   * The branch the target checks out, from the remote. Absent or null: the source's current
   * branch (a project) or the remote's default branch (a repository).
   */
  branch: Schema.optionalKey(Schema.NullOr(GitBranchName)),
  /** The exact command; the client executor refuses to send a different one. */
  setup: Schema.NullOr(ProjectImportSetup),
  followUpThread: Schema.NullOr(
    Schema.Struct({
      ...agentControlFollowUpThreadFields,
      /** Null takes the target's default, shown to the user before approval. */
      modelSelection: Schema.NullOr(ModelSelection),
    }).pipe(rejectExcessProperties),
  ),
}).pipe(rejectExcessProperties);
export type AgentControlCopyProjectToNodePlan = typeof AgentControlCopyProjectToNodePlan.Type;

export const AgentControlLinkedQueueChangePlan = Schema.Struct({
  kind: Schema.Literal("linkedQueueChange"),
  node: AgentControlLinkedNodeTarget,
  threadId: ThreadId,
  change: Schema.Union([
    Schema.Struct({
      kind: Schema.Literal("edit"),
      messageId: MessageId,
      expectedRevision: PositiveInt,
      text: TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
    }),
    Schema.Struct({
      kind: Schema.Literal("remove"),
      messageIds: Schema.Array(MessageId).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(MAX_FOLLOW_UP_QUEUE_ENTRIES),
      ),
    }),
  ]),
}).pipe(rejectExcessProperties);

export const AGENT_CONTROL_QUEUED_MESSAGE_PREVIEW_MAX_CHARS = 200;

/**
 * A connected app takes follow-ups out of a thread's queue. It names them when it asks, so a person
 * who approves it knows which; one sent meanwhile is left out, and none queued later goes with them.
 * With no message it records that there was nothing to remove, so a retry finds that answer instead
 * of messages queued since.
 */
export const AgentControlRemoveQueuedMessagesPlan = Schema.Struct({
  kind: Schema.Literal("removeQueuedMessages"),
  threadId: ThreadId,
  /** `own`: only what this integration queued. `everyone`: the person's and other agents' too. */
  scope: Schema.Literals(["own", "everyone"]),
  messages: Schema.Array(
    Schema.Struct({
      messageId: MessageId,
      /** How its text begins, for the approval card. */
      preview: Schema.String.check(
        Schema.isMaxLength(AGENT_CONTROL_QUEUED_MESSAGE_PREVIEW_MAX_CHARS),
      ),
    }),
  ).check(Schema.isMaxLength(MAX_FOLLOW_UP_QUEUE_ENTRIES)),
}).pipe(rejectExcessProperties);
export type AgentControlRemoveQueuedMessagesPlan = typeof AgentControlRemoveQueuedMessagesPlan.Type;

/** A connected app runs one command in a thread's folder, in a terminal of the thread. */
export const AgentControlRunCommandPlan = Schema.Struct({
  kind: Schema.Literal("runCommand"),
  threadId: ThreadId,
  command: HubAppCommandLine,
  /** The thread's folder when it was asked for; it runs nowhere else. */
  cwd: TrimmedNonEmptyString,
}).pipe(rejectExcessProperties);
export type AgentControlRunCommandPlan = typeof AgentControlRunCommandPlan.Type;

export const AgentControlActionPlan = Schema.Union([
  AgentControlCreateThreadsPlan,
  AgentControlSendMessagePlan,
  AgentControlInterruptThreadPlan,
  AgentControlUpdateThreadPlan,
  AgentControlLinkedQueueChangePlan,
  AgentControlRemoveQueuedMessagesPlan,
  AgentControlRunCommandPlan,
  AgentControlCreateProjectPlan,
  AgentControlUpdateProjectPlan,
  AgentControlRemoveProjectPlan,
  AgentControlCreateWorktreePlan,
  AgentControlWorkspaceLifecyclePlan,
  AgentControlChangeSettingsPlan,
  AgentControlCreateAutomationPlan,
  AgentControlUpdateAutomationPlan,
  AgentControlCancelAutomationPlan,
  AgentControlAutomationRunPlan,
  AgentControlDeviceActionPlan,
  AgentControlDeviceControlConsentPlan,
  AgentControlTerminalControlConsentPlan,
  AgentControlDeleteLocalTaskPlan,
  AgentControlPullRequestWatchPlan,
  AgentControlWorktreeHandoffPlan,
  AgentControlImportProjectPlan,
  AgentControlCopyProjectToNodePlan,
  AgentControlPullRequestActionPlan,
]);
export type AgentControlActionPlan = typeof AgentControlActionPlan.Type;

// ── Digest, risk tags, prompt summary ─────────────────────────────────

/** sha-256 hex over the canonical encoded plan payload. */
export const AgentControlPlanDigest = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[a-f0-9]{64}$/),
);
export type AgentControlPlanDigest = typeof AgentControlPlanDigest.Type;

/** Open branded risk-tag slug; same forward-compat rules as capabilities. */
export const AgentControlRiskTag = agentControlSlug.pipe(Schema.brand("AgentControlRiskTag"));
export type AgentControlRiskTag = typeof AgentControlRiskTag.Type;

export const AGENT_CONTROL_RISK_TAGS = {
  createsThreads: /* @__PURE__ */ AgentControlRiskTag.make("creates-threads"),
  startsProviderTurn: /* @__PURE__ */ AgentControlRiskTag.make("starts-provider-turn"),
  interruptsThread: /* @__PURE__ */ AgentControlRiskTag.make("interrupts-thread"),
  modifiesThreadMetadata: /* @__PURE__ */ AgentControlRiskTag.make("modifies-thread-metadata"),
  createsProject: /* @__PURE__ */ AgentControlRiskTag.make("creates-project"),
  modifiesProjectMetadata: /* @__PURE__ */ AgentControlRiskTag.make("modifies-project-metadata"),
  removesProject: /* @__PURE__ */ AgentControlRiskTag.make("removes-project"),
  workspaceLifecycle: /* @__PURE__ */ AgentControlRiskTag.make("workspace-lifecycle"),
  removesThreads: /* @__PURE__ */ AgentControlRiskTag.make("removes-threads"),
  changesSettings: /* @__PURE__ */ AgentControlRiskTag.make("changes-settings"),
  sharedLocalCheckout: /* @__PURE__ */ AgentControlRiskTag.make("shared-local-checkout"),
  elevatedRuntimeMode: /* @__PURE__ */ AgentControlRiskTag.make("elevated-runtime-mode"),
  createsAutomation: /* @__PURE__ */ AgentControlRiskTag.make("creates-automation"),
  modifiesAutomation: /* @__PURE__ */ AgentControlRiskTag.make("modifies-automation"),
  cancelsAutomation: /* @__PURE__ */ AgentControlRiskTag.make("cancels-automation"),
  scheduledRun: /* @__PURE__ */ AgentControlRiskTag.make("scheduled-run"),
  deviceMutation: /* @__PURE__ */ AgentControlRiskTag.make("device-mutation"),
  deviceLifecycle: /* @__PURE__ */ AgentControlRiskTag.make("device-lifecycle"),
  deviceOpenWorld: /* @__PURE__ */ AgentControlRiskTag.make("device-open-world"),
  /** The agent may type into, run commands in and interrupt a terminal the user opened. */
  terminalInput: /* @__PURE__ */ AgentControlRiskTag.make("terminal-input"),
  removesLocalTask: /* @__PURE__ */ AgentControlRiskTag.make("removes-local-task"),
  /** The action changes another node than the one the agent runs on. */
  crossNode: /* @__PURE__ */ AgentControlRiskTag.make("cross-node"),
  /** A setup command or a follow-up agent thread runs on the destination. */
  runsCommands: /* @__PURE__ */ AgentControlRiskTag.make("runs-commands"),
  /** Unpushed commits or uncommitted changes leave the source node. */
  copiesWorkspaceContent: /* @__PURE__ */ AgentControlRiskTag.make("copies-workspace-content"),
  /** Posts to or changes a pull request on the forge, where other people see it. */
  forgeWrite: /* @__PURE__ */ AgentControlRiskTag.make("forge-write"),
  /** Merges code into the pull request's base branch. */
  mergesPullRequest: /* @__PURE__ */ AgentControlRiskTag.make("merges-pull-request"),
} as const;

/**
 * Audit-safe compact summary shown on approval cards and retained in audit
 * rows. Never a full prompt: bounded, and produced server-side.
 */
export const AGENT_CONTROL_PROMPT_SUMMARY_MAX_CHARS = 500;
export const AgentControlPromptSummary = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_PROMPT_SUMMARY_MAX_CHARS),
);
export type AgentControlPromptSummary = typeof AgentControlPromptSummary.Type;

// ── Result and error envelopes ────────────────────────────────────────

export const AGENT_CONTROL_ERROR_MESSAGE_MAX_CHARS = 2_000;
export const AgentControlResultMessage = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_CONTROL_ERROR_MESSAGE_MAX_CHARS),
);

/** Open branded error-code slug; same forward-compat rules as capabilities. */
export const AgentControlErrorCode = agentControlSlug.pipe(Schema.brand("AgentControlErrorCode"));
export type AgentControlErrorCode = typeof AgentControlErrorCode.Type;

export const AGENT_CONTROL_ERROR_CODES = {
  rejected: /* @__PURE__ */ AgentControlErrorCode.make("rejected"),
  expired: /* @__PURE__ */ AgentControlErrorCode.make("expired"),
  cancelled: /* @__PURE__ */ AgentControlErrorCode.make("cancelled"),
  duplicateRequest: /* @__PURE__ */ AgentControlErrorCode.make("duplicate-request"),
  revalidationFailed: /* @__PURE__ */ AgentControlErrorCode.make("revalidation-failed"),
  executionFailed: /* @__PURE__ */ AgentControlErrorCode.make("execution-failed"),
  featureDisabled: /* @__PURE__ */ AgentControlErrorCode.make("feature-disabled"),
  capabilityDenied: /* @__PURE__ */ AgentControlErrorCode.make("capability-denied"),
  deviceUnsupportedPlatform: /* @__PURE__ */ AgentControlErrorCode.make(
    "device.unsupported-platform",
  ),
  deviceSetupRequired: /* @__PURE__ */ AgentControlErrorCode.make("device.setup-required"),
  deviceUnavailable: /* @__PURE__ */ AgentControlErrorCode.make("device.unavailable"),
  deviceBootLimitReached: /* @__PURE__ */ AgentControlErrorCode.make("device.boot-limit-reached"),
  deviceAttachTimeout: /* @__PURE__ */ AgentControlErrorCode.make("device.attach-timeout"),
  deviceStaleState: /* @__PURE__ */ AgentControlErrorCode.make("device.stale-state"),
  deviceInvalidInput: /* @__PURE__ */ AgentControlErrorCode.make("device.invalid-input"),
  deviceRecordingFailed: /* @__PURE__ */ AgentControlErrorCode.make("device.recording-failed"),
  deviceOperationFailed: /* @__PURE__ */ AgentControlErrorCode.make("device.operation-failed"),
} as const;

export const AgentControlErrorEnvelope = Schema.Struct({
  code: AgentControlErrorCode,
  message: AgentControlResultMessage,
  /** Whether a fresh request (with a new request id) could succeed. */
  retryable: Schema.Boolean,
});
export type AgentControlErrorEnvelope = typeof AgentControlErrorEnvelope.Type;

export const AgentControlDispatchedCommandReceipt = Schema.Struct({
  commandId: CommandId,
  commandType: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  sequence: NonNegativeInt,
});
export type AgentControlDispatchedCommandReceipt = typeof AgentControlDispatchedCommandReceipt.Type;

/** Audit-safe device execution evidence; never contains content, URLs, text, or paths. */
export const AgentControlDeviceExecutionMetadata = Schema.Struct({
  actionKind: AgentControlActionKind,
  threadId: ThreadId,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  udid: DeviceUdid,
});
export type AgentControlDeviceExecutionMetadata = typeof AgentControlDeviceExecutionMetadata.Type;

export const AgentControlExecutionReceipt = Schema.Struct({
  workspaceLifecycle: Schema.optional(
    Schema.Struct({
      completedSteps: Schema.Array(Schema.String),
    }),
  ),
  operationId: AgentControlOperationId,
  commands: Schema.Array(AgentControlDispatchedCommandReceipt),
  affectedThreadIds: Schema.Array(ThreadId),
  affectedProjectIds: Schema.optional(Schema.Array(ProjectId)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  worktreeIds: Schema.Array(WorktreeId),
  affectedAutomationIds: Schema.optional(Schema.Array(AgentControlAutomationId)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  automationRunId: Schema.optional(AgentControlAutomationRunId),
  device: Schema.optional(AgentControlDeviceExecutionMetadata),
  delivery: Schema.optional(Schema.Literals(["queued", "steered", "queued-after-steer-fallback"])),
  /** `removeQueuedMessages`: the ones it removed. */
  removedMessageIds: Schema.optional(Schema.Array(MessageId)),
  interrupt: Schema.optional(
    Schema.Struct({
      requestedTurnId: Schema.NullOr(TurnId),
      settledStatus: OrchestrationSessionStatus,
      settledActiveTurnId: Schema.NullOr(TurnId),
    }),
  ),
  worktreeHandoff: Schema.optional(AgentControlWorktreeHandoffOutcome),
  compensation: Schema.optional(
    Schema.Struct({
      attempted: Schema.Boolean,
      completed: Schema.Boolean,
    }),
  ),
});
export type AgentControlExecutionReceipt = typeof AgentControlExecutionReceipt.Type;

/** How a project's setup command ended, as the import that ran it reported. */
export const AgentControlProjectSetupOutcome = Schema.Struct({
  status: Schema.Literals(["succeeded", "failed"]),
  /** "Exit code 0", "The command exited with code 1", why it could not start. */
  detail: Schema.NullOr(AgentControlResultMessage),
});
export type AgentControlProjectSetupOutcome = typeof AgentControlProjectSetupOutcome.Type;

/** Where an `importProject` or `copyProjectToNode` put the project, and how its setup went. */
export const AgentControlProjectCopyOutcome = Schema.Struct({
  /** The project folder on the node that has it (this node for an import). */
  path: AgentControlWorkspaceRoot,
  /** Null when no setup command ran. */
  setup: Schema.NullOr(AgentControlProjectSetupOutcome),
  /** The setup thread the import started there, when one started. */
  followUpThreadId: Schema.NullOr(ThreadId),
  /** What the import warned about (a setup that failed, changes left behind), at most 20. */
  warnings: Schema.Array(AgentControlResultMessage).check(Schema.isMaxLength(20)),
});
export type AgentControlProjectCopyOutcome = typeof AgentControlProjectCopyOutcome.Type;

export const AgentControlCompletedResult = Schema.Struct({
  outcome: Schema.Literal("completed"),
  createdThreadIds: Schema.optional(Schema.Array(ThreadId)),
  /** Projects created on this node only. */
  createdProjectIds: Schema.optional(Schema.Array(ProjectId)),
  /** The project a cross-node copy created on another node. */
  remoteProject: Schema.optional(
    Schema.Struct({
      environmentId: EnvironmentId,
      projectId: ProjectId,
    }),
  ),
  /** A project import's or cross-node copy's folder, setup outcome and setup thread. */
  projectCopy: Schema.optional(AgentControlProjectCopyOutcome),
  execution: Schema.optional(AgentControlExecutionReceipt),
  detail: Schema.optional(AgentControlResultMessage),
  completedAt: IsoDateTime,
});
export type AgentControlCompletedResult = typeof AgentControlCompletedResult.Type;

export const AgentControlFailedResult = Schema.Struct({
  outcome: Schema.Literal("failed"),
  error: AgentControlErrorEnvelope,
  execution: Schema.optional(AgentControlExecutionReceipt),
  failedAt: IsoDateTime,
});
export type AgentControlFailedResult = typeof AgentControlFailedResult.Type;

/** Terminal receipt readable by the originating MCP client. */
export const AgentControlResultEnvelope = Schema.Union([
  AgentControlCompletedResult,
  AgentControlFailedResult,
]);
export type AgentControlResultEnvelope = typeof AgentControlResultEnvelope.Type;

// ── Proposals ─────────────────────────────────────────────────────────

export const AgentControlProposalStatus = Schema.Literals([
  "pending-user-approval",
  "approved",
  "rejected",
  "expired",
  "executing",
  "completed",
  "failed",
  "cancelled",
]);
export type AgentControlProposalStatus = typeof AgentControlProposalStatus.Type;

/**
 * Immutable approval proposal. Accepting a proposal authorizes only its
 * `planDigest` — the plan payload and digest are written once and never
 * updated; a changed plan requires a new request.
 */
/** Independent of command-dispatch receipts. No provider exactly-once guarantee. */
export const AgentControlCompletionReturn = Schema.Struct({
  revision: NonNegativeInt.pipe(Schema.withDecodingDefault(Effect.succeed(0))),
  childThreadId: ThreadId,
  initialMessageId: MessageId,
  parentThreadId: ThreadId,
  parentTurnId: TurnId,
  childTurnId: Schema.NullOr(TurnId),
  status: Schema.Literals([
    "waiting",
    "ready",
    "dispatching",
    "delivered",
    "blocked",
    "cancelled",
    "failed",
    "uncertain",
  ]),
  detail: Schema.String.check(Schema.isMaxLength(512)),
  updatedAt: IsoDateTime,
});
export type AgentControlCompletionReturn = typeof AgentControlCompletionReturn.Type;

export const AgentControlProposal = Schema.Struct({
  completionReturns: Schema.optional(Schema.Array(AgentControlCompletionReturn)),
  proposalId: AgentControlProposalId,
  requestId: AgentControlRequestId,
  principal: AgentControlPrincipal,
  planVersion: Schema.Literal(AGENT_CONTROL_PLAN_VERSION),
  plan: AgentControlActionPlan,
  planDigest: AgentControlPlanDigest,
  riskTags: Schema.Array(AgentControlRiskTag),
  promptSummary: Schema.NullOr(AgentControlPromptSummary),
  status: AgentControlProposalStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  expiresAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
  result: Schema.NullOr(AgentControlResultEnvelope),
});
export type AgentControlProposal = typeof AgentControlProposal.Type;

// ── Approval queue and RPC surface ────────────────────────────────────

/**
 * Stable, bounded lifecycle receipt for one proposal: identifiers, status,
 * digest, risk tags, timing, and the terminal result envelope. This is the
 * shape future MCP read/wait tools return to the originating agent — never
 * the plan payload or prompt text.
 */
export const AgentControlProposalReceipt = Schema.Struct({
  completionReturns: Schema.optional(Schema.Array(AgentControlCompletionReturn)),
  proposalId: AgentControlProposalId,
  requestId: AgentControlRequestId,
  actionKind: AgentControlActionKind,
  planDigest: AgentControlPlanDigest,
  riskTags: Schema.Array(AgentControlRiskTag),
  status: AgentControlProposalStatus,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  expiresAt: IsoDateTime,
  decidedAt: Schema.NullOr(IsoDateTime),
  result: Schema.NullOr(AgentControlResultEnvelope),
});
export type AgentControlProposalReceipt = typeof AgentControlProposalReceipt.Type;

/**
 * Queue snapshot: non-terminal proposals and pending completion returns, plus a bounded
 * terminal history (newest first). `revision` is the server's per-process
 * monotonic change counter at snapshot time — it orders proposal events
 * within one subscription and is NOT durable across server restarts; every
 * snapshot resets the client's dedupe baseline.
 */
export const AgentControlProposalQueue = Schema.Struct({
  revision: NonNegativeInt,
  active: Schema.Array(AgentControlProposal),
  recent: Schema.Array(AgentControlProposal),
});
export type AgentControlProposalQueue = typeof AgentControlProposalQueue.Type;

/**
 * Sent by clients that decode proposals through the plan view below. Without it
 * the server leaves out every proposal whose kind is not in
 * `AGENT_CONTROL_LEGACY_PLAN_KINDS`, because older clients decode the closed plan
 * union and drop their whole queue on the first kind they do not know. Older
 * servers ignore the key.
 */
export const AgentControlPlanViewMode = Schema.Literal("tolerant");
export type AgentControlPlanViewMode = typeof AgentControlPlanViewMode.Type;

export const AgentControlListProposalsInput = Schema.Struct({
  /** Capped server-side at `AGENT_CONTROL_QUEUE_ACTIVE_LIMIT_MAX`. */
  activeLimit: Schema.optional(PositiveInt),
  /** Capped server-side at `AGENT_CONTROL_QUEUE_RECENT_LIMIT_MAX`. */
  recentLimit: Schema.optional(PositiveInt),
  planView: Schema.optional(AgentControlPlanViewMode),
});
export type AgentControlListProposalsInput = typeof AgentControlListProposalsInput.Type;

export const AgentControlGetProposalInput = Schema.Struct({
  proposalId: AgentControlProposalId,
  /** Without it a proposal of a non-legacy kind reads as `{ proposal: null }`. */
  planView: Schema.optional(AgentControlPlanViewMode),
});
export type AgentControlGetProposalInput = typeof AgentControlGetProposalInput.Type;

/**
 * How a subscriber wants delegated-return transitions: `receipt` asks for
 * `completionReturns` events carrying only the changed per-child receipts once
 * the subscriber holds the proposal. Absent: every transition republishes the
 * whole proposal. A node that predates the option ignores it and keeps sending
 * whole proposals, which receipt-capable clients still apply.
 */
export const AgentControlReturnUpdatesMode = Schema.Literal("receipt");
export type AgentControlReturnUpdatesMode = typeof AgentControlReturnUpdatesMode.Type;

export const AgentControlSubscribeProposalsInput = Schema.Struct({
  planView: Schema.optional(AgentControlPlanViewMode),
  returnUpdates: Schema.optional(AgentControlReturnUpdatesMode),
});
export type AgentControlSubscribeProposalsInput = typeof AgentControlSubscribeProposalsInput.Type;

export const AgentControlGetProposalResult = /* @__PURE__ */ Schema.Struct({
  proposal: Schema.NullOr(AgentControlProposal),
});
export type AgentControlGetProposalResult = typeof AgentControlGetProposalResult.Type;

export const AgentControlDecideProposalInput = Schema.Struct({
  proposalId: AgentControlProposalId,
});
export type AgentControlDecideProposalInput = typeof AgentControlDecideProposalInput.Type;

/**
 * Binds a client-executed proposal to the approving client. The client mints
 * the id and keeps it; the node stores only its hash and never shows it.
 */
export const AgentControlClientExecutorId = UuidV4.pipe(
  Schema.brand("AgentControlClientExecutorId"),
);
export type AgentControlClientExecutorId = typeof AgentControlClientExecutorId.Type;

/**
 * Accepting a client-executed kind (`AGENT_CONTROL_CLIENT_EXECUTED_PLAN_KINDS`)
 * requires `executeOnClient`; every other kind ignores it. Re-accepting with the
 * same executor returns the current receipt, a different one fails `conflict`.
 */
export const AgentControlAcceptProposalInput = Schema.Struct({
  proposalId: AgentControlProposalId,
  executeOnClient: Schema.optional(
    Schema.Struct({ executorId: AgentControlClientExecutorId }).pipe(rejectExcessProperties),
  ),
});
export type AgentControlAcceptProposalInput = typeof AgentControlAcceptProposalInput.Type;

// ── Wire-only tolerant views ──────────────────────────────────────────
//
// The node keeps `AgentControlProposal`, `AgentControlActionPlan` and
// `AgentControlActionKind` strict. Only the RPC success schemas of the
// proposal reads, the stream and the decisions use these views, so a plan kind
// a client does not know decodes as `unsupported` (rendered as "update Ryco to
// review this request", Reject only) instead of failing the whole stream.

/** A plan this build cannot decode. It is never accepted from this client. */
export const AgentControlUnsupportedPlan = Schema.Struct({
  kind: Schema.Literal("unsupported"),
  /** The kind the node sent. */
  originalKind: Schema.String,
});
export type AgentControlUnsupportedPlan = typeof AgentControlUnsupportedPlan.Type;

/** Any other `{ kind: string, … }` object, kept only as its kind. */
const AgentControlUnknownPlan = Schema.StructWithRest(Schema.Struct({ kind: Schema.String }), [
  Schema.Record(Schema.String, Schema.Unknown),
]).pipe(
  Schema.decodeTo(
    AgentControlUnsupportedPlan,
    SchemaTransformation.transform({
      decode: (plan) => ({ kind: "unsupported" as const, originalKind: plan.kind }),
      encode: (plan) => ({ kind: plan.originalKind }),
    }),
  ),
);

export const AgentControlPlanView = Schema.Union([AgentControlActionPlan, AgentControlUnknownPlan]);
export type AgentControlPlanView = typeof AgentControlPlanView.Type;

export const AgentControlProposalView = AgentControlProposal.mapFields(
  Struct.assign({ plan: AgentControlPlanView }),
);
export type AgentControlProposalView = typeof AgentControlProposalView.Type;

export const AgentControlProposalReceiptView = AgentControlProposalReceipt.mapFields(
  Struct.assign({ actionKind: Schema.Union([AgentControlActionKind, Schema.String]) }),
);
export type AgentControlProposalReceiptView = typeof AgentControlProposalReceiptView.Type;

export const AgentControlProposalQueueView = Schema.Struct({
  revision: NonNegativeInt,
  active: Schema.Array(AgentControlProposalView),
  recent: Schema.Array(AgentControlProposalView),
});
export type AgentControlProposalQueueView = typeof AgentControlProposalQueueView.Type;

export const AgentControlGetProposalResultView = Schema.Struct({
  proposal: Schema.NullOr(AgentControlProposalView),
});
export type AgentControlGetProposalResultView = typeof AgentControlGetProposalResultView.Type;

export const AgentControlProposalStreamSnapshotEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("snapshot"),
  queue: AgentControlProposalQueue,
});
export type AgentControlProposalStreamSnapshotEvent =
  typeof AgentControlProposalStreamSnapshotEvent.Type;

/**
 * One proposal creation or transition. The full proposal document is the
 * payload — clients upsert by `proposalId` and never let a proposal move
 * backward through the one-way status progression, so replayed, duplicated,
 * or reordered deliveries are harmless.
 */
export const AgentControlProposalStreamProposalEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("proposal"),
  revision: NonNegativeInt,
  proposal: AgentControlProposal,
});
export type AgentControlProposalStreamProposalEvent =
  typeof AgentControlProposalStreamProposalEvent.Type;

/**
 * Delegated-return transitions of one proposal the subscriber already holds,
 * sent only to subscribers that asked for `returnUpdates: "receipt"`. Each
 * entry is the child's whole current return (keyed by proposal + child, with
 * its durable per-child revision), so a client applies it exactly like the
 * same return inside a whole proposal: a lower or equal revision loses. The
 * proposal's plan, digest and status never travel here; a status change
 * always arrives as a `proposal` event. A client that does not hold the
 * proposal reads it with `getProposal` instead of guessing.
 */
export const AgentControlProposalStreamCompletionReturnsEvent = Schema.Struct({
  version: Schema.Literal(1),
  type: Schema.Literal("completionReturns"),
  revision: NonNegativeInt,
  proposalId: AgentControlProposalId,
  /** The proposal's `updatedAt` after these returns. */
  updatedAt: IsoDateTime,
  completionReturns: Schema.Array(AgentControlCompletionReturn).check(Schema.isMinLength(1)),
});
export type AgentControlProposalStreamCompletionReturnsEvent =
  typeof AgentControlProposalStreamCompletionReturnsEvent.Type;

export const AgentControlProposalStreamEvent = /* @__PURE__ */ Schema.Union([
  AgentControlProposalStreamSnapshotEvent,
  AgentControlProposalStreamProposalEvent,
  AgentControlProposalStreamCompletionReturnsEvent,
]);
export type AgentControlProposalStreamEvent = typeof AgentControlProposalStreamEvent.Type;

export const AgentControlProposalStreamSnapshotEventView =
  AgentControlProposalStreamSnapshotEvent.mapFields(
    Struct.assign({ queue: AgentControlProposalQueueView }),
  );
export type AgentControlProposalStreamSnapshotEventView =
  typeof AgentControlProposalStreamSnapshotEventView.Type;

export const AgentControlProposalStreamProposalEventView =
  AgentControlProposalStreamProposalEvent.mapFields(
    Struct.assign({ proposal: AgentControlProposalView }),
  );
export type AgentControlProposalStreamProposalEventView =
  typeof AgentControlProposalStreamProposalEventView.Type;

/** What `agentControl.subscribeProposals` sends on the wire. */
export const AgentControlProposalStreamEventView = Schema.Union([
  AgentControlProposalStreamSnapshotEventView,
  AgentControlProposalStreamProposalEventView,
  AgentControlProposalStreamCompletionReturnsEvent,
]);
export type AgentControlProposalStreamEventView = typeof AgentControlProposalStreamEventView.Type;

/**
 * Bounded RPC failure for the approval surface. Carries only the decision
 * outcome category and, on decision conflicts, the proposal's actual status
 * — never plan payloads, prompt text, or other resource details.
 */
export const AgentControlRpcErrorCode = Schema.Literals([
  "disabled",
  "not-found",
  "expired",
  "conflict",
  "unsupported",
  "storage",
]);
export type AgentControlRpcErrorCode = typeof AgentControlRpcErrorCode.Type;

export class AgentControlRpcError extends Schema.TaggedError<AgentControlRpcError>()(
  "AgentControlRpcError",
  {
    code: AgentControlRpcErrorCode,
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_CONTROL_ERROR_MESSAGE_MAX_CHARS)),
    /** The proposal's actual status when a decision lost to another actor. */
    status: Schema.optional(AgentControlProposalStatus),
  },
) {}

// ── Operations ────────────────────────────────────────────────────────

export const AgentControlOperationStatus = /* @__PURE__ */ Schema.Literals([
  "pending",
  "running",
  "compensating",
  "completed",
  "failed",
  "cancelled",
]);
export type AgentControlOperationStatus = typeof AgentControlOperationStatus.Type;

export const AGENT_CONTROL_TERMINAL_OPERATION_STATUSES: ReadonlyArray<AgentControlOperationStatus> =
  ["completed", "failed", "cancelled"];

/** A worktree an operation created and still owns: compensation removes it. */
export const AgentControlOwnedWorktree = Schema.Struct({
  worktreeId: WorktreeId,
  projectId: ProjectId,
  branch: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  checkoutPath: TrimmedNonEmptyString,
});
export type AgentControlOwnedWorktree = typeof AgentControlOwnedWorktree.Type;

/**
 * Resources an operation has created so far. Persisted so restart recovery
 * can prove operation ownership (e.g. of a preflighted worktree) and either
 * clean up safely or surface a clearly terminal failure.
 */
export const AgentControlOperationResources = Schema.Struct({
  projectIds: Schema.optional(Schema.Array(ProjectId)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  automationIds: Schema.optional(Schema.Array(AgentControlAutomationId)).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  automationRunId: Schema.optional(AgentControlAutomationRunId),
  threadIds: Schema.Array(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  ownedThreadIds: Schema.Array(ThreadId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  worktreeIds: Schema.Array(WorktreeId).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
  ownedWorktrees: Schema.Array(AgentControlOwnedWorktree).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type AgentControlOperationResources = typeof AgentControlOperationResources.Type;

/**
 * A client-executed operation's binding to the client that approved it. Only
 * the executor id's hash is kept, and none of it reaches the proposal stream.
 */
export const AgentControlClientExecutionState = Schema.Struct({
  /** sha-256 hex of the `AgentControlClientExecutorId`. */
  executorIdHash: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  /** The operation fails when no report arrives by then; `started` extends it. */
  deadlineAt: IsoDateTime,
  importId: Schema.NullOr(ProjectImportId),
  targetEnvironmentId: AgentControlNodeEnvironmentId,
});
export type AgentControlClientExecutionState = typeof AgentControlClientExecutionState.Type;

/**
 * The worktree a handoff gave its chat, recorded when the operation gives up owning it: restart
 * recovery finishes the move when the chat points at it, or takes it back and removes it.
 */
export const AgentControlHandoffWorktree = Schema.Struct({
  ...AgentControlOwnedWorktree.fields,
  /** The outcome's base (`origin/<base>` when started from origin). */
  baseRef: AgentControlGitRefName,
});
export type AgentControlHandoffWorktree = typeof AgentControlHandoffWorktree.Type;

export const AgentControlOperationState = Schema.Struct({
  completedSteps: Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(128))).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  resources: AgentControlOperationResources.pipe(
    Schema.withDecodingDefault(
      Effect.succeed({
        projectIds: [],
        automationIds: [],
        threadIds: [],
        ownedThreadIds: [],
        worktreeIds: [],
        ownedWorktrees: [],
      }),
    ),
  ),
  commandReceipts: Schema.Array(AgentControlDispatchedCommandReceipt).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  delivery: Schema.optional(Schema.Literals(["queued", "steered", "queued-after-steer-fallback"])),
  /** `removeQueuedMessages`: the ones it removed. */
  removedMessageIds: Schema.optional(Schema.Array(MessageId)),
  interrupt: Schema.optional(
    Schema.Struct({
      requestedTurnId: Schema.NullOr(TurnId),
      settledStatus: OrchestrationSessionStatus,
      settledActiveTurnId: Schema.NullOr(TurnId),
    }),
  ),
  worktreeHandoff: Schema.optional(AgentControlWorktreeHandoffOutcome),
  handoffWorktree: Schema.optional(AgentControlHandoffWorktree),
  compensation: Schema.optional(
    Schema.Struct({ attempted: Schema.Boolean, completed: Schema.Boolean }),
  ),
  note: Schema.optional(AgentControlResultMessage),
  device: Schema.optional(AgentControlDeviceExecutionMetadata),
  clientExecution: Schema.optional(AgentControlClientExecutionState),
});
export type AgentControlOperationState = typeof AgentControlOperationState.Type;

/**
 * Durable execution record for an accepted proposal. Exactly one operation
 * exists per proposal; its monotonic state and resource evidence are what
 * restart recovery replays.
 */
export const AgentControlOperation = /* @__PURE__ */ Schema.Struct({
  operationId: AgentControlOperationId,
  proposalId: AgentControlProposalId,
  actionKind: AgentControlActionKind,
  status: AgentControlOperationStatus,
  attempt: NonNegativeInt,
  state: AgentControlOperationState,
  result: Schema.NullOr(AgentControlResultEnvelope),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type AgentControlOperation = typeof AgentControlOperation.Type;

// ── Durable automation lifecycle ──────────────────────────────────────

export const AgentControlAutomation = Schema.Struct({
  automationId: AgentControlAutomationId,
  principal: AgentControlPrincipal,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  definition: AgentControlAutomationDefinition,
  revision: PositiveInt,
  enabled: Schema.Boolean,
  cancelled: Schema.Boolean,
  cancelledAt: Schema.NullOr(IsoDateTime),
  nextRunAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
}).pipe(rejectExcessProperties);
export type AgentControlAutomation = typeof AgentControlAutomation.Type;

export const AgentControlAutomationRunStatus = Schema.Literals([
  "materializing",
  "pending-approval",
  "approved",
  "executing",
  "completed",
  "failed",
  "rejected",
  "expired",
  "cancelled",
]);
export type AgentControlAutomationRunStatus = typeof AgentControlAutomationRunStatus.Type;

export const AGENT_CONTROL_ACTIVE_AUTOMATION_RUN_STATUSES: ReadonlyArray<AgentControlAutomationRunStatus> =
  ["materializing", "pending-approval", "approved", "executing"];

export const AgentControlAutomationRun = Schema.Struct({
  runId: AgentControlAutomationRunId,
  automationId: AgentControlAutomationId,
  automationRevision: PositiveInt,
  projectId: ProjectId,
  providerInstanceId: ProviderInstanceId,
  scheduledFor: IsoDateTime,
  coalescedOccurrences: NonNegativeInt,
  status: AgentControlAutomationRunStatus,
  proposalId: Schema.NullOr(AgentControlProposalId),
  safeFailureDetail: Schema.NullOr(
    TrimmedNonEmptyString.check(
      Schema.isMaxLength(AGENT_CONTROL_AUTOMATION_SAFE_FAILURE_MAX_CHARS),
    ),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  completedAt: Schema.NullOr(IsoDateTime),
}).pipe(rejectExcessProperties);
export type AgentControlAutomationRun = typeof AgentControlAutomationRun.Type;

// ── Paired external MCP integrations ─────────────────────────────────

export const AGENT_CONTROL_EXTERNAL_CREDENTIAL_AUDIENCE = "external-mcp" as const;
export const AGENT_CONTROL_EXTERNAL_PAIRING_CODE_TTL_MS = 10 * 60_000;
export const AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS = 15 * 60_000;
export const AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX = 600;
export const AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX = 10;

export const AgentControlExternalClientKind = Schema.Literals([
  "codex",
  "claude-code",
  "claude-desktop",
  "generic-mcp",
]);
export type AgentControlExternalClientKind = typeof AgentControlExternalClientKind.Type;

export const AgentControlExternalProjectScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({
    kind: Schema.Literal("selected"),
    projectIds: Schema.Array(ProjectId).check(Schema.isMaxLength(500)),
  }),
]);
export type AgentControlExternalProjectScope = typeof AgentControlExternalProjectScope.Type;

export const AgentControlExternalPairingState = Schema.Literals(["unpaired", "pending", "paired"]);
export type AgentControlExternalPairingState = typeof AgentControlExternalPairingState.Type;

/** Public integration view. Credential and pairing-code hashes never cross this contract. */
export const AgentControlExternalIntegration = Schema.Struct({
  integrationId: AgentControlIntegrationId,
  displayName: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  clientKind: AgentControlExternalClientKind,
  projectScope: AgentControlExternalProjectScope,
  capabilities: Schema.Array(AgentControlCapability).check(Schema.isMaxLength(32)),
  rateLimitPerMinute: PositiveInt.check(
    Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX),
  ),
  activeTaskLimit: PositiveInt.check(
    Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX),
  ),
  activeTaskCount: NonNegativeInt,
  expiresAt: Schema.NullOr(IsoDateTime),
  revokedAt: Schema.NullOr(IsoDateTime),
  pairingState: AgentControlExternalPairingState,
  pairingCodeExpiresAt: Schema.NullOr(IsoDateTime),
  pairedAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lastUsedAt: Schema.NullOr(IsoDateTime),
  /**
   * Set for a connected app (`docs/hub-apps.md`): the Hub's id for it. The node keeps it from the
   * app's first request; it has no credential here, and its access follows the Hub's.
   */
  hubConnectionId: Schema.optionalKey(HubAppConnectionId),
  /** The connected app's brand, only while the node works on one of its requests. */
  hubAppBrand: Schema.optionalKey(HubAppBrand),
});
export type AgentControlExternalIntegration = typeof AgentControlExternalIntegration.Type;

export const AgentControlExternalTopology = Schema.Struct({
  available: Schema.Boolean,
  reason: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
});
export type AgentControlExternalTopology = typeof AgentControlExternalTopology.Type;

/** Safe local bridge invocation. It contains paths and an integration id, never a credential. */
export const AgentControlExternalBridgeCommand = Schema.Struct({
  command: TrimmedNonEmptyString,
  args: Schema.Array(Schema.String),
});
export type AgentControlExternalBridgeCommand = typeof AgentControlExternalBridgeCommand.Type;

export const AgentControlExternalSetup = Schema.Struct({
  electron: Schema.optionalKey(Schema.Boolean),
  pairCommand: AgentControlExternalBridgeCommand,
  serveCommand: AgentControlExternalBridgeCommand,
  configuration: TrimmedNonEmptyString.check(Schema.isMaxLength(16_000)),
});
export type AgentControlExternalSetup = typeof AgentControlExternalSetup.Type;

export const AgentControlExternalIntegrationDetail = Schema.Struct({
  integration: AgentControlExternalIntegration,
  setup: AgentControlExternalSetup,
  topology: AgentControlExternalTopology,
});
export type AgentControlExternalIntegrationDetail =
  typeof AgentControlExternalIntegrationDetail.Type;

export const AgentControlExternalIntegrationCreateInput = Schema.Struct({
  /** Write the credential on the Ryco machine, without a manual pairing code. */
  pairOnHost: Schema.optionalKey(Schema.Boolean),
  displayName: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  clientKind: AgentControlExternalClientKind,
  projectScope: AgentControlExternalProjectScope,
  capabilities: Schema.Array(AgentControlCapability).check(Schema.isMaxLength(32)),
  rateLimitPerMinute: PositiveInt.check(
    Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX),
  ),
  activeTaskLimit: PositiveInt.check(
    Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX),
  ),
  expiresAt: Schema.NullOr(IsoDateTime),
}).pipe(rejectExcessProperties);
export type AgentControlExternalIntegrationCreateInput =
  typeof AgentControlExternalIntegrationCreateInput.Type;

export const AgentControlExternalIntegrationUpdateInput = Schema.Struct({
  integrationId: AgentControlIntegrationId,
  displayName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  clientKind: Schema.optional(AgentControlExternalClientKind),
  projectScope: Schema.optional(AgentControlExternalProjectScope),
  capabilities: Schema.optional(Schema.Array(AgentControlCapability).check(Schema.isMaxLength(32))),
  rateLimitPerMinute: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX)),
  ),
  activeTaskLimit: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX)),
  ),
  expiresAt: Schema.optional(Schema.NullOr(IsoDateTime)),
}).pipe(rejectExcessProperties);
export type AgentControlExternalIntegrationUpdateInput =
  typeof AgentControlExternalIntegrationUpdateInput.Type;

export const AgentControlExternalIntegrationIdInput = Schema.Struct({
  integrationId: AgentControlIntegrationId,
});
export type AgentControlExternalIntegrationIdInput =
  typeof AgentControlExternalIntegrationIdInput.Type;

export const AgentControlExternalIntegrationListResult = Schema.Struct({
  integrations: Schema.Array(AgentControlExternalIntegrationDetail),
  topology: AgentControlExternalTopology,
});
export type AgentControlExternalIntegrationListResult =
  typeof AgentControlExternalIntegrationListResult.Type;

/** The short-lived code is returned only for a new/resumed pairing ceremony. */
export const AgentControlExternalPairingResult = Schema.Struct({
  detail: AgentControlExternalIntegrationDetail,
  pairingCode: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
});
export type AgentControlExternalPairingResult = typeof AgentControlExternalPairingResult.Type;

export const AgentControlExternalCreateResult = Schema.Struct({
  detail: AgentControlExternalIntegrationDetail,
  pairingCode: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(64))),
});
export type AgentControlExternalCreateResult = typeof AgentControlExternalCreateResult.Type;

export const AgentControlExternalIntegrationMutationResult = Schema.Struct({
  integration: AgentControlExternalIntegration,
});
export type AgentControlExternalIntegrationMutationResult =
  typeof AgentControlExternalIntegrationMutationResult.Type;

export const AgentControlExternalIntegrationDeleteResult = Schema.Struct({
  deleted: Schema.Boolean,
});
export type AgentControlExternalIntegrationDeleteResult =
  typeof AgentControlExternalIntegrationDeleteResult.Type;

export const AgentControlMcpInstallationState = Schema.Literals([
  "planned",
  "credential-written",
  "provider-written",
  "verifying",
  "connected",
  "repair-needed",
  "disconnecting",
  "disconnected",
  "revoked",
]);
export type AgentControlMcpInstallationState = typeof AgentControlMcpInstallationState.Type;

/** Public durable installation view. Native fingerprints and credentials stay server-side. */
export const AgentControlMcpInstallation = Schema.Struct({
  installationId: AgentControlMcpInstallationId,
  integrationId: AgentControlIntegrationId,
  workspaceId: McpWorkspaceId,
  driver: ProviderDriverKind,
  serverName: McpServerName,
  state: AgentControlMcpInstallationState,
  revision: NonNegativeInt,
  lastError: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(500))),
  ownsNativeConfig: Schema.Boolean,
  preservedUserChanges: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  connectedAt: Schema.NullOr(IsoDateTime),
});
export type AgentControlMcpInstallation = typeof AgentControlMcpInstallation.Type;

export const AgentControlMcpInstallationListResult = Schema.Struct({
  installations: Schema.Array(AgentControlMcpInstallation),
});
export type AgentControlMcpInstallationListResult =
  typeof AgentControlMcpInstallationListResult.Type;

export const AgentControlMcpInstallationConnectInput = Schema.Struct({
  workspaceId: McpWorkspaceId,
  displayName: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  projectScope: Schema.optional(AgentControlExternalProjectScope),
  capabilities: Schema.optional(Schema.Array(AgentControlCapability).check(Schema.isMaxLength(32))),
  rateLimitPerMinute: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_RATE_LIMIT_MAX)),
  ),
  activeTaskLimit: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(AGENT_CONTROL_EXTERNAL_ACTIVE_TASK_LIMIT_MAX)),
  ),
  expiresAt: Schema.optional(Schema.NullOr(IsoDateTime)),
}).pipe(rejectExcessProperties);
export type AgentControlMcpInstallationConnectInput =
  typeof AgentControlMcpInstallationConnectInput.Type;

export const AgentControlMcpInstallationIdInput = Schema.Struct({
  installationId: AgentControlMcpInstallationId,
});
export type AgentControlMcpInstallationIdInput = typeof AgentControlMcpInstallationIdInput.Type;

export const AgentControlMcpInstallationMutationResult = Schema.Struct({
  installation: AgentControlMcpInstallation,
});
export type AgentControlMcpInstallationMutationResult =
  typeof AgentControlMcpInstallationMutationResult.Type;

export const AgentControlExternalRpcErrorCode = Schema.Literals([
  "disabled",
  "topology",
  "not-found",
  "invalid",
  "conflict",
  "storage",
]);
export class AgentControlExternalRpcError extends Schema.TaggedError<AgentControlExternalRpcError>()(
  "AgentControlExternalRpcError",
  {
    code: AgentControlExternalRpcErrorCode,
    message: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_CONTROL_ERROR_MESSAGE_MAX_CHARS)),
  },
) {}
