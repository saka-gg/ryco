import { ComputerTurnIntent } from "./computerBeta.ts";
import { ChatMcpAppMetadata } from "./mcpApp.ts";
import { ApprovalResponseIdentity } from "./approvalResponses.ts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { AgentToolOverrides } from "./agentTools.ts";
import * as SchemaIssue from "effect/SchemaIssue";
import * as SchemaTransformation from "effect/SchemaTransformation";
import * as Struct from "effect/Struct";
import { ProviderOptionSelections } from "./model.ts";
import { RepositoryIdentity } from "./environment.ts";
import {
  ApprovalRequestId,
  CheckpointRef,
  CommandId,
  ContextHandoffId,
  EventId,
  ForwardCompatibleUnion,
  IsoDateTime,
  MessageId,
  NonNegativeInt,
  PositiveInt,
  ProjectId,
  ProviderItemId,
  RuntimeSessionId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
  type UnknownUnionMember,
} from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";
import { ComposerSourceControlContext } from "./sourceControl.ts";
import { WorkItemProviderKind, WorkItemState } from "./workItems.ts";
import { ThreadGoal, ThreadGoalEventOrigin, ThreadGoalUpdate } from "./threadGoal.ts";
import { ThreadContinuedElsewherePayload, ThreadForkedActivityPayload } from "./threadFork.ts";
import { StoredThreadTags, THREAD_TAGS_MAX_PER_THREAD, ThreadTag } from "./threadTags.ts";
import {
  StoredThreadWorkGroup,
  WorkGroupPeer,
  WorkGroupStartedBy,
  WorkGroupTitle,
} from "./threadWorkGroup.ts";
import {
  StoredThreadTemporary,
  StoredThreadTemporaryChange,
  TemporaryThreadDeletionReason,
  TemporaryThreadRule,
} from "./temporaryThread.ts";
import {
  ProjectBotMaxConcurrent,
  StoredProjectBot,
  StoredThreadBotMembership,
  StoredThreadBotMembershipChange,
} from "./projectBot.ts";
import { SidebarAutoSettleAfterDays } from "./threadAutoSettlement.ts";
import { DEFAULT_RUNTIME_MODE, RuntimeMode } from "./runtimeMode.ts";
import {
  PullRequestWatchEndReason,
  ThreadPullRequestWatch,
  ThreadPullRequestWatches,
  ThreadPullRequestWatchShell,
} from "./pullRequestWatch.ts";
import { CommandWatchEndReason, ThreadCommandWatch, ThreadCommandWatches } from "./commandWatch.ts";
import {
  IssueState,
  PullRequestState,
  StatusBucket,
  Worktree,
  WorktreeCheckoutRemovalReason,
  WorktreeId,
  WorktreeOrigin,
  WorktreePullRequestLink,
  WorktreePullRequestLinkSource,
} from "./worktree.ts";

export const ORCHESTRATION_WS_METHODS = {
  dispatchCommand: "orchestration.dispatchCommand",
  getWorkflowScript: "orchestration.getWorkflowScript",
  getTaskOutput: "orchestration.getTaskOutput",
  stopBackgroundTask: "orchestration.stopBackgroundTask",
  messageBackgroundTask: "orchestration.messageBackgroundTask",
  getTurnDiff: "orchestration.getTurnDiff",
  getFullThreadDiff: "orchestration.getFullThreadDiff",
  searchThreadMessages: "orchestration.searchThreadMessages",
  getThreadWindow: "orchestration.getThreadWindow",
  getThreadShells: "orchestration.getThreadShells",
  getThreadHistoryPage: "orchestration.getThreadHistoryPage",
  getActivityPayload: "orchestration.getActivityPayload",
  getMessageText: "orchestration.getMessageText",
  setThreadHistoryRecovery: "orchestration.setThreadHistoryRecovery",
  subscribeShell: "orchestration.subscribeShell",
  subscribeThread: "orchestration.subscribeThread",
  subscribeThreadWindow: "orchestration.subscribeThreadWindow",
} as const;

export const CONTEXT_HANDOFF_WS_METHODS = {
  getInspectionSummary: "contextHandoff.getInspectionSummary",
  listInspectionEntries: "contextHandoff.listInspectionEntries",
  readRawPayloadChunk: "contextHandoff.readRawPayloadChunk",
  readExportChunk: "contextHandoff.readExportChunk",
} as const;

export const ProviderApprovalPolicy = Schema.Literals([
  "untrusted",
  "on-failure",
  "on-request",
  "never",
]);
export type ProviderApprovalPolicy = typeof ProviderApprovalPolicy.Type;
export const ProviderSandboxMode = Schema.Literals([
  "read-only",
  "workspace-write",
  "danger-full-access",
]);
export type ProviderSandboxMode = typeof ProviderSandboxMode.Type;

/**
 * `ModelSelection` — selection of a model on a configured provider instance.
 *
 * The routing key is `instanceId` (a user-defined slug identifying one
 * configured provider instance). Drivers, credentials, working-directory
 * bindings, and any other per-instance state are recovered from the
 * runtime registry via the instance id.
 *
 * Wire legacy: persisted selections produced before the driver/instance
 * split carried a `provider: <driver-id>` field instead. The schema absorbs
 * that shape via a pre-decoding transform — `{provider, model}` is promoted
 * to `{instanceId: defaultInstanceIdForDriver(provider), model}`. No
 * post-decode compatibility code lives in the runtime; the transform is the
 * only compat surface.
 */
const ModelSelectionWire = Schema.Struct({
  instanceId: ProviderInstanceId,
  model: TrimmedNonEmptyString,
  options: Schema.optionalKey(ProviderOptionSelections),
});

// Source shape for persisted legacy payloads. Fields are typed as
// `Schema.Unknown` so malformed drafts still make it into the transform and
// fail validation through the target schema (with proper error messages)
// rather than at the source-struct layer where the error is less actionable.
const ModelSelectionSource = Schema.Struct({
  provider: Schema.optional(Schema.Unknown),
  instanceId: Schema.optional(Schema.Unknown),
  model: Schema.Unknown,
  options: Schema.optional(Schema.Unknown),
});

export const ModelSelection = ModelSelectionSource.pipe(
  Schema.decodeTo(
    ModelSelectionWire,
    SchemaTransformation.transformEffect({
      decode: (raw) => {
        // Resolve the routing key: prefer an explicit `instanceId`; fall
        // back to promoting the legacy `provider` slug (the canonical
        // `defaultInstanceIdForDriver` mapping) so persisted rollout-era
        // payloads decode without data loss. The target schema brands the
        // string as `ProviderInstanceId`.
        const instanceIdSource =
          raw.instanceId !== undefined
            ? raw.instanceId
            : typeof raw.provider === "string"
              ? raw.provider
              : undefined;
        const base: Record<string, unknown> = {
          instanceId: instanceIdSource,
          model: raw.model,
        };
        if (raw.options !== undefined) base.options = raw.options;
        return Effect.succeed(base as typeof ModelSelectionWire.Encoded);
      },
      encode: (value) => {
        const base: Record<string, unknown> = {
          model: value.model,
          instanceId: value.instanceId,
        };
        if (value.options !== undefined) base.options = value.options;
        return Effect.succeed(base as typeof ModelSelectionSource.Encoded);
      },
    }),
  ),
);
export type ModelSelection = typeof ModelSelection.Type;

export const CONTEXT_HANDOFF_ACTIVITY_KIND = "context-handoff";
export const CONTEXT_HANDOFF_CONTEXT_VERSION = 1;
export const CONTEXT_HANDOFF_SCHEMA_VERSION = 1;
export const CONTEXT_HANDOFF_ERROR_MAX_CHARS = 2_000;
export const CONTEXT_HANDOFF_INSPECTION_PAGE_MAX_ITEMS = 20;
export const CONTEXT_HANDOFF_INSPECTION_MAX_RESPONSE_BYTES = 128 * 1_024;
export const CONTEXT_HANDOFF_INSPECTION_CHUNK_MAX_BYTES = 96 * 1_024;

export const ContextHandoffMode = Schema.Literal("full-context-fresh-session");
export type ContextHandoffMode = typeof ContextHandoffMode.Type;

/**
 * Why a thread handed its context to a fresh session:
 * - `model-change`: the user switched to another provider instance.
 * - `cwd-relocation`: the thread's working directory moved (for example, a chat became a project)
 *   and the provider cannot resume its conversation there.
 * - `fork`: a forked thread's first turn delivers the inherited conversation, because no
 *   provider-native copy could stop at the fork's boundary.
 * - `usage-limit`: the thread's provider instance ran out of usage, so the thread continued on
 *   another instance (account) of the same driver. Started by the usage-limit recovery worker or
 *   the usage-limit banner, never across drivers. Clients that predate it show no divider.
 * - `native-history-unavailable`: the provider no longer has the thread's native conversation
 *   (for example, Claude removed an old transcript or a Codex rollout is gone), so a fresh
 *   session on the same provider instance received the conversation. Clients that predate this
 *   reason cannot decode the activity and show no divider for it; a server downgraded below it
 *   treats the handoff as still in progress (see docs/context-handoffs.md).
 */
export const ContextHandoffReason = Schema.Literals([
  "model-change",
  "cwd-relocation",
  "fork",
  "native-history-unavailable",
  "usage-limit",
]);
export type ContextHandoffReason = typeof ContextHandoffReason.Type;

export const ContextHandoffEndpointSnapshot = Schema.Struct({
  providerInstanceId: ProviderInstanceId,
  driverKind: ProviderDriverKind,
  providerDisplayName: Schema.optional(TrimmedNonEmptyString),
  providerAccentColor: Schema.optional(TrimmedNonEmptyString),
  modelSlug: TrimmedNonEmptyString,
  modelDisplayName: Schema.optional(TrimmedNonEmptyString),
});
export type ContextHandoffEndpointSnapshot = typeof ContextHandoffEndpointSnapshot.Type;

const ContextHandoffSources = Schema.Array(ContextHandoffEndpointSnapshot).check(
  Schema.isMinLength(1),
);
export const ContextHandoffDigest = TrimmedNonEmptyString.check(Schema.isPattern(/^[a-f0-9]{64}$/));
export type ContextHandoffDigest = typeof ContextHandoffDigest.Type;
const ContextHandoffFailure = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CONTEXT_HANDOFF_ERROR_MAX_CHARS),
);

export const ContextHandoffInspectionSummaryMetadata = Schema.Struct({
  completeEntryCount: NonNegativeInt,
  includedEntryCount: Schema.optional(NonNegativeInt),
  truncated: Schema.optional(Schema.Boolean),
  completeDigest: ContextHandoffDigest,
  providerInputDigest: Schema.optional(ContextHandoffDigest),
  preparedAt: Schema.optional(IsoDateTime),
  acceptedAt: Schema.optional(IsoDateTime),
});
export type ContextHandoffInspectionSummaryMetadata =
  typeof ContextHandoffInspectionSummaryMetadata.Type;

/**
 * Every status of a context handoff activity: `ContextHandoffActivityPayload` has one member per
 * status. A reader that needs only the status (for example, whether a handoff is still in
 * progress) decodes it with this schema, so it reads every status the payload can have.
 */
export const ContextHandoffStatus = Schema.Literals([
  "requested",
  "preparing",
  "dispatching",
  "consumed",
  "failed",
  "delivery-uncertain",
]);
export type ContextHandoffStatus = typeof ContextHandoffStatus.Type;

/** One payload member's status: only a `ContextHandoffStatus` type-checks. */
const contextHandoffStatus = <const S extends ContextHandoffStatus>(status: S) =>
  Schema.Literal(status);

const ContextHandoffActivityBaseFields = {
  // Decode historical records without enabling recall or persisting rendered text.
  projectMemory: Schema.optional(Schema.Unknown),
  schemaVersion: Schema.Literal(CONTEXT_HANDOFF_SCHEMA_VERSION),
  handoffId: ContextHandoffId,
  mode: ContextHandoffMode,
  /** Absent on records written before reasons existed: those are model changes. */
  reason: Schema.optional(ContextHandoffReason),
  targetMessageId: MessageId,
  targetTurnId: Schema.optional(TurnId),
  sourceSelection: ModelSelection,
  targetSelection: ModelSelection,
  sourceRuntimeSessionId: Schema.optional(RuntimeSessionId),
  targetRuntimeSessionId: Schema.optional(RuntimeSessionId),
} as const;

const ContextHandoffPresentationFields = {
  sources: ContextHandoffSources,
  target: ContextHandoffEndpointSnapshot,
} as const;

const ContextHandoffContextFields = {
  contextVersion: Schema.Literal(CONTEXT_HANDOFF_CONTEXT_VERSION),
  contextDigest: ContextHandoffDigest,
} as const;

export const ContextHandoffActivityPayload = Schema.Union([
  Schema.Struct({
    ...ContextHandoffActivityBaseFields,
    status: contextHandoffStatus("requested"),
  }),
  Schema.Struct({
    ...ContextHandoffActivityBaseFields,
    status: contextHandoffStatus("preparing"),
  }),
  Schema.Struct({
    ...ContextHandoffActivityBaseFields,
    ...ContextHandoffPresentationFields,
    ...ContextHandoffContextFields,
    status: contextHandoffStatus("dispatching"),
  }),
  Schema.Struct({
    ...ContextHandoffActivityBaseFields,
    ...ContextHandoffPresentationFields,
    ...ContextHandoffContextFields,
    status: contextHandoffStatus("consumed"),
    inspection: Schema.optional(ContextHandoffInspectionSummaryMetadata),
  }),
  Schema.Struct({
    ...ContextHandoffActivityBaseFields,
    ...ContextHandoffPresentationFields,
    contextVersion: Schema.optional(Schema.Literal(CONTEXT_HANDOFF_CONTEXT_VERSION)),
    contextDigest: Schema.optional(ContextHandoffDigest),
    status: contextHandoffStatus("failed"),
    error: ContextHandoffFailure,
    inspection: Schema.optional(ContextHandoffInspectionSummaryMetadata),
  }),
  Schema.Struct({
    ...ContextHandoffActivityBaseFields,
    ...ContextHandoffPresentationFields,
    ...ContextHandoffContextFields,
    status: contextHandoffStatus("delivery-uncertain"),
    error: ContextHandoffFailure,
    inspection: Schema.optional(ContextHandoffInspectionSummaryMetadata),
  }),
]);
export type ContextHandoffActivityPayload = typeof ContextHandoffActivityPayload.Type;

/**
 * Lifecycle activity journaling one checkpoint revert. Its id is
 * `checkpoint-revert:<revertRequestId>`; every phase replaces the same row.
 */
export const CHECKPOINT_REVERT_ACTIVITY_KIND = "checkpoint.revert";
export const CheckpointRevertStatus = Schema.Literals([
  // pending
  "requested",
  "rolling-back",
  "restoring-files",
  // terminal
  "completed",
  "files-not-restored",
  "failed",
  "interrupted",
]);
export type CheckpointRevertStatus = typeof CheckpointRevertStatus.Type;
export const CheckpointRevertFailureReason = Schema.Literals([
  "thread-busy",
  "target-unavailable",
  "handoff-boundary",
  "not-git",
  "shared-checkout",
  "provider-unsupported",
  "provider-failed",
  "files-failed",
  "restart",
  // Ryco itself failed (journal write, storage, defect), not the provider or files.
  "internal-error",
]);
export type CheckpointRevertFailureReason = typeof CheckpointRevertFailureReason.Type;
export const CheckpointRevertActivityPayload = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  // Not "requestId": that payload key is special-cased for approval routing.
  revertRequestId: CommandId,
  /** Target checkpoint K. */
  turnCount: NonNegativeInt,
  fromTurnCount: Schema.optional(NonNegativeInt),
  status: CheckpointRevertStatus,
  reason: Schema.optional(CheckpointRevertFailureReason),
  detail: Schema.optional(TrimmedNonEmptyString),
  /** Restore cwd, recorded from "rolling-back" on so startup recovery can finish. */
  cwd: Schema.optional(TrimmedNonEmptyString),
  /**
   * `false` on every phase of a conversation-only revert (`thread.conversation.revert`),
   * so startup recovery never restores files the user chose to keep. Absent means restore.
   */
  restoreFiles: Schema.optional(Schema.Boolean),
  /**
   * `false` on every phase of a files-only revert (`thread.files.revert`), so startup
   * recovery never rewinds the conversation the user chose to keep. Absent means rewind.
   */
  rollbackConversation: Schema.optional(Schema.Boolean),
  /**
   * A files-only revert's `fromTurnCount`, kept under its own key: an older server
   * ignores `rollbackConversation`, and without `fromTurnCount` its startup recovery
   * ends the entry instead of finishing it as a full revert.
   */
  filesFromTurnCount: Schema.optional(NonNegativeInt),
});
export type CheckpointRevertActivityPayload = typeof CheckpointRevertActivityPayload.Type;

export const ContextHandoffInspectionScope = Schema.Literals(["sent", "complete"]);
export type ContextHandoffInspectionScope = typeof ContextHandoffInspectionScope.Type;

export const ContextHandoffInspectionSection = Schema.Literals([
  "messages",
  "plans",
  "tools",
  "checkpoints",
  "notices",
  "subagents",
  "priorHandoffs",
  "triggeringMessage",
]);
export type ContextHandoffInspectionSection = typeof ContextHandoffInspectionSection.Type;

export const ContextHandoffExportFormat = Schema.Literals(["markdown", "json"]);
export type ContextHandoffExportFormat = typeof ContextHandoffExportFormat.Type;

export const ContextHandoffInspectionUnavailableReason = Schema.Literals([
  "not-prepared",
  "exact-payload-unavailable",
  "invalid-artifact",
]);
export type ContextHandoffInspectionUnavailableReason =
  typeof ContextHandoffInspectionUnavailableReason.Type;

export const ContextHandoffInspectionSectionSummary = Schema.Struct({
  section: ContextHandoffInspectionSection,
  entryCount: NonNegativeInt,
});
export type ContextHandoffInspectionSectionSummary =
  typeof ContextHandoffInspectionSectionSummary.Type;

export const ContextHandoffInspectionScopeSummary = Schema.Struct({
  scope: ContextHandoffInspectionScope,
  available: Schema.Boolean,
  unavailableReason: Schema.NullOr(ContextHandoffInspectionUnavailableReason),
  entryCount: NonNegativeInt,
  byteCount: NonNegativeInt,
  digest: Schema.NullOr(ContextHandoffDigest),
  truncated: Schema.NullOr(Schema.Boolean),
  sections: Schema.Array(ContextHandoffInspectionSectionSummary),
});
export type ContextHandoffInspectionScopeSummary = typeof ContextHandoffInspectionScopeSummary.Type;

export const ContextHandoffInspectionDeliveryLabel = Schema.Literals([
  "sent",
  "prepared-not-sent",
  "prepared-not-accepted",
  "delivery-uncertain",
]);
export type ContextHandoffInspectionDeliveryLabel =
  typeof ContextHandoffInspectionDeliveryLabel.Type;

export const ContextHandoffInspectionSummaryInput = Schema.Struct({
  threadId: ThreadId,
  handoffId: ContextHandoffId,
});
export type ContextHandoffInspectionSummaryInput = typeof ContextHandoffInspectionSummaryInput.Type;

export const CONTEXT_HANDOFF_MAX_INPUT_CHARS = 1_400_000;

export const ModelContextWindowMetadata = Schema.Array(
  Schema.Struct({
    slug: Schema.String,
    aliases: Schema.optional(Schema.Array(Schema.String)),
    defaultContextWindow: Schema.optional(Schema.String),
    contextWindowTokens: Schema.optional(Schema.Record(Schema.String, Schema.Number)),
    fixedContextWindowTokens: Schema.optional(Schema.Number),
  }),
);

export const ContextHandoffInputBudget = Schema.Struct({
  maxInputChars: PositiveInt,
  budgetSource: Schema.Literals(["default", "manifest", "slug"]),
  contextWindowTokens: Schema.NullOr(PositiveInt),
});
export type ContextHandoffInputBudget = typeof ContextHandoffInputBudget.Type;

export const ContextHandoffAppliedBudget = Schema.Struct({
  maxInputChars: Schema.optional(Schema.NullOr(PositiveInt)),
  budgetSource: Schema.optional(Schema.NullOr(ContextHandoffInputBudget.fields.budgetSource)),
  contextWindowTokens: Schema.optional(Schema.NullOr(PositiveInt)),
});

export const ContextHandoffInspectionSummary = Schema.Struct({
  ...ContextHandoffAppliedBudget.fields,
  threadId: ThreadId,
  handoffId: ContextHandoffId,
  status: ContextHandoffStatus,
  deliveryLabel: ContextHandoffInspectionDeliveryLabel,
  sources: ContextHandoffSources,
  target: ContextHandoffEndpointSnapshot,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  preparedAt: Schema.NullOr(IsoDateTime),
  acceptedAt: Schema.NullOr(IsoDateTime),
  sent: ContextHandoffInspectionScopeSummary,
  complete: ContextHandoffInspectionScopeSummary,
});
export type ContextHandoffInspectionSummary = typeof ContextHandoffInspectionSummary.Type;

export const ContextHandoffInspectionEntriesInput = Schema.Struct({
  threadId: ThreadId,
  handoffId: ContextHandoffId,
  scope: ContextHandoffInspectionScope,
  section: ContextHandoffInspectionSection,
  cursor: Schema.optional(Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(1_024)))),
  limit: Schema.optional(
    PositiveInt.check(Schema.isLessThanOrEqualTo(CONTEXT_HANDOFF_INSPECTION_PAGE_MAX_ITEMS)),
  ),
});
export type ContextHandoffInspectionEntriesInput = typeof ContextHandoffInspectionEntriesInput.Type;

export const ContextHandoffInspectionEntry = Schema.Struct({
  id: TrimmedNonEmptyString,
  value: Schema.Unknown,
});
export type ContextHandoffInspectionEntry = typeof ContextHandoffInspectionEntry.Type;

export const ContextHandoffInspectionEntriesPage = Schema.Struct({
  scope: ContextHandoffInspectionScope,
  section: ContextHandoffInspectionSection,
  artifactDigest: ContextHandoffDigest,
  entries: Schema.Array(ContextHandoffInspectionEntry),
  nextCursor: Schema.NullOr(TrimmedNonEmptyString),
});
export type ContextHandoffInspectionEntriesPage = typeof ContextHandoffInspectionEntriesPage.Type;

export const ContextHandoffRawPayloadChunkInput = Schema.Struct({
  threadId: ThreadId,
  handoffId: ContextHandoffId,
  scope: ContextHandoffInspectionScope,
  offset: NonNegativeInt,
});
export type ContextHandoffRawPayloadChunkInput = typeof ContextHandoffRawPayloadChunkInput.Type;

export const ContextHandoffRawPayloadChunk = Schema.Struct({
  scope: ContextHandoffInspectionScope,
  offset: NonNegativeInt,
  chunk: Schema.String,
  nextOffset: Schema.NullOr(NonNegativeInt),
  totalBytes: NonNegativeInt,
  digest: ContextHandoffDigest,
});
export type ContextHandoffRawPayloadChunk = typeof ContextHandoffRawPayloadChunk.Type;

export const ContextHandoffExportChunkInput = Schema.Struct({
  threadId: ThreadId,
  handoffId: ContextHandoffId,
  scope: ContextHandoffInspectionScope,
  format: ContextHandoffExportFormat,
  offset: NonNegativeInt,
});
export type ContextHandoffExportChunkInput = typeof ContextHandoffExportChunkInput.Type;

export const ContextHandoffExportChunk = Schema.Struct({
  scope: ContextHandoffInspectionScope,
  format: ContextHandoffExportFormat,
  offset: NonNegativeInt,
  chunk: Schema.String,
  nextOffset: Schema.NullOr(NonNegativeInt),
  totalBytes: NonNegativeInt,
  digest: ContextHandoffDigest,
  filename: TrimmedNonEmptyString.check(
    Schema.isMaxLength(180),
    Schema.isPattern(/^ryco-context-handoff-[a-zA-Z0-9_-]+-(sent|complete)\.(md|json)$/),
  ),
});
export type ContextHandoffExportChunk = typeof ContextHandoffExportChunk.Type;

export class ContextHandoffInspectionError extends Schema.TaggedError<ContextHandoffInspectionError>()(
  "ContextHandoffInspectionError",
  {
    reason: Schema.Literals([
      "not-found",
      "scope-unavailable",
      "invalid-cursor",
      "invalid-offset",
      "invalid-artifact",
      "response-too-large",
      "internal",
    ]),
    message: TrimmedNonEmptyString,
  },
) {}

export const ContextHandoffReference = Schema.Struct({
  handoffId: ContextHandoffId,
  activityId: EventId,
  targetMessageId: MessageId,
});
export type ContextHandoffReference = typeof ContextHandoffReference.Type;

export { DEFAULT_RUNTIME_MODE, RuntimeMode } from "./runtimeMode.ts";
export const ProviderInteractionMode = Schema.Literals(["default", "plan", "ask"]);
export type ProviderInteractionMode = typeof ProviderInteractionMode.Type;
export const DEFAULT_PROVIDER_INTERACTION_MODE: ProviderInteractionMode = "default";
export const AgentTokenMode = Schema.Literals(["off", "balanced", "aggressive"]);
export type AgentTokenMode = typeof AgentTokenMode.Type;
export const DEFAULT_AGENT_TOKEN_MODE: AgentTokenMode = "off";
export const ProviderRequestKind = Schema.Literals(["command", "file-read", "file-change"]);
export type ProviderRequestKind = typeof ProviderRequestKind.Type;
export const ProviderApprovalDecision = Schema.Literals([
  "accept",
  "acceptForSession",
  "decline",
  "cancel",
]);
export type ProviderApprovalDecision = typeof ProviderApprovalDecision.Type;
export const ProviderUserInputAnswers = Schema.Record(Schema.String, Schema.Unknown);
export type ProviderUserInputAnswers = typeof ProviderUserInputAnswers.Type;

export const PROVIDER_SEND_TURN_MAX_INPUT_CHARS = 120_000;
export const PROVIDER_SEND_TURN_MAX_ATTACHMENTS = 20;
export const PROVIDER_SEND_TURN_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_FILE_BYTES = 50 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_ATTACHMENT_TOTAL_BYTES = 50 * 1024 * 1024;
export const PROVIDER_SEND_TURN_MAX_IMAGE_DATA_URL_CHARS = 14_000_000;
export const PROVIDER_SEND_TURN_MAX_FILE_DATA_URL_CHARS = 70_000_000;
const CHAT_ATTACHMENT_ID_MAX_CHARS = 128;
const FILE_ATTACHMENT_UPLOAD_TOKEN_MAX_CHARS = 256;
// Correlation id is command id by design in this model.
export const CorrelationId = CommandId;
export type CorrelationId = typeof CorrelationId.Type;

export const ChatAttachmentId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(CHAT_ATTACHMENT_ID_MAX_CHARS),
  Schema.isPattern(/^[a-z0-9_-]+$/i),
);
export type ChatAttachmentId = typeof ChatAttachmentId.Type;

export const ChatAttachmentName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(255),
  Schema.isPattern(/^[^/\\\p{Cc}]+$/u),
);
export const ChatAttachmentMimeType = TrimmedNonEmptyString.check(
  Schema.isMaxLength(100),
  Schema.isPattern(/^[a-z0-9][a-z0-9!#$&^_.+-]*\/[a-z0-9][a-z0-9!#$&^_.+-]*$/i),
);
const UnknownChatAttachmentType = Schema.String.check(
  Schema.makeFilter((type) =>
    type === "image" || type === "file" ? "reserved chat attachment type" : true,
  ),
);

/**
 * Marks a stored attachment as an artifact handed over from another thread: a
 * delegating parent's artifact copied into its delegated child, or a child's
 * returned artifact copied back. Names the thread and message it was copied
 * from; provenance only, never authority to read that thread.
 */
export const ChatAttachmentHandoff = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
});
export type ChatAttachmentHandoff = typeof ChatAttachmentHandoff.Type;

export const ChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  id: ChatAttachmentId,
  name: ChatAttachmentName,
  mimeType: ChatAttachmentMimeType.check(Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
  width: Schema.optional(NonNegativeInt),
  height: Schema.optional(NonNegativeInt),
  handoff: Schema.optional(ChatAttachmentHandoff),
});
export type ChatImageAttachment = typeof ChatImageAttachment.Type;

export const UploadChatImageAttachment = Schema.Struct({
  type: Schema.Literal("image"),
  name: ChatAttachmentName,
  mimeType: ChatAttachmentMimeType.check(Schema.isPattern(/^image\//i)),
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES)),
  dataUrl: TrimmedNonEmptyString.check(
    Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_IMAGE_DATA_URL_CHARS),
  ),
});
export type UploadChatImageAttachment = typeof UploadChatImageAttachment.Type;

/**
 * Marks a `text/html` file attachment as an agent HTML render: a page the agent
 * published with `ryco_html_render` for clients to show inline in the thread.
 * Deliberately loose (any finite numbers, no length caps) so a newer server's
 * metadata can never fail an older client's decode; `@ryco/shared/htmlRender`
 * `readHtmlRenderMetadata` clamps it before use.
 */
export const ChatHtmlRenderMetadata = Schema.Struct({
  title: Schema.String,
  /** The agent's frame height in CSS pixels, and the cap on any measured height. */
  height: Schema.Finite,
  /** `[width, contentHeight]` pairs measured at publish; absent when not measured. */
  heights: Schema.optional(Schema.Array(Schema.Tuple([Schema.Finite, Schema.Finite]))),
  /** Small `data:image/...` screenshots of the page's top per appearance; absent when not captured. */
  thumbnails: Schema.optional(
    Schema.Struct({ dark: Schema.optional(Schema.String), light: Schema.optional(Schema.String) }),
  ),
});
export type ChatHtmlRenderMetadata = typeof ChatHtmlRenderMetadata.Type;

export const ChatFileAttachment = Schema.Struct({
  type: Schema.Literal("file"),
  id: ChatAttachmentId,
  name: ChatAttachmentName,
  mimeType: ChatAttachmentMimeType,
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
  width: Schema.optional(NonNegativeInt),
  height: Schema.optional(NonNegativeInt),
  htmlRender: Schema.optional(ChatHtmlRenderMetadata),
  /** An MCP app snapshot (`McpAppSnapshotDocument`), shown as the app it holds. */
  mcpApp: Schema.optional(ChatMcpAppMetadata),
  handoff: Schema.optional(ChatAttachmentHandoff),
});
export type ChatFileAttachment = typeof ChatFileAttachment.Type;

export const CHAT_ATTACHMENT_READ_CHUNK_BYTES = 256 * 1024;
/**
 * The longest edge, in pixels, of the smaller copies a server makes of an
 * image attachment to show it in a thread. The original is for opening it.
 */
export const CHAT_ATTACHMENT_PREVIEW_SIZES = [512, 1024] as const;
export const ChatAttachmentPreviewSize = Schema.Literals(CHAT_ATTACHMENT_PREVIEW_SIZES);
export type ChatAttachmentPreviewSize = typeof ChatAttachmentPreviewSize.Type;
export const ChatAttachmentReadChunkInput = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  attachmentId: ChatAttachmentId,
  offset: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
  /**
   * Read the image's preview of this size instead of the original. Older
   * servers ignore it and serve the original, without `preview` in the result.
   */
  preview: Schema.optional(ChatAttachmentPreviewSize),
});
export type ChatAttachmentReadChunkInput = typeof ChatAttachmentReadChunkInput.Type;
export const ChatAttachmentReadChunkResult = Schema.Struct({
  dataBase64: Schema.String.check(
    Schema.isMaxLength(4 * Math.ceil(CHAT_ATTACHMENT_READ_CHUNK_BYTES / 3)),
  ),
  offset: NonNegativeInt,
  totalBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
  /**
   * Answers a read that asked for a `preview`: true when these are the
   * preview's bytes, false when the original is served instead (the image is
   * small already, or no preview can be made of it). Absent otherwise.
   */
  preview: Schema.optional(Schema.Boolean),
});
export type ChatAttachmentReadChunkResult = typeof ChatAttachmentReadChunkResult.Type;
export class ChatAttachmentReadError extends Schema.TaggedError<ChatAttachmentReadError>()(
  "ChatAttachmentReadError",
  {
    message: Schema.String,
  },
) {}

export const FileAttachmentUploadToken = TrimmedNonEmptyString.check(
  Schema.isMaxLength(FILE_ATTACHMENT_UPLOAD_TOKEN_MAX_CHARS),
);
export type FileAttachmentUploadToken = typeof FileAttachmentUploadToken.Type;

const UploadChatFileAttachment = Schema.Struct({
  type: Schema.Literal("file"),
  name: ChatAttachmentName,
  mimeType: ChatAttachmentMimeType,
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
  dataUrl: Schema.optionalKey(
    TrimmedNonEmptyString.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_FILE_DATA_URL_CHARS)),
  ),
  uploadToken: Schema.optionalKey(FileAttachmentUploadToken),
}).check(
  Schema.makeFilter((attachment) => {
    const hasDataUrl = attachment.dataUrl !== undefined;
    const hasUploadToken = attachment.uploadToken !== undefined;
    return hasDataUrl !== hasUploadToken
      ? true
      : {
          path: ["dataUrl"],
          issue: hasDataUrl
            ? "provide either dataUrl or uploadToken, not both"
            : "provide exactly one of dataUrl or uploadToken",
        };
  }),
);
export type UploadChatFileAttachment = typeof UploadChatFileAttachment.Type;

export const FileAttachmentCreateUploadUrlInput = Schema.Struct({
  threadId: ThreadId,
  name: ChatAttachmentName,
  mimeType: ChatAttachmentMimeType,
  sizeBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(PROVIDER_SEND_TURN_MAX_FILE_BYTES)),
});
export type FileAttachmentCreateUploadUrlInput = typeof FileAttachmentCreateUploadUrlInput.Type;

export const FileAttachmentCreateUploadUrlResult = Schema.Struct({
  uploadToken: FileAttachmentUploadToken,
  expiresAt: IsoDateTime,
  maxUploadBytes: NonNegativeInt,
});
export type FileAttachmentCreateUploadUrlResult = typeof FileAttachmentCreateUploadUrlResult.Type;

export const ChatUnknownAttachment = Schema.Struct({
  type: UnknownChatAttachmentType,
  id: Schema.optional(ChatAttachmentId),
  name: Schema.optional(ChatAttachmentName),
  mimeType: Schema.optional(Schema.String),
  sizeBytes: Schema.optional(NonNegativeInt),
});
export type ChatUnknownAttachment = typeof ChatUnknownAttachment.Type;

export const ChatAttachment = Schema.Union([
  ChatImageAttachment,
  ChatFileAttachment,
  ChatUnknownAttachment,
]);
export type ChatAttachment = typeof ChatAttachment.Type;
const UploadChatAttachment = Schema.Union([
  UploadChatImageAttachment,
  UploadChatFileAttachment,
  ChatUnknownAttachment,
]);
export type UploadChatAttachment = typeof UploadChatAttachment.Type;
const ChatAttachments = Schema.Array(ChatAttachment).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
);
const UploadChatAttachments = Schema.Array(UploadChatAttachment).check(
  Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
);

/** How many other threads one user message may mention for its agent to read. */
export const MAX_THREAD_REFERENCES_PER_MESSAGE = 4;

/**
 * Threads a user message mentions (`@thread:<id>` chips). The server appends a
 * bounded excerpt of each to the provider input, never to the stored message.
 * Only the composer sets it: Agent Control and other server-built turns never
 * do, so a mention cannot widen what an agent may read.
 */
export const ThreadReferences = Schema.Array(ThreadId).check(
  Schema.isMaxLength(MAX_THREAD_REFERENCES_PER_MESSAGE),
);
export type ThreadReferences = typeof ThreadReferences.Type;

export const ProjectScriptIcon = Schema.Literals([
  "play",
  "test",
  "lint",
  "configure",
  "build",
  "debug",
]);
export type ProjectScriptIcon = typeof ProjectScriptIcon.Type;

export const ProjectScript = Schema.Struct({
  id: TrimmedNonEmptyString,
  name: TrimmedNonEmptyString,
  command: TrimmedNonEmptyString,
  icon: ProjectScriptIcon,
  runOnWorktreeCreate: Schema.Boolean,
});
export type ProjectScript = typeof ProjectScript.Type;

export const PROJECT_CUSTOM_SYSTEM_PROMPT_MAX_CHARS = 20_000;
export const ProjectCustomSystemPrompt = TrimmedNonEmptyString.check(
  Schema.isMaxLength(PROJECT_CUSTOM_SYSTEM_PROMPT_MAX_CHARS),
);
export type ProjectCustomSystemPrompt = typeof ProjectCustomSystemPrompt.Type;

export const DEFAULT_PROJECT_METADATA_DIR = ".ryco";
export const ProjectMetadataDir = TrimmedNonEmptyString.check(
  Schema.isMaxLength(256),
  Schema.isPattern(/^(?![\\/])(?!~)(?![A-Za-z]:[\\/])(?!.*(?:^|[\\/])\.\.(?:[\\/]|$)).+$/),
);
export type ProjectMetadataDir = typeof ProjectMetadataDir.Type;

/**
 * `chat` backs a "No project" chat: one project record per chat, rooted in a Ryco-managed
 * plain folder under the chats root. Promotion turns it into a regular `project`, never back.
 * Read it through `@ryco/shared/projectKind`, which treats an absent kind as `project`.
 */
export const ProjectKind = Schema.Literals(["project", "chat"]);
export type ProjectKind = typeof ProjectKind.Type;
export const DEFAULT_PROJECT_KIND: ProjectKind = "project";
/** Absent on snapshots, events and nodes that predate chats; those only had regular projects. */
export const OptionalProjectKind = Schema.optional(ProjectKind).pipe(
  Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROJECT_KIND)),
);

export const OrchestrationProject = Schema.Struct({
  id: ProjectId,
  kind: OptionalProjectKind,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  projectMetadataDir: Schema.optional(ProjectMetadataDir).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROJECT_METADATA_DIR)),
  ),
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  scripts: Schema.Array(ProjectScript),
  customAvatarContentHash: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null as string | null)),
  ),
  preferredRemoteName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null as string | null)),
  ),
  /**
   * When the user pinned the project: pinned projects lead the sidebar and project pickers.
   * Optional so mixed-version snapshots decode; absent or null means not pinned.
   */
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * When the user archived the project: it leaves the sidebar and project pickers, and keeps
   * its threads, settings and files. Optional like `pinnedAt`.
   */
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** The project's bot (`projectBot.ts`). Optional like `pinnedAt`; absent or null without one. */
  bot: Schema.optionalKey(StoredProjectBot),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  deletedAt: Schema.NullOr(IsoDateTime),
});
export type OrchestrationProject = typeof OrchestrationProject.Type;

export const OrchestrationMessageRole = Schema.Literals(["user", "assistant", "system"]);
export type OrchestrationMessageRole = typeof OrchestrationMessageRole.Type;

export const TurnDispatchMode = Schema.Literals(["queue", "steer"]);
export type TurnDispatchMode = typeof TurnDispatchMode.Type;

/**
 * Why a steer was not applied. `deferred`: the message stays queued and is sent as the next turn
 * (the turn ended, or the provider could not take it right now). `failed`: a real provider error.
 * Absent on older events, which read as `failed`.
 */
export const TurnSteerRejectionReason = Schema.Literals(["deferred", "failed"]);
export type TurnSteerRejectionReason = typeof TurnSteerRejectionReason.Type;

/**
 * Set on a `failed` steer rejection the provider may still have received (a restart cut off its
 * delivery). Clients hold such a message for an explicit retry or removal instead of sending it
 * again as the next turn. An optional flag rather than a third reason, so older clients that
 * decode the event keep working and read it as a plain failure.
 */
export const TurnSteerDeliveryUncertain = Schema.optionalKey(Schema.Boolean);

/**
 * Set on a `deferred` steer rejection of a provider that steers by stopping the turn
 * (interrupt-restart): the turn was stopped to take this message, so the follow-up queue moves
 * it to its head and sends it as the next turn. An optional flag, like `deliveryUncertain`.
 */
export const TurnSteerRestartedTurn = Schema.optionalKey(Schema.Boolean);

export const OrchestrationMessage = Schema.Struct({
  id: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  dispatchMode: Schema.optional(TurnDispatchMode),
  /**
   * The model selection the turn this user message started was sent with. Clients compare
   * consecutive ones to show where the model or effort changed. Absent on steers, assistant
   * messages, and messages from nodes that did not record it.
   */
  modelSelection: Schema.optional(ModelSelection),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /**
   * Present when `text` is the head of a very long finished message: a window
   * or history page served with `messageText: "preview"`.
   * `orchestration.getMessageText` returns the whole text.
   */
  textPreview: Schema.optional(
    Schema.Struct({
      /** Length of the whole text, in UTF-16 code units. */
      fullLength: NonNegativeInt,
    }),
  ),
});
export type OrchestrationMessage = typeof OrchestrationMessage.Type;

export const OrchestrationProposedPlanId = TrimmedNonEmptyString;
export type OrchestrationProposedPlanId = typeof OrchestrationProposedPlanId.Type;

export const OrchestrationProposedPlan = Schema.Struct({
  id: OrchestrationProposedPlanId,
  turnId: Schema.NullOr(TurnId),
  planMarkdown: TrimmedNonEmptyString,
  implementedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  implementationThreadId: Schema.NullOr(ThreadId).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProposedPlan = typeof OrchestrationProposedPlan.Type;

const SourceProposedPlanReference = Schema.Struct({
  threadId: ThreadId,
  planId: OrchestrationProposedPlanId,
});

export const OrchestrationSessionStatus = Schema.Literals([
  "idle",
  "starting",
  "running",
  "ready",
  "interrupted",
  "stopped",
  "error",
]);
export type OrchestrationSessionStatus = typeof OrchestrationSessionStatus.Type;

export const OrchestrationSession = Schema.Struct({
  threadId: ThreadId,
  status: OrchestrationSessionStatus,
  providerName: Schema.NullOr(TrimmedNonEmptyString),
  providerInstanceId: Schema.optional(ProviderInstanceId),
  /** Runtime epoch. Optional only while replaying pre-handoff session events. */
  runtimeSessionId: Schema.optional(RuntimeSessionId),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  activeTurnId: Schema.NullOr(TurnId),
  lastError: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});
export type OrchestrationSession = typeof OrchestrationSession.Type;

export const ThreadSettlementOverride = Schema.Literals(["settled", "active"]);
export type ThreadSettlementOverride = typeof ThreadSettlementOverride.Type;

export const OrchestrationCheckpointFile = Schema.Struct({
  path: TrimmedNonEmptyString,
  kind: TrimmedNonEmptyString,
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
});
export type OrchestrationCheckpointFile = typeof OrchestrationCheckpointFile.Type;

export const OrchestrationCheckpointStatus = Schema.Literals(["ready", "missing", "error"]);
export type OrchestrationCheckpointStatus = typeof OrchestrationCheckpointStatus.Type;

/**
 * Present when a window or history page served with `checkpointFiles: "summary"` left this
 * checkpoint's file list out: `files` is then empty, which does not mean the turn changed no
 * files. `fileCount` counts the files that list holds, without the `modified` entries that
 * report no added or deleted lines (`@ryco/shared/checkpointFiles`), so 0 is a true zero.
 */
export const OrchestrationCheckpointFilesDeferred = Schema.Struct({
  fileCount: NonNegativeInt,
});
export type OrchestrationCheckpointFilesDeferred = typeof OrchestrationCheckpointFilesDeferred.Type;

export const OrchestrationCheckpointSummary = Schema.Struct({
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  filesDeferred: Schema.optional(OrchestrationCheckpointFilesDeferred),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type OrchestrationCheckpointSummary = typeof OrchestrationCheckpointSummary.Type;

export const OrchestrationThreadActivityTone = Schema.Literals([
  "info",
  "tool",
  "approval",
  "error",
]);
export type OrchestrationThreadActivityTone = typeof OrchestrationThreadActivityTone.Type;

/**
 * Every activity kind this version writes or reads. `OrchestrationThreadActivity.kind` stays an
 * open string on the wire, so a kind from a newer node (or an old row) still decodes; code that
 * names a kind uses this union, so a misspelt or retired kind fails to compile.
 * `@ryco/shared/threadActivityPayloads` has the guard and the typed payload readers.
 */
export const ThreadActivityKind = /* @__PURE__ */ Schema.Literals([
  // Provider requests and the answers to them.
  "approval.requested",
  "approval.resolved",
  "approval.response.submitted",
  "user-input.requested",
  "user-input.resolved",
  "user-input.response.submitted",
  "secret.requested",
  "secret.resolved",
  // An MCP app's own call to its server (`@ryco/contracts/mcp-app-rpc`, docs/mcp-apps.md).
  "mcp-app.call",
  "user-action.requested",
  "user-action.resolved",
  "user-action.hint",
  // Provider task, tool and subagent lifecycle.
  "task.started",
  "task.progress",
  "task.updated",
  "task.completed",
  "tool.started",
  "tool.updated",
  "tool.completed",
  "tool.progress",
  "tool.denied",
  "subagent.started",
  "subagent.updated",
  "subagent.completed",
  "reasoning",
  "agent.message",
  "turn.plan.updated",
  "prompt.suggestion",
  // Session and context state.
  "context-window.updated",
  "context-compaction",
  "context-compaction.unfinished",
  "context-handoff",
  "fast-mode.state",
  "background-work.session-boundary",
  "background-work.checkpoint",
  "background-work.omitted",
  "runtime.error",
  "runtime.warning",
  "runtime.notice",
  "usage-limit.resumed",
  "goal.paused",
  // Provider command failures and notices.
  "provider.turn.start.failed",
  "provider.turn.start.cancelled",
  "provider.turn.steer.failed",
  "provider.turn.interrupt.failed",
  "provider.turn.unresponsive",
  "provider.turn.lost",
  "provider.goal.update.failed",
  "provider.approval.respond.failed",
  "provider.user-input.respond.failed",
  "provider.session.stop.failed",
  "provider.session.restart.failed",
  "restart.background-work-stopped",
  "restart.continuation-skipped",
  "restart.continuation-failed",
  // Checkpoints, history and thread lifecycle.
  "checkpoint.captured",
  "checkpoint.capture.failed",
  "checkpoint.baseline.unconfirmed",
  "checkpoint.revert",
  // Legacy: what nodes before the revert journal (v0.1.30 and older) appended when a revert
  // failed. Nothing writes it any more; clients still read old rows.
  "checkpoint.revert.failed",
  "history.imported",
  "thread.moved",
  "thread.forked",
  "thread.files-arriving",
  "thread.files-arrived",
  "setup-script.requested",
  "setup-script.started",
  "setup-script.failed",
  "computer.control-denied",
  "computer.setup-required",
  // What a connected app or a paired MCP client did here without a message.
  "integration.action",
]);
export type ThreadActivityKind = typeof ThreadActivityKind.Type;

export const OrchestrationThreadActivity = Schema.Struct({
  id: EventId,
  tone: OrchestrationThreadActivityTone,
  kind: TrimmedNonEmptyString,
  summary: TrimmedNonEmptyString,
  payload: Schema.Unknown,
  turnId: Schema.NullOr(TurnId),
  sequence: Schema.optional(NonNegativeInt),
  createdAt: IsoDateTime,
  /**
   * Present when `payload` is a bounded preview of a larger stored payload: a
   * window or history page served with `activityPayloads: "preview"`. The
   * preview keeps the payload's structure with long strings and arrays cut, and
   * `orchestration.getActivityPayload` returns the stored payload.
   */
  payloadPreview: Schema.optional(
    Schema.Struct({
      /** Encoded size of the stored payload. */
      fullBytes: NonNegativeInt,
    }),
  ),
});
export type OrchestrationThreadActivity = typeof OrchestrationThreadActivity.Type;

const OrchestrationLatestTurnState = Schema.Literals([
  "running",
  "interrupted",
  "completed",
  "error",
]);
export type OrchestrationLatestTurnState = typeof OrchestrationLatestTurnState.Type;

/**
 * Frozen set of states a turn can end in. New outcomes (for example usage limits)
 * go into `reason` or a separate field, never into this literal set.
 */
export const OrchestrationTerminalTurnState = Schema.Literals([
  "completed",
  "error",
  "interrupted",
]);
export type OrchestrationTerminalTurnState = typeof OrchestrationTerminalTurnState.Type;

/** Server-internal: what the caller knows about how the active turn ended. */
export const OrchestrationTurnOutcome = Schema.Struct({
  /** Omitted = "the turn this release ends", whichever it is. */
  turnId: Schema.optional(TurnId),
  state: OrchestrationTerminalTurnState,
  /** Open diagnostic string (see TURN_FINALIZATION_REASON). Never a closed literal set. */
  reason: TrimmedNonEmptyString,
  completedAt: Schema.optional(IsoDateTime),
});
export type OrchestrationTurnOutcome = typeof OrchestrationTurnOutcome.Type;

/** Decided by the server: the turn this session-set releases, and how it ended. */
export const OrchestrationReleasedTurn = Schema.Struct({
  turnId: TurnId,
  state: OrchestrationTerminalTurnState,
  completedAt: IsoDateTime,
  reason: TrimmedNonEmptyString,
});
export type OrchestrationReleasedTurn = typeof OrchestrationReleasedTurn.Type;

export const OrchestrationLatestTurn = Schema.Struct({
  userMessageId: Schema.optional(MessageId),
  turnId: TurnId,
  state: OrchestrationLatestTurnState,
  requestedAt: IsoDateTime,
  startedAt: Schema.NullOr(IsoDateTime),
  completedAt: Schema.NullOr(IsoDateTime),
  assistantMessageId: Schema.NullOr(MessageId),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
});
export type OrchestrationLatestTurn = typeof OrchestrationLatestTurn.Type;

export const ThreadUsageLimitId = TrimmedNonEmptyString.check(Schema.isMaxLength(512));
export type ThreadUsageLimitId = typeof ThreadUsageLimitId.Type;

/**
 * A provider usage limit stopped this thread's turn. Durable until a turn starts, the
 * thread is archived or reverted; it only gates the thread while
 * `modelSelection.instanceId === providerInstanceId`.
 */
export const ThreadUsageLimit = Schema.Struct({
  /** "usage-limit:<threadId>:<turnId>" */
  limitId: ThreadUsageLimitId,
  provider: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  turnId: TurnId,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  limitedAt: IsoDateTime,
  resetAt: Schema.NullOr(IsoDateTime),
  /** null follows ServerSettings.autoResumeLimitedThreads; a boolean is an explicit per-thread override. */
  autoResume: Schema.NullOr(Schema.Boolean),
  updatedAt: IsoDateTime,
});
export type ThreadUsageLimit = typeof ThreadUsageLimit.Type;

/**
 * Accepts the resume turn only while this exact limit is still recorded and idle. With
 * `handoffInstanceId` the resume is an account handoff: the turn must run on that instance, which
 * must differ from the limited one, and its context handoff is recorded with reason `usage-limit`.
 * Older servers drop the unknown key and refuse the turn as a resume on another instance.
 */
export const UsageLimitResumeGuard = Schema.Struct({
  limitId: ThreadUsageLimitId,
  origin: Schema.Literals(["auto", "manual"]),
  handoffInstanceId: Schema.optional(ProviderInstanceId),
});
export type UsageLimitResumeGuard = typeof UsageLimitResumeGuard.Type;

/**
 * Server-owned provenance of a thread created on behalf of another thread.
 * Absent on root threads. Immutable for a thread incarnation. Never authority.
 * `relationship` is deliberately an open string: a newer server may add kinds
 * without failing older clients' shell decode. Clients must treat values they
 * do not know as "no known relationship". Known values: "delegated", "forked".
 */
export const ThreadLineage = Schema.Struct({
  parentThreadId: ThreadId,
  rootThreadId: ThreadId,
  relationship: TrimmedNonEmptyString.check(Schema.isMaxLength(64)),
  /** "forked" only: the parent's message the inherited history ends at (inclusive). */
  sourceMessageId: Schema.optional(MessageId),
  /** "forked" only: the parent's completed turn that message ends. */
  sourceTurnId: Schema.optional(TurnId),
});
export type ThreadLineage = typeof ThreadLineage.Type;

/** The most follow-ups one thread's server-owned queue holds. */
export const MAX_FOLLOW_UP_QUEUE_ENTRIES = 20;
/** How much of the head's text a thread shell carries (`ThreadFollowUpQueueShell.headPreview`). */
export const FOLLOW_UP_QUEUE_HEAD_PREVIEW_MAX_CHARS = 120;

export const FollowUpQueueEntryStatus = Schema.Literals(["queued", "steering", "failed"]);
export type FollowUpQueueEntryStatus = typeof FollowUpQueueEntryStatus.Type;
/** Who queued it. Clients always queue as the user; the node's own queuers name themselves. */
export const FollowUpQueueEntryAuthor = Schema.Literals(["user", "agent", "automation"]);
export type FollowUpQueueEntryAuthor = typeof FollowUpQueueEntryAuthor.Type;
/** Why an entry waits for Retry or Remove instead of being sent. */
export const FollowUpQueueEntryFailure = Schema.Struct({
  /** `start-failed`: its turn start failed; `steer-uncertain`: the provider may have it. */
  reason: Schema.Literals(["start-failed", "steer-uncertain"]),
  detail: Schema.NullOr(Schema.String.check(Schema.isMaxLength(1_000))),
});
export type FollowUpQueueEntryFailure = typeof FollowUpQueueEntryFailure.Type;

export const FollowUpQueueHoldReason = Schema.Literals([
  "interrupted",
  "error",
  "limit",
  "review",
  "stalled",
  "restart",
  "paused",
]);
export type FollowUpQueueHoldReason = typeof FollowUpQueueHoldReason.Type;
/** Limits of a hold a client hands over (`thread.queue.add`'s `hold`, the node's own records). */
export const FOLLOW_UP_QUEUE_HOLD_DETAIL_MAX_CHARS = 1_000;
export const FOLLOW_UP_QUEUE_CAUSE_KEY_MAX_CHARS = 512;
export const FOLLOW_UP_QUEUE_MAX_CAUSE_KEYS = 32;
/**
 * A hold before it is recorded: the rules of `@ryco/shared/queueHold` merge it into the hold.
 * `queueHoldInputOf` there turns any derived hold into one that fits.
 */
export const FollowUpQueueHoldInput = Schema.Struct({
  reason: FollowUpQueueHoldReason,
  detail: Schema.NullOr(
    Schema.String.check(Schema.isMaxLength(FOLLOW_UP_QUEUE_HOLD_DETAIL_MAX_CHARS)),
  ),
  causeKeys: Schema.Array(
    TrimmedNonEmptyString.check(Schema.isMaxLength(FOLLOW_UP_QUEUE_CAUSE_KEY_MAX_CHARS)),
  ).check(Schema.isMinLength(1), Schema.isMaxLength(FOLLOW_UP_QUEUE_MAX_CAUSE_KEYS)),
});
export type FollowUpQueueHoldInput = typeof FollowUpQueueHoldInput.Type;
/**
 * A recorded pause of a thread's follow-up queue: the drain sends nothing until Resume
 * acknowledges its causes (a usage limit's cause also ends with the limit).
 */
export const FollowUpQueueHold = Schema.Struct({
  reason: FollowUpQueueHoldReason,
  detail: Schema.NullOr(Schema.String),
  causeKeys: Schema.Array(Schema.String),
  /** When its first cause was recorded. */
  heldAt: IsoDateTime,
});
export type FollowUpQueueHold = typeof FollowUpQueueHold.Type;

/**
 * How the user who sent a turn is connected to this node, stamped by the server at the
 * connection edge from the authenticated connection, never from the payload: `local` is a
 * process on this machine, `remote` another machine over the network, `relay` the Ryco relay
 * (hosted web or the mobile app). Server-only on commands (client decode strips it), so it
 * cannot be forged.
 */
export const TurnOrigin = Schema.Struct({
  connection: Schema.Literals(["local", "remote", "relay"]),
  /**
   * Set when another node sent the turn over a link (`docs/linked-nodes.md`): the name the user
   * gave that node. Older clients ignore it and show a remote turn.
   */
  linkedNodeLabel: Schema.optionalKey(Schema.String.check(Schema.isMaxLength(120))),
});
export type TurnOrigin = typeof TurnOrigin.Type;

/**
 * What a follow-up sends: the fields of the turn start it becomes. Composer source-control
 * contexts are not among them: a turn start's are not passed on to the provider either.
 */
const FollowUpQueueEntryContentFields = {
  text: Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  threadReferences: Schema.optional(ThreadReferences),
  /**
   * `skip`: the person turned the Claude resume review off on the device that queued it ("Don't
   * ask again"), so the node sends it without asking, as that device would have.
   */
  claudeResumeReview: Schema.optional(Schema.Literal("skip")),
};

/**
 * One queued follow-up of a thread's server-owned queue. Its `messageId` becomes the user
 * message of the turn it starts, so a client that queued it can tell when it was sent.
 */
/**
 * An `AgentControlIntegrationId` as the queue keeps it; `agentControl.ts` builds on this module, so
 * its brand cannot be used here.
 */
const QueuingIntegrationId = TrimmedNonEmptyString.check(Schema.isMaxLength(128));

export const QueuedFollowUp = Schema.Struct({
  messageId: MessageId,
  ...FollowUpQueueEntryContentFields,
  /** Stored attachments (ids), as a dispatched turn start carries them. */
  attachments: ChatAttachments,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  /** Raised by every change of the entry; edits and dispatches name the revision they saw. */
  revision: PositiveInt,
  status: FollowUpQueueEntryStatus,
  failure: Schema.optional(FollowUpQueueEntryFailure),
  author: FollowUpQueueEntryAuthor,
  /**
   * The chat whose agent queued it (`author: "agent"`): only that agent edits or removes it with
   * the `ryco_queue_*` tools. Absent on entries queued before it was recorded.
   */
  queuedBy: Schema.optional(ThreadId),
  /** When set, queuedBy names a chat on this authenticated inbound link. */
  queuedByLinkId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  /** The integration (a connected app or a paired MCP client) that queued it (`author: "agent"`). */
  queuedByIntegration: Schema.optional(QueuingIntegrationId),
  /**
   * Server-only, a person's entry: the chat's stored model selection when the entry got its model
   * (queued, or edited to another model). Its turn makes the entry's model the chat's only while
   * the chat still has this one, so a pick stored since (on any device) is kept. Absent on
   * entries queued before it was recorded.
   */
  queuedOverModelSelection: Schema.optional(ModelSelection),
  /**
   * Server-only: where the person (or linked node) that queued it was connected
   * (`ThreadQueueAddCommand.origin`). The turn start or steer that sends it carries it on, so a
   * queued message counts as that origin's turn. Absent on entries queued before it was recorded
   * and on entries the node queued itself.
   */
  origin: Schema.optional(TurnOrigin),
});
export type QueuedFollowUp = typeof QueuedFollowUp.Type;

/** A thread's server-owned follow-up queue, head first. Absent while empty. */
export const ThreadFollowUpQueue = Schema.Struct({
  entries: Schema.Array(QueuedFollowUp),
  hold: Schema.NullOr(FollowUpQueueHold),
});
export type ThreadFollowUpQueue = typeof ThreadFollowUpQueue.Type;

/** What a thread shell shows of its follow-up queue while it is non-empty. */
export const ThreadFollowUpQueueShell = Schema.Struct({
  count: PositiveInt,
  hold: Schema.NullOr(FollowUpQueueHold),
  /** Whether the head can be sent (`queued`) or waits for the user (`failed`) or a steer. */
  headStatus: FollowUpQueueEntryStatus,
  /** The head's text, cut to `FOLLOW_UP_QUEUE_HEAD_PREVIEW_MAX_CHARS` characters. */
  headPreview: Schema.String,
});
export type ThreadFollowUpQueueShell = typeof ThreadFollowUpQueueShell.Type;

export const OrchestrationThread = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  /** MCP servers and skills this thread switches on or off (`agentTools.ts`). Absent: inherit. */
  toolOverrides: Schema.optionalKey(AgentToolOverrides),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  worktreeId: Schema.optional(Schema.NullOr(WorktreeId)),
  manualStatusBucket: Schema.optional(Schema.NullOr(StatusBucket)),
  manualPosition: Schema.optional(Schema.Number),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  goal: Schema.optional(Schema.NullOr(ThreadGoal)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  /** Server-owned provenance; absent on root threads and from older servers. */
  lineage: Schema.optional(Schema.NullOr(ThreadLineage)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  settledOverride: Schema.NullOr(ThreadSettlementOverride).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  settledAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * When the thread was put on the Hidden shelf: it leaves the Inbox until it needs the user
   * (an approval, an answer, a plan to review, a failure since). Optional so mixed-version
   * snapshots decode; older clients strip it and list the thread as before.
   */
  hiddenAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * When the user settled the thread while it was still working: the node settles it once
   * that work ends (`thread.settle-deferred`). Optional, like `hiddenAt`.
   */
  settleWhenIdleAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * The thread's tags (`thread.tag.set`), present only while it has one, so shells of other
   * threads do not grow. Absent from older servers; older clients strip it.
   */
  tags: Schema.optionalKey(StoredThreadTags),
  /**
   * What the thread records about its work group (`threadWorkGroup.ts`), present only while it
   * records something. Absent from older servers; older clients strip it.
   */
  workGroup: Schema.optionalKey(StoredThreadWorkGroup),
  /**
   * Present while the chat is temporary: its node deletes it by this rule (`temporaryThread.ts`).
   * Absent from older servers; older clients strip it.
   */
  temporary: Schema.optionalKey(StoredThreadTemporary),
  /**
   * Present while the thread is with its project's bot (`projectBot.ts`). Absent from older
   * servers; older clients strip it.
   */
  withBot: Schema.optionalKey(StoredThreadBotMembership),
  /** Optional so mixed-version snapshots decode; older clients strip it. */
  usageLimit: Schema.optional(Schema.NullOr(ThreadUsageLimit)),
  /**
   * The thread's pull request watches, full state. Only the server's command read model
   * carries it; clients read the summary (`OrchestrationThreadShell.pullRequestWatches`).
   */
  pullRequestWatchState: Schema.optional(ThreadPullRequestWatches),
  /** The thread's command watches, full state (the command read model only, like the above). */
  commandWatchState: Schema.optional(ThreadCommandWatches),
  /**
   * The server-owned follow-up queue, full entries: the command read model, thread detail and
   * the thread window carry it, never shells. Absent while empty and from older servers.
   */
  followUpQueue: Schema.optional(ThreadFollowUpQueue),
  /**
   * Hidden from every live view. A trashed thread also carries `trashedAt` and keeps
   * its history and assets; without `trashedAt` the deletion is permanent.
   */
  deletedAt: Schema.NullOr(IsoDateTime),
  trashedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  messages: Schema.Array(OrchestrationMessage),
  proposedPlans: Schema.Array(OrchestrationProposedPlan).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  activities: Schema.Array(OrchestrationThreadActivity),
  checkpoints: Schema.Array(OrchestrationCheckpointSummary),
  session: Schema.NullOr(OrchestrationSession),
});
export type OrchestrationThread = typeof OrchestrationThread.Type;

export const OrchestrationWorktreeShell = Schema.Struct({
  ...Worktree.fields,
  /** Retired managed path, so persisted drafts can retarget after a cold reconnect. */
  relocatedFromPath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});
export type OrchestrationWorktreeShell = typeof OrchestrationWorktreeShell.Type;

export const OrchestrationReadModel = /* @__PURE__ */ Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProject),
  worktrees: Schema.optional(Schema.Array(OrchestrationWorktreeShell)),
  threads: Schema.Array(OrchestrationThread),
  updatedAt: IsoDateTime,
});
export type OrchestrationReadModel = typeof OrchestrationReadModel.Type;

export const OrchestrationProjectShell = Schema.Struct({
  id: ProjectId,
  kind: OptionalProjectKind,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  projectMetadataDir: Schema.optional(ProjectMetadataDir).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROJECT_METADATA_DIR)),
  ),
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  customAvatarContentHash: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null as string | null)),
  ),
  preferredRemoteName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null as string | null)),
  ),
  scripts: Schema.Array(ProjectScript),
  /** See `OrchestrationProject.pinnedAt`. */
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** See `OrchestrationProject.archivedAt`. */
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** See `OrchestrationProject.bot`. */
  bot: Schema.optionalKey(StoredProjectBot),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export type OrchestrationProjectShell = typeof OrchestrationProjectShell.Type;

export const OrchestrationThreadShell = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  /** MCP servers and skills this thread switches on or off (`agentTools.ts`). Absent: inherit. */
  toolOverrides: Schema.optionalKey(AgentToolOverrides),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  worktreeId: Schema.optional(Schema.NullOr(WorktreeId)),
  manualStatusBucket: Schema.optional(Schema.NullOr(StatusBucket)),
  manualPosition: Schema.optional(Schema.Number),
  latestTurn: Schema.NullOr(OrchestrationLatestTurn),
  goal: Schema.optional(Schema.NullOr(ThreadGoal)).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  settledOverride: Schema.NullOr(ThreadSettlementOverride).pipe(
    Schema.withDecodingDefault(Effect.succeed(null)),
  ),
  settledAt: Schema.NullOr(IsoDateTime).pipe(Schema.withDecodingDefault(Effect.succeed(null))),
  snoozedUntil: Schema.optional(Schema.NullOr(IsoDateTime)),
  snoozedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * When the thread was put on the Hidden shelf: it leaves the Inbox until it needs the user
   * (an approval, an answer, a plan to review, a failure since). Optional so mixed-version
   * snapshots decode; older clients strip it and list the thread as before.
   */
  hiddenAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * When the user settled the thread while it was still working: the node settles it once
   * that work ends (`thread.settle-deferred`). Optional, like `hiddenAt`.
   */
  settleWhenIdleAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /**
   * The thread's tags (`thread.tag.set`), present only while it has one, so shells of other
   * threads do not grow. Absent from older servers; older clients strip it.
   */
  tags: Schema.optionalKey(StoredThreadTags),
  /**
   * What the thread records about its work group (`threadWorkGroup.ts`), present only while it
   * records something. Absent from older servers; older clients strip it.
   */
  workGroup: Schema.optionalKey(StoredThreadWorkGroup),
  /**
   * Present while the chat is temporary: its node deletes it by this rule (`temporaryThread.ts`).
   * Absent from older servers; older clients strip it.
   */
  temporary: Schema.optionalKey(StoredThreadTemporary),
  /**
   * Present while the thread is with its project's bot (`projectBot.ts`). Absent from older
   * servers; older clients strip it.
   */
  withBot: Schema.optionalKey(StoredThreadBotMembership),
  /** Optional so mixed-version snapshots decode; older clients strip it. */
  usageLimit: Schema.optional(Schema.NullOr(ThreadUsageLimit)),
  session: Schema.NullOr(OrchestrationSession),
  latestUserMessageAt: Schema.NullOr(IsoDateTime),
  /** Last successful turn that is no longer active; absent on older servers. */
  latestCompletedTurnAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  hasPendingApprovals: Schema.Boolean,
  /**
   * The newest approval still waiting: present only while one does. A thread alert names it, so
   * an action tapped on the alert answers that approval and no other, and a second approval in
   * the same turn alerts on its own. Absent from older servers.
   */
  pendingApprovalRequestId: Schema.optionalKey(ApprovalRequestId),
  hasPendingUserInput: Schema.Boolean,
  hasActionableProposedPlan: Schema.Boolean,
  /**
   * Native background work alive after the turn settles: "working" while
   * subagents/workflows run, "monitoring" when watch loops are the only
   * live work. Optional so old servers/clients interop; absent = none.
   */
  backgroundLiveness: Schema.optional(Schema.NullOr(Schema.Literals(["working", "monitoring"]))),
  /** Server-owned provenance; absent on root threads and from older servers. */
  lineage: Schema.optional(Schema.NullOr(ThreadLineage)),
  /**
   * What the thread's pull request watches show: present only while one is active or ended
   * within a day, so shells of other threads do not grow. Absent from older servers.
   */
  pullRequestWatches: Schema.optionalKey(ThreadPullRequestWatchShell),
  /**
   * How many command watches the node runs for the thread: present only while one does (it keeps
   * the thread from settling on its own). Never the commands. Absent from older servers.
   */
  commandWatchCount: Schema.optionalKey(PositiveInt),
  /**
   * The server-owned follow-up queue's summary: present only while it holds an entry, so shells
   * of other threads do not grow. Absent from older servers. (Thread detail carries the
   * entries as `followUpQueue`.)
   */
  followUpQueueSummary: Schema.optionalKey(ThreadFollowUpQueueShell),
});
export type OrchestrationThreadShell = typeof OrchestrationThreadShell.Type;

/**
 * An archived thread as a shell snapshot lists it for a client that asked for
 * stubs (`archivedThreads: "stub"`): enough to list, count, link to, search and
 * relate it (lineage), without the fields only an open conversation needs
 * (model selection, session, latest turn, goal, pending flags). A client loads
 * the full shell on demand (`getThreadShells`), and any later `thread-upserted`
 * carries the full shell again. Uses the same leaf schemas as the full shell.
 */
export const OrchestrationArchivedThreadStub = Schema.Struct({
  id: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  worktreeId: Schema.optional(Schema.NullOr(WorktreeId)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  archivedAt: IsoDateTime,
  latestUserMessageAt: Schema.NullOr(IsoDateTime),
  /** Server-owned provenance; absent on root threads. */
  lineage: Schema.optional(Schema.NullOr(ThreadLineage)),
  /** As on the full shell, so a group holds together through an archived thread. */
  workGroup: Schema.optionalKey(StoredThreadWorkGroup),
  temporary: Schema.optionalKey(StoredThreadTemporary),
  withBot: Schema.optionalKey(StoredThreadBotMembership),
});
export type OrchestrationArchivedThreadStub = typeof OrchestrationArchivedThreadStub.Type;

/**
 * The node's thread settlement rule, as its shell snapshot carries it so a
 * client that only has the snapshot (a cached or read-only copy) classifies
 * the node's threads by the node's own rule. `autoSettleAfterDays` is the
 * resolved rule: the shared default when the node never set one, null when off.
 */
export const OrchestrationShellSettlementPolicy = Schema.Struct({
  autoSettleAfterDays: SidebarAutoSettleAfterDays,
});
export type OrchestrationShellSettlementPolicy = typeof OrchestrationShellSettlementPolicy.Type;

export const OrchestrationShellSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  projects: Schema.Array(OrchestrationProjectShell),
  worktrees: Schema.optional(Schema.Array(OrchestrationWorktreeShell)),
  threads: Schema.Array(OrchestrationThreadShell),
  updatedAt: IsoDateTime,
  /** Absent from older servers, whose threads follow each client's own rule. */
  settlementPolicy: Schema.optionalKey(OrchestrationShellSettlementPolicy),
});
export type OrchestrationShellSnapshot = typeof OrchestrationShellSnapshot.Type;

/**
 * A shell snapshot taken with `archivedThreads: "stub"`: `threads` lists every
 * unarchived thread as a full shell and `archivedThreadStubs` every archived
 * one, so each live thread is in exactly one of the two. It is never a wire
 * shape of its own: the server sends it as pages (`snapshot-threads`, then
 * `snapshot-archived-threads`) and the client reassembles it. A snapshot
 * without the field (an older server, or no opt-in) lists archived threads in
 * `threads` as full shells.
 */
export type OrchestrationStubbedShellSnapshot = OrchestrationShellSnapshot & {
  readonly archivedThreadStubs?: ReadonlyArray<OrchestrationArchivedThreadStub> | undefined;
};

export const OrchestrationShellStreamEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("project-upserted"),
    sequence: NonNegativeInt,
    project: OrchestrationProjectShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("project-removed"),
    sequence: NonNegativeInt,
    projectId: ProjectId,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-upserted"),
    sequence: NonNegativeInt,
    thread: OrchestrationThreadShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("worktree-upserted"),
    sequence: NonNegativeInt,
    worktree: OrchestrationWorktreeShell,
  }),
  Schema.Struct({
    kind: Schema.Literal("worktree-relocated"),
    sequence: NonNegativeInt,
    worktree: OrchestrationWorktreeShell,
    sourcePath: TrimmedNonEmptyString,
    destinationPath: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("thread-removed"),
    sequence: NonNegativeInt,
    threadId: ThreadId,
  }),
  Schema.Struct({
    kind: Schema.Literal("worktree-removed"),
    sequence: NonNegativeInt,
    worktreeId: WorktreeId,
  }),
]);
export type OrchestrationShellStreamEvent = typeof OrchestrationShellStreamEvent.Type;

/**
 * How a client takes the shell snapshot. `"paged"` asks for it in bounded
 * pieces instead of one message: a `snapshot-begin` header, `snapshot-threads`
 * pages (every unarchived thread before any archived one), and `snapshot-end`.
 * The client applies the assembled snapshot at `snapshot-end`, so no message
 * outgrows a relayed connection however large the shell is. Pages fill one
 * byte budget regardless of archive state; a shell within it is one message.
 */
export const OrchestrationShellSnapshotDelivery = Schema.Literal("paged");
export type OrchestrationShellSnapshotDelivery = typeof OrchestrationShellSnapshotDelivery.Type;

/**
 * Opens a paged shell snapshot. Everything but the threads, plus how many
 * threads the pages will carry: `threadCount` in all, the last
 * `archivedThreadCount` of them archived. With archived stubs, the archived
 * ones are the `snapshot-archived-threads` stubs and the rest the
 * `snapshot-threads` shells.
 */
export const OrchestrationShellSnapshotBeginItem = Schema.Struct({
  kind: Schema.Literal("snapshot-begin"),
  snapshotSequence: NonNegativeInt,
  updatedAt: IsoDateTime,
  projects: Schema.Array(OrchestrationProjectShell),
  worktrees: Schema.optional(Schema.Array(OrchestrationWorktreeShell)),
  threadCount: NonNegativeInt,
  archivedThreadCount: NonNegativeInt,
  settlementPolicy: Schema.optionalKey(OrchestrationShellSettlementPolicy),
});
export type OrchestrationShellSnapshotBeginItem = typeof OrchestrationShellSnapshotBeginItem.Type;

/** One page of a paged shell snapshot's threads, in snapshot order. */
export const OrchestrationShellSnapshotThreadsItem = Schema.Struct({
  kind: Schema.Literal("snapshot-threads"),
  threads: Schema.Array(OrchestrationThreadShell),
});
export type OrchestrationShellSnapshotThreadsItem =
  typeof OrchestrationShellSnapshotThreadsItem.Type;

/**
 * One page of a paged shell snapshot's archived threads as stubs. Only ever
 * sent to a client that asked for `archivedThreads: "stub"`, after every
 * `snapshot-threads` page of the same snapshot.
 */
export const OrchestrationShellSnapshotArchivedThreadsItem = Schema.Struct({
  kind: Schema.Literal("snapshot-archived-threads"),
  threads: Schema.Array(OrchestrationArchivedThreadStub),
});
export type OrchestrationShellSnapshotArchivedThreadsItem =
  typeof OrchestrationShellSnapshotArchivedThreadsItem.Type;

/** Closes a paged shell snapshot; the events after its sequence follow. */
export const OrchestrationShellSnapshotEndItem = Schema.Struct({
  kind: Schema.Literal("snapshot-end"),
});
export type OrchestrationShellSnapshotEndItem = typeof OrchestrationShellSnapshotEndItem.Type;

export const OrchestrationShellSnapshotPageItem = /* @__PURE__ */ Schema.Union([
  OrchestrationShellSnapshotBeginItem,
  OrchestrationShellSnapshotThreadsItem,
  OrchestrationShellSnapshotArchivedThreadsItem,
  OrchestrationShellSnapshotEndItem,
]);
export type OrchestrationShellSnapshotPageItem = typeof OrchestrationShellSnapshotPageItem.Type;

const OrchestrationShellStreamItemMembers = [
  Schema.Struct({
    kind: Schema.Literal("snapshot"),
    snapshot: OrchestrationShellSnapshot,
  }),
  /** Only ever sent to a client that asked for `snapshotDelivery: "paged"`. */
  OrchestrationShellSnapshotBeginItem,
  OrchestrationShellSnapshotThreadsItem,
  /** Only ever sent to a client that asked for `archivedThreads: "stub"` as well. */
  OrchestrationShellSnapshotArchivedThreadsItem,
  OrchestrationShellSnapshotEndItem,
  /**
   * The server accepted `resumeFromSequence`: instead of a snapshot, the events
   * after `fromSequence` follow, and the client keeps the shell it already has.
   * Only ever sent to a client that asked to resume.
   */
  Schema.Struct({
    kind: Schema.Literal("resumed"),
    fromSequence: NonNegativeInt,
  }),
  ...OrchestrationShellStreamEvent.members,
] as const;

/** A shell stream item as the server builds it. */
export const OrchestrationShellStreamItem = /* @__PURE__ */ Schema.Union(
  OrchestrationShellStreamItemMembers,
);
export type OrchestrationShellStreamItem = typeof OrchestrationShellStreamItem.Type;

/**
 * A shell stream item as a client decodes it. A newer node may send a kind
 * this build does not know (a new shell event, sent to every client); it
 * decodes to an `UnknownOrchestrationShellStreamItem` the client skips. A
 * shell event's `sequence` is kept, so the client's shell cursor still passes
 * it. So `sequence` on a shell item always means a shell event sequence: a new
 * non-event kind must name its own sequence field differently (as `snapshot*`
 * and `resumed` do), or older clients would move their cursor to it.
 */
export const OrchestrationShellStreamWireItem = ForwardCompatibleUnion(
  OrchestrationShellStreamItemMembers,
  "kind",
  { sequence: Schema.optionalKey(NonNegativeInt) },
);
export type OrchestrationShellStreamWireItem = typeof OrchestrationShellStreamWireItem.Type;
export type UnknownOrchestrationShellStreamItem = Extract<
  OrchestrationShellStreamWireItem,
  UnknownUnionMember
>;

/**
 * A shell stream item as subscribers see it: a client that takes paged
 * snapshots reassembles the pages into one `snapshot` item before delivery,
 * whose snapshot carries the archived stubs when the server sent any.
 */
export type OrchestrationShellSubscriptionItem =
  | Exclude<
      OrchestrationShellStreamWireItem,
      OrchestrationShellSnapshotPageItem | { readonly kind: "snapshot" }
    >
  | { readonly kind: "snapshot"; readonly snapshot: OrchestrationStubbedShellSnapshot };

export const OrchestrationSubscribeShellInput = Schema.Struct({
  /**
   * The last shell sequence the client applied. A server that still holds every
   * event since then answers `resumed` and replays only those, sparing a full
   * snapshot on every reconnect; otherwise it sends a snapshot as usual. Older
   * servers ignore the field.
   */
  resumeFromSequence: Schema.optional(NonNegativeInt),
  /**
   * `"paged"` asks for every shell snapshot in bounded pages (see
   * `OrchestrationShellSnapshotDelivery`). Absent, a snapshot is one `snapshot`
   * item, which every client understands; older servers ignore the field and
   * keep sending that.
   */
  snapshotDelivery: Schema.optional(OrchestrationShellSnapshotDelivery),
  /**
   * `"stub"` asks for archived threads as stubs (`OrchestrationArchivedThreadStub`)
   * in `snapshot-archived-threads` pages instead of full shells. Honoured only
   * with `snapshotDelivery: "paged"`; the snapshot still lists every live
   * thread. Live `thread-upserted` items keep carrying full shells. Absent, or
   * from an older server, which ignores the field, archived threads arrive as
   * full shells.
   */
  archivedThreads: Schema.optional(Schema.Literal("stub")),
});
export type OrchestrationSubscribeShellInput = typeof OrchestrationSubscribeShellInput.Type;

/**
 * The last orchestration sequence the client applied for this thread. A server
 * that still holds every event since then answers `resumed` and replays only
 * the thread's missed events; otherwise it sends a snapshot. Older servers
 * ignore the field.
 */
const ThreadResumeFromSequence = Schema.optional(NonNegativeInt);

/**
 * Whether the subscription serves a view the user has open (`"active"`) or
 * only keeps the thread warm (`"passive"`: a sidebar prewarm, a retained idle
 * thread). Provider history recovery runs only for active subscriptions; a
 * passive one turns active through `orchestration.setThreadHistoryRecovery`.
 * Absent means active, which is what older clients get.
 */
export const OrchestrationThreadHistoryRecoveryMode = Schema.Literals(["active", "passive"]);
export type OrchestrationThreadHistoryRecoveryMode =
  typeof OrchestrationThreadHistoryRecoveryMode.Type;

export const OrchestrationSubscribeThreadInput = Schema.Struct({
  threadId: ThreadId,
  resumeFromSequence: ThreadResumeFromSequence,
  historyRecovery: Schema.optional(OrchestrationThreadHistoryRecoveryMode),
});
export type OrchestrationSubscribeThreadInput = typeof OrchestrationSubscribeThreadInput.Type;

export const OrchestrationThreadDetailSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  thread: OrchestrationThread,
});
export type OrchestrationThreadDetailSnapshot = typeof OrchestrationThreadDetailSnapshot.Type;

export const OrchestrationThreadHistoryCursor = TrimmedNonEmptyString.pipe(
  Schema.brand("OrchestrationThreadHistoryCursor"),
);
export type OrchestrationThreadHistoryCursor = typeof OrchestrationThreadHistoryCursor.Type;

export const OrchestrationThreadHistoryCollection = Schema.Literals([
  "messages",
  "proposedPlans",
  "activities",
  "checkpoints",
]);
export type OrchestrationThreadHistoryCollection = typeof OrchestrationThreadHistoryCollection.Type;

export const OrchestrationThreadHistoryLimits = Schema.Struct({
  messages: PositiveInt,
  proposedPlans: PositiveInt,
  activities: PositiveInt,
  checkpoints: PositiveInt,
});
export type OrchestrationThreadHistoryLimits = typeof OrchestrationThreadHistoryLimits.Type;

export const OrchestrationThreadHistoryPageInfo = Schema.Struct({
  oldestCursor: Schema.NullOr(OrchestrationThreadHistoryCursor),
  newestCursor: Schema.NullOr(OrchestrationThreadHistoryCursor),
  hasMoreBefore: Schema.Boolean,
});
export type OrchestrationThreadHistoryPageInfo = typeof OrchestrationThreadHistoryPageInfo.Type;

export const OrchestrationThreadHistoryState = Schema.Struct({
  messages: OrchestrationThreadHistoryPageInfo,
  proposedPlans: OrchestrationThreadHistoryPageInfo,
  activities: OrchestrationThreadHistoryPageInfo,
  checkpoints: OrchestrationThreadHistoryPageInfo,
});
export type OrchestrationThreadHistoryState = typeof OrchestrationThreadHistoryState.Type;

/**
 * How a window or history page sends activity payloads. `"preview"` bounds each
 * large payload (see `OrchestrationThreadActivity.payloadPreview`); absent means
 * full payloads, which is all an older client understands. Older servers ignore
 * the field and send full payloads, which a client that asked for previews
 * handles unchanged.
 */
export const OrchestrationActivityPayloadMode = Schema.Literals(["full", "preview"]);
export type OrchestrationActivityPayloadMode = typeof OrchestrationActivityPayloadMode.Type;

/**
 * How a window or history page sends very long finished messages.
 * `"preview"` sends the head of each with `OrchestrationMessage.textPreview`
 * set; absent means whole texts, all an older client understands. Older
 * servers ignore the field and send whole texts.
 */
export const OrchestrationMessageTextMode = Schema.Literals(["full", "preview"]);
export type OrchestrationMessageTextMode = typeof OrchestrationMessageTextMode.Type;

/**
 * How a window or history page sends checkpoint file lists. `"summary"` leaves
 * every list out and says how many files it holds
 * (`OrchestrationCheckpointSummary.filesDeferred`); a client reads the files of
 * a diff through a paged file view (`OrchestrationTurnDiffFileViewRequest`).
 * Absent means whole lists, all an older client understands. Older servers
 * ignore the field and send whole lists, which a client that asked for
 * summaries handles unchanged. Live `thread.turn-diff-completed` events keep
 * their whole list.
 */
export const OrchestrationCheckpointFileMode = Schema.Literals(["full", "summary"]);
export type OrchestrationCheckpointFileMode = typeof OrchestrationCheckpointFileMode.Type;

export const OrchestrationGetThreadWindowInput = Schema.Struct({
  threadId: ThreadId,
  limits: OrchestrationThreadHistoryLimits,
  activityPayloads: Schema.optional(OrchestrationActivityPayloadMode),
  messageText: Schema.optional(OrchestrationMessageTextMode),
  checkpointFiles: Schema.optional(OrchestrationCheckpointFileMode),
});
export type OrchestrationGetThreadWindowInput = typeof OrchestrationGetThreadWindowInput.Type;

/** How many threads one `getThreadShells` request may name. */
export const ORCHESTRATION_GET_THREAD_SHELLS_MAX_IDS = 100;

/**
 * Full shells of the named threads, for a client holding archived stubs
 * (`archivedThreads: "stub"`) that needs a thread's full shell, such as when
 * it opens an archived conversation.
 */
export const OrchestrationGetThreadShellsInput = Schema.Struct({
  threadIds: Schema.Array(ThreadId).check(
    Schema.isMaxLength(ORCHESTRATION_GET_THREAD_SHELLS_MAX_IDS),
  ),
});
export type OrchestrationGetThreadShellsInput = typeof OrchestrationGetThreadShellsInput.Type;

export const OrchestrationGetThreadShellsResult = Schema.Struct({
  /** The projection sequence the shells were read at. */
  snapshotSequence: NonNegativeInt,
  /** Shells of the named live threads, in request order. A deleted or unknown id is left out. */
  threads: Schema.Array(OrchestrationThreadShell),
  /**
   * Named threads the response's byte budget left out (it stays far below the
   * relay message cap); ask for them again. Empty when every shell fitted.
   */
  remainingThreadIds: Schema.Array(ThreadId),
});
export type OrchestrationGetThreadShellsResult = typeof OrchestrationGetThreadShellsResult.Type;

/**
 * Moves this connection's subscriptions of one thread between serving an open
 * view (`"active"`) and keeping the thread warm (`"passive"`). Turning active
 * runs the history recovery a view's subscription runs when it opens.
 */
export const OrchestrationSetThreadHistoryRecoveryInput = Schema.Struct({
  threadId: ThreadId,
  mode: OrchestrationThreadHistoryRecoveryMode,
});
export type OrchestrationSetThreadHistoryRecoveryInput =
  typeof OrchestrationSetThreadHistoryRecoveryInput.Type;

export const OrchestrationSubscribeThreadWindowInput = Schema.Struct({
  threadId: ThreadId,
  limits: OrchestrationThreadHistoryLimits,
  resumeFromSequence: ThreadResumeFromSequence,
  historyRecovery: Schema.optional(OrchestrationThreadHistoryRecoveryMode),
  activityPayloads: Schema.optional(OrchestrationActivityPayloadMode),
  /**
   * How the live and replayed `thread.activity-appended` events of this
   * subscription carry their payloads. `"preview"` bounds each large payload
   * as a window does (`OrchestrationThreadActivity.payloadPreview`), and the
   * client reads the stored one through `orchestration.getActivityPayload`.
   * Absent means full payloads, what an older client gets; an older server
   * ignores the field and sends full payloads.
   */
  liveActivityPayloads: Schema.optional(OrchestrationActivityPayloadMode),
  messageText: Schema.optional(OrchestrationMessageTextMode),
  checkpointFiles: Schema.optional(OrchestrationCheckpointFileMode),
  /** See `OrchestrationLiveEventForm`. */
  liveEventForm: Schema.optional(Schema.Literals(["full", "slim"])),
});
export type OrchestrationSubscribeThreadWindowInput =
  typeof OrchestrationSubscribeThreadWindowInput.Type;

export const OrchestrationThreadWindowSnapshot = Schema.Struct({
  snapshotSequence: NonNegativeInt,
  thread: OrchestrationThread,
  history: OrchestrationThreadHistoryState,
  /**
   * The directory the thread's next turn runs in (its worktree, else its project root), as the
   * server resolves it when starting a provider session. Absent from older servers and when the
   * thread has no resolvable project.
   */
  workspaceCwd: Schema.optional(TrimmedNonEmptyString),
});
export type OrchestrationThreadWindowSnapshot = typeof OrchestrationThreadWindowSnapshot.Type;

export const OrchestrationThreadHistoryPageMode = Schema.Struct({
  kind: Schema.Literal("before"),
  cursor: OrchestrationThreadHistoryCursor,
});
export type OrchestrationThreadHistoryPageMode = typeof OrchestrationThreadHistoryPageMode.Type;

/**
 * Narrows a `messages` page to some of the thread's messages; the page's
 * cursors and `hasMoreBefore` then page through those alone. `"artifacts"`:
 * messages that carry artifacts (`@ryco/shared/threadArtifacts`): assistant
 * messages with attachments, and messages with handed-over attachments. What a
 * thread's artifacts list reads. Older servers ignore the field and send every
 * message, which a client that asked for a filter narrows itself.
 */
export const OrchestrationThreadHistoryMessageFilter = Schema.Literals(["artifacts"]);
export type OrchestrationThreadHistoryMessageFilter =
  typeof OrchestrationThreadHistoryMessageFilter.Type;

export const OrchestrationGetThreadHistoryPageInput = Schema.Union([
  Schema.Struct({
    threadId: ThreadId,
    collection: OrchestrationThreadHistoryCollection,
    mode: OrchestrationThreadHistoryPageMode,
    limit: PositiveInt,
    activityPayloads: Schema.optional(OrchestrationActivityPayloadMode),
    /** Only read for the `messages` collection. */
    messageFilter: Schema.optional(OrchestrationThreadHistoryMessageFilter),
    /** Only read for the `messages` collection. */
    messageText: Schema.optional(OrchestrationMessageTextMode),
    /** Only read for the `checkpoints` collection. */
    checkpointFiles: Schema.optional(OrchestrationCheckpointFileMode),
  }),
  Schema.Struct({
    threadId: ThreadId,
    collection: Schema.Literal("messages"),
    mode: Schema.Struct({
      kind: Schema.Literal("around"),
      anchorId: MessageId,
    }),
    limit: PositiveInt,
  }),
]);
export type OrchestrationGetThreadHistoryPageInput =
  typeof OrchestrationGetThreadHistoryPageInput.Type;

const OrchestrationThreadMessageHistoryPage = Schema.Struct({
  collection: Schema.Literal("messages"),
  snapshotSequence: NonNegativeInt,
  items: Schema.Array(OrchestrationMessage),
  page: OrchestrationThreadHistoryPageInfo,
});
const OrchestrationThreadProposedPlanHistoryPage = Schema.Struct({
  collection: Schema.Literal("proposedPlans"),
  snapshotSequence: NonNegativeInt,
  items: Schema.Array(OrchestrationProposedPlan),
  page: OrchestrationThreadHistoryPageInfo,
});
const OrchestrationThreadActivityHistoryPage = Schema.Struct({
  collection: Schema.Literal("activities"),
  snapshotSequence: NonNegativeInt,
  items: Schema.Array(OrchestrationThreadActivity),
  page: OrchestrationThreadHistoryPageInfo,
});
const OrchestrationThreadCheckpointHistoryPage = Schema.Struct({
  collection: Schema.Literal("checkpoints"),
  snapshotSequence: NonNegativeInt,
  items: Schema.Array(OrchestrationCheckpointSummary),
  page: OrchestrationThreadHistoryPageInfo,
});

export const OrchestrationThreadHistoryPage = Schema.Union([
  OrchestrationThreadMessageHistoryPage,
  OrchestrationThreadProposedPlanHistoryPage,
  OrchestrationThreadActivityHistoryPage,
  OrchestrationThreadCheckpointHistoryPage,
]);
export type OrchestrationThreadHistoryPage = typeof OrchestrationThreadHistoryPage.Type;

export const OrchestrationGetActivityPayloadInput = Schema.Struct({
  threadId: ThreadId,
  activityId: EventId,
});
export type OrchestrationGetActivityPayloadInput = typeof OrchestrationGetActivityPayloadInput.Type;

export const OrchestrationGetActivityPayloadResult = Schema.Struct({
  activityId: EventId,
  /** The stored payload, or a preview of it when it exceeds what one response carries. */
  payload: Schema.Unknown,
  /** Encoded size of the stored payload. */
  fullBytes: NonNegativeInt,
  /** Whether `payload` is still a preview: the stored payload is larger than a response carries. */
  truncated: Schema.Boolean,
});
export type OrchestrationGetActivityPayloadResult =
  typeof OrchestrationGetActivityPayloadResult.Type;

export const OrchestrationGetMessageTextInput = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
});
export type OrchestrationGetMessageTextInput = typeof OrchestrationGetMessageTextInput.Type;

export const OrchestrationGetMessageTextResult = Schema.Struct({
  messageId: MessageId,
  /** The whole text, or its head when it exceeds what one response carries. */
  text: Schema.String,
  /** Length of the whole text, in UTF-16 code units. */
  fullLength: NonNegativeInt,
  /** Whether `text` is still cut short. */
  truncated: Schema.Boolean,
});
export type OrchestrationGetMessageTextResult = typeof OrchestrationGetMessageTextResult.Type;

export class OrchestrationGetMessageTextError extends Schema.TaggedError<OrchestrationGetMessageTextError>()(
  "OrchestrationGetMessageTextError",
  {
    reason: Schema.Literals(["not-found", "unavailable"]),
    threadId: ThreadId,
    messageId: MessageId,
  },
) {}

export class OrchestrationGetActivityPayloadError extends Schema.TaggedError<OrchestrationGetActivityPayloadError>()(
  "OrchestrationGetActivityPayloadError",
  {
    reason: Schema.Literals(["not-found", "unavailable"]),
    threadId: ThreadId,
    activityId: EventId,
  },
) {}

export class OrchestrationThreadHistoryError extends Schema.TaggedError<OrchestrationThreadHistoryError>()(
  "OrchestrationThreadHistoryError",
  {
    reason: Schema.Literals([
      "invalid-cursor",
      "stale-cursor",
      "unsupported-version",
      "thread-not-found",
    ]),
    threadId: ThreadId,
    collection: Schema.optional(OrchestrationThreadHistoryCollection),
  },
) {}

export const ProjectCreateCommand = Schema.Struct({
  type: Schema.Literal("project.create"),
  commandId: CommandId,
  projectId: ProjectId,
  /** Absent creates a regular project. */
  kind: Schema.optional(ProjectKind),
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  projectMetadataDir: Schema.optional(ProjectMetadataDir).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROJECT_METADATA_DIR)),
  ),
  createWorkspaceRootIfMissing: Schema.optional(Schema.Boolean),
  /** @deprecated Accepted for old clients; project model defaults are ignored. */
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  createdAt: IsoDateTime,
});

const ProjectMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("project.meta.update"),
  commandId: CommandId,
  projectId: ProjectId,
  /** Optional compare-and-set guard used by governed mutation flows. */
  expectedUpdatedAt: Schema.optional(IsoDateTime),
  /** Only `chat` -> `project` (promotion) is accepted; the same kind is a no-op. */
  kind: Schema.optional(ProjectKind),
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  projectMetadataDir: Schema.optional(ProjectMetadataDir),
  /** @deprecated Accepted for old clients; project model defaults are ignored. */
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  preferredRemoteName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  /**
   * Pin or unpin the project; the node stamps `pinnedAt`. Nodes without the
   * `projectOrganization` capability ignore it, so clients only offer it where advertised.
   */
  pinned: Schema.optional(Schema.Boolean),
  /** Archive or unarchive the project; the node stamps `archivedAt`. Like `pinned`. */
  archived: Schema.optional(Schema.Boolean),
});

const ProjectAvatarSetCommand = Schema.Struct({
  type: Schema.Literal("project.avatar.set"),
  commandId: CommandId,
  projectId: ProjectId,
  contentHash: Schema.NullOr(TrimmedNonEmptyString),
});

/**
 * Makes a thread its project's bot, or changes the bot it already is. Absent settings keep their
 * value. A project has one bot: naming another thread is refused until the first is removed.
 */
const ProjectBotSetCommand = Schema.Struct({
  type: Schema.Literal("project.bot.set"),
  commandId: CommandId,
  projectId: ProjectId,
  threadId: ThreadId,
  paused: Schema.optional(Schema.Boolean),
  maxConcurrent: Schema.optional(ProjectBotMaxConcurrent),
});

/** Removes the project's bot and gives its threads back; no thread is deleted. */
const ProjectBotRemoveCommand = Schema.Struct({
  type: Schema.Literal("project.bot.remove"),
  commandId: CommandId,
  projectId: ProjectId,
});

const ProjectDeleteCommand = Schema.Struct({
  type: Schema.Literal("project.delete"),
  commandId: CommandId,
  projectId: ProjectId,
  force: Schema.optional(Schema.Boolean),
  /** Optional compare-and-set guards used by governed mutation flows. */
  expectedUpdatedAt: Schema.optional(IsoDateTime),
  expectedThreadIds: Schema.optional(Schema.Array(ThreadId)),
});

const ThreadCreateCommand = Schema.Struct({
  type: Schema.Literal("thread.create"),
  commandId: CommandId,
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  /** MCP servers and skills this thread switches on or off (`agentTools.ts`). Absent: inherit. */
  toolOverrides: Schema.optionalKey(AgentToolOverrides),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  /** Creates a temporary chat, which the node deletes by this rule. */
  temporary: Schema.optionalKey(TemporaryThreadRule),
  createdAt: IsoDateTime,
});

/** Server-originated only (Agent Control). Never part of ClientOrchestrationCommand. */
const ThreadDelegatedCreateCommand = /* @__PURE__ */ Schema.Struct({
  ...ThreadCreateCommand.fields,
  type: Schema.Literal("thread.delegated.create"),
  parentThreadId: ThreadId,
  /**
   * The person's delegation limits when the command was made (`AgentControlDelegationLimits`).
   * The decider refuses a child past them, so concurrent requests cannot overshoot a budget.
   */
  delegationLimits: Schema.optional(
    Schema.Struct({
      maxDepth: Schema.NullOr(PositiveInt),
      maxTasksPerTree: Schema.NullOr(PositiveInt),
    }),
  ),
});
export type ThreadDelegatedCreateCommand = typeof ThreadDelegatedCreateCommand.Type;

/** Permanent deletion. Only a trashed (or never-used) thread can be deleted. */
const ThreadDeleteCommand = Schema.Struct({
  type: Schema.Literal("thread.delete"),
  commandId: CommandId,
  threadId: ThreadId,
});

/** Recoverable removal: hidden everywhere, history and assets preserved. */
const ThreadTrashCommand = Schema.Struct({
  type: Schema.Literal("thread.trash"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUntrashCommand = Schema.Struct({
  type: Schema.Literal("thread.untrash"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadArchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.archive"),
  commandId: CommandId,
  threadId: ThreadId,
});

// Receipts are short-lived and owned by the server; clients cannot supply restoration state.
const ThreadSidebarUndoCommand = Schema.Struct({
  type: Schema.Literal("thread.sidebar.undo"),
  commandId: CommandId,
  threadId: ThreadId,
  undoCommandId: CommandId,
});

const ThreadUnarchiveCommand = Schema.Struct({
  type: Schema.Literal("thread.unarchive"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadSnoozeCommand = Schema.Struct({
  type: Schema.Literal("thread.snooze"),
  commandId: CommandId,
  threadId: ThreadId,
  snoozedUntil: IsoDateTime,
});
const ThreadUnsnoozeCommand = Schema.Struct({
  type: Schema.Literal("thread.unsnooze"),
  commandId: CommandId,
  threadId: ThreadId,
});

/** Puts a thread on the Hidden shelf until it needs the user. Hiding again restarts the shelf time. */
const ThreadHideCommand = Schema.Struct({
  type: Schema.Literal("thread.hide"),
  commandId: CommandId,
  threadId: ThreadId,
});
const ThreadUnhideCommand = Schema.Struct({
  type: Schema.Literal("thread.unhide"),
  commandId: CommandId,
  threadId: ThreadId,
});

/**
 * Adds (`tagged: true`) or removes a tag. Matches case-insensitively, so adding a tag the thread
 * has in another case changes nothing. Not thread activity: `updatedAt` stays.
 */
const ThreadTagSetCommand = Schema.Struct({
  type: Schema.Literal("thread.tag.set"),
  commandId: CommandId,
  threadId: ThreadId,
  tag: ThreadTag,
  tagged: Schema.Boolean,
});

/**
 * The user's own title for the work group that starts from this thread, or null for the generated
 * one again. Not thread activity: `updatedAt` stays.
 */
const ThreadWorkGroupRenameCommand = Schema.Struct({
  type: Schema.Literal("thread.work-group.rename"),
  commandId: CommandId,
  threadId: ThreadId,
  title: Schema.NullOr(WorkGroupTitle),
});

/**
 * Server-only: what the node learned about the thread's work group. Records what is missing and
 * nothing else: a thread keeps the first `startedBy` and the first generated `title` it got.
 */
const ThreadWorkGroupRecordCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.work-group.record"),
  commandId: CommandId,
  threadId: ThreadId,
  startedBy: Schema.optionalKey(WorkGroupStartedBy),
  peer: Schema.optionalKey(WorkGroupPeer),
  title: Schema.optionalKey(WorkGroupTitle),
});
export type ThreadWorkGroupRecordCommand = typeof ThreadWorkGroupRecordCommand.Type;

/**
 * What deletes a temporary chat, or null to keep it as an ordinary one, with the chats its agent
 * started. An ordinary chat can only become temporary before its first message. Setting a rule starts its time over.
 * Not thread activity: `updatedAt` stays.
 */
const ThreadTemporarySetCommand = Schema.Struct({
  type: Schema.Literal("thread.temporary.set"),
  commandId: CommandId,
  threadId: ThreadId,
  rule: Schema.NullOr(TemporaryThreadRule),
});

/**
 * Server-only (the temporary chat runtime): when the node deletes the chat because no app shows
 * it, or null once one does again.
 */
const ThreadTemporaryCloseCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.temporary.close"),
  commandId: CommandId,
  threadId: ThreadId,
  closesAt: Schema.NullOr(IsoDateTime),
});

/**
 * Server-only (the temporary chat runtime): deletes a temporary chat permanently, without Trash.
 * The decider checks again that it is still temporary and that no turn runs in it.
 */
const ThreadTemporaryDeleteCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.temporary.delete"),
  commandId: CommandId,
  threadId: ThreadId,
  reason: TemporaryThreadDeletionReason,
  createdAt: IsoDateTime,
});

/**
 * The person gives a thread to its project's bot, or takes it back. Asking for what already holds
 * changes nothing. Not thread activity: `updatedAt` stays.
 */
const ThreadBotMembershipSetCommand = Schema.Struct({
  type: Schema.Literal("thread.bot-membership.set"),
  commandId: CommandId,
  threadId: ThreadId,
  member: Schema.Boolean,
});

/** Per-thread auto-resume override for the thread's current usage limit. */
const ThreadUsageLimitConfigureCommand = Schema.Struct({
  type: Schema.Literal("thread.usage-limit.configure"),
  commandId: CommandId,
  threadId: ThreadId,
  limitId: ThreadUsageLimitId,
  autoResume: Schema.NullOr(Schema.Boolean),
  createdAt: IsoDateTime,
});

const ThreadSettleCommand = Schema.Struct({
  type: Schema.Literal("thread.settle"),
  commandId: CommandId,
  threadId: ThreadId,
});

const ThreadUnsettleCommand = Schema.Struct({
  type: Schema.Literal("thread.unsettle"),
  commandId: CommandId,
  threadId: ThreadId,
  reason: Schema.Literal("user"),
});

const ThreadMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("thread.meta.update"),
  commandId: CommandId,
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  /**
   * Applies the update only while the thread records this branch (null: none), or already
   * records `branch`: a late automatic branch write never overwrites a newer branch change.
   */
  expectedBranch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  /**
   * Applies the update only while the thread's title is this one, or already is `title`: a
   * generated title never overwrites a rename made while it was generated.
   */
  expectedTitle: Schema.optional(TrimmedNonEmptyString),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
});

const ThreadRuntimeModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.runtime-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  createdAt: IsoDateTime,
});

const ThreadInteractionModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.interaction-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode,
  createdAt: IsoDateTime,
});

const ThreadTokenModeSetCommand = Schema.Struct({
  type: Schema.Literal("thread.token-mode.set"),
  commandId: CommandId,
  threadId: ThreadId,
  tokenMode: AgentTokenMode,
  createdAt: IsoDateTime,
});

/** Replaces the thread's tool switches; a live idle session restarts with them. */
const ThreadToolOverridesSetCommand = Schema.Struct({
  type: Schema.Literal("thread.tool-overrides.set"),
  commandId: CommandId,
  threadId: ThreadId,
  toolOverrides: AgentToolOverrides,
  createdAt: IsoDateTime,
});

const ThreadGoalSetCommand = Schema.Struct({
  type: Schema.Literal("thread.goal.set"),
  startTurn: Schema.optional(Schema.Boolean),
  commandId: CommandId,
  threadId: ThreadId,
  ...ThreadGoalUpdate.fields,
  createdAt: IsoDateTime,
});

const ThreadGoalClearCommand = Schema.Struct({
  type: Schema.Literal("thread.goal.clear"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

const ThreadTurnStartBootstrapCreateThread = Schema.Struct({
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  /** MCP servers and skills this thread switches on or off (`agentTools.ts`). Absent: inherit. */
  toolOverrides: Schema.optionalKey(AgentToolOverrides),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  /** Creates a temporary chat, which the node deletes by this rule. */
  temporary: Schema.optionalKey(TemporaryThreadRule),
  createdAt: IsoDateTime,
});

const ThreadTurnStartBootstrapPrepareWorktree = Schema.Struct({
  fetchOrigin: Schema.optional(Schema.Boolean),
  projectCwd: TrimmedNonEmptyString,
  baseBranch: TrimmedNonEmptyString,
  branch: Schema.optional(TrimmedNonEmptyString),
});

/** Bounds a chat's title seed and the title it is given on promotion. */
export const CHAT_PROJECT_TITLE_MAX_CHARS = 200;

/**
 * Shown when work (a turn, provider session, terminal or file write) is refused because the chat's
 * folder is moving into a project. The move settles in moments, so retrying shortly succeeds.
 */
export const PROJECT_RELOCATION_PENDING_MESSAGE =
  "This chat is being moved into a project. Try again in a moment.";

/**
 * First send of a "No project" chat. The server, not the client, allocates the chat folder
 * under its chats root, creates a `chat` project with `projectId` there, and then continues
 * with `createThread` for that project. Mutually exclusive with `prepareWorktree` and
 * `requireWorktree`: a chat folder is a plain directory, never a Git worktree.
 */
const ThreadTurnStartBootstrapCreateChatProject = Schema.Struct({
  projectId: ProjectId,
  /** Seeds the chat title and its folder name; the folder name never changes afterwards. */
  titleSeed: TrimmedNonEmptyString.check(Schema.isMaxLength(CHAT_PROJECT_TITLE_MAX_CHARS)),
});

const ThreadTurnStartBootstrap = Schema.Struct({
  /** Reject a turn unless this bootstrap creates a fresh isolated Git worktree. */
  requireWorktree: Schema.optional(Schema.Boolean),
  createChatProject: Schema.optional(ThreadTurnStartBootstrapCreateChatProject),
  createThread: Schema.optional(ThreadTurnStartBootstrapCreateThread),
  prepareWorktree: Schema.optional(ThreadTurnStartBootstrapPrepareWorktree),
  runSetupScript: Schema.optional(Schema.Boolean),
}).check(
  Schema.makeFilter((bootstrap) => {
    if (bootstrap.createChatProject === undefined) return undefined;
    if (bootstrap.prepareWorktree !== undefined || bootstrap.requireWorktree === true)
      return "A chat without a project cannot also prepare a Git worktree";
    if (bootstrap.createThread?.projectId !== bootstrap.createChatProject.projectId)
      return "A chat without a project must create its first thread in that chat";
    return undefined;
  }),
);

export type ThreadTurnStartBootstrap = typeof ThreadTurnStartBootstrap.Type;

/**
 * "Continue on another computer": records on the original thread that its conversation continues
 * on another machine (`thread.continued-elsewhere` activity). Sent by the client to the original's
 * node once the other machine created the continuation; the original is otherwise unchanged. The
 * decider refuses it while the thread works or waits on the user (`threadProjectMoveBlocker`),
 * so a thread that started a turn after the conversation was read is never marked.
 */
const ThreadContinuationRecordCommand = Schema.Struct({
  type: Schema.Literal("thread.continuation.record"),
  commandId: CommandId,
  threadId: ThreadId,
  continuation: ThreadContinuedElsewherePayload,
  createdAt: IsoDateTime,
});
export type ThreadContinuationRecordCommand = typeof ThreadContinuationRecordCommand.Type;

/**
 * "Move to project": the thread changes project on the same node (see `threadMove.ts`). The
 * decider refuses it while the thread works or waits on the user, and for a stale client: the
 * move applies only while the thread is still in `expectedProjectId`, so a replayed or late
 * command never moves it twice or back.
 */
const ThreadProjectMoveCommand = Schema.Struct({
  type: Schema.Literal("thread.project.move"),
  commandId: CommandId,
  threadId: ThreadId,
  expectedProjectId: ProjectId,
  projectId: ProjectId,
  /**
   * Moving to "No project": the server first creates this chat (a new folder under its chats
   * root, as a chat's first send does), then moves the thread into it. `projectId` must name it.
   */
  createChatProject: Schema.optional(ThreadTurnStartBootstrapCreateChatProject),
  createdAt: IsoDateTime,
}).check(
  Schema.makeFilter((command) =>
    command.createChatProject !== undefined &&
    command.createChatProject.projectId !== command.projectId
      ? "A move to a new chat must move the thread into that chat"
      : undefined,
  ),
);
export type ThreadProjectMoveCommand = typeof ThreadProjectMoveCommand.Type;

/**
 * What a server wake (a queued turn start the server sends on its own) delivers: a delegated
 * result, a pull request watch update, or the next turn toward the thread's goal. Only the
 * wording of its rejections and restart notices depends on it; all pass the same fence.
 */
export const ServerWakeSource = Schema.Literals([
  "delegation-return",
  "pull-request-watch",
  "goal-continuation",
  "follow-up-queue",
  "command-watch",
]);
export type ServerWakeSource = typeof ServerWakeSource.Type;

/**
 * Server wake fence (delegated results, pull request watch updates). Legacy fields
 * (`turnMessageId`, `turnId`, `runtimeSessionId`, `providerInstanceId`) are decoded for stored
 * events and ledger commands and ignored.
 */
export const DelegationReturnGuard = Schema.Struct({
  latestUserMessageId: Schema.NullOr(MessageId),
  projectId: ProjectId,
  runtimeMode: RuntimeMode,
  worktreePath: Schema.NullOr(Schema.String),
  /** Absent on delegated results, so their commands and stored events stay unchanged. */
  source: Schema.optional(ServerWakeSource),
  turnMessageId: Schema.optional(MessageId),
  turnId: Schema.optional(TurnId),
  runtimeSessionId: Schema.optional(RuntimeSessionId),
  providerInstanceId: Schema.optional(ProviderInstanceId),
});
export type DelegationReturnGuard = typeof DelegationReturnGuard.Type;
export const ClaudeResumeGuard = Schema.Struct({
  requireReady: Schema.Boolean,
  /**
   * The runtime the review saw. Null when the session had none (it was stopped): the send is
   * then accepted only while still no runtime is bound, so the review stays current until the
   * next turn starts one.
   */
  runtimeSessionId: Schema.NullOr(RuntimeSessionId),
  latestTurnId: Schema.NullOr(TurnId),
  modelSelection: ModelSelection,
});
export type ClaudeResumeGuard = typeof ClaudeResumeGuard.Type;

/**
 * Server-only optimistic fence for an automatic continuation after a restart. Never part
 * of `ClientThreadTurnStartCommand`: client decode strips it, so it cannot be forged.
 */
export const RestartContinuationGuard = Schema.Struct({
  sourceTurnId: TurnId,
  expectedLatestTurnState: Schema.Literals(["interrupted", "completed"]),
  latestUserMessageId: Schema.NullOr(MessageId),
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  worktreePath: Schema.NullOr(Schema.String),
  providerInstanceId: ProviderInstanceId,
});
export type RestartContinuationGuard = typeof RestartContinuationGuard.Type;

/**
 * Message ids the server mints for user-role messages no person typed: a delegated task's
 * result waking its parent (`delegation-result:`), Agent Control sends
 * (`message-agent-control-<operation>-<step>`; `-send-message` is an agent's message to an
 * existing thread, naming its sender as `-from:<thread>` before the suffix, see
 * `@ryco/shared/interThreadMessage`), the next turn toward a thread's goal (`goal-continuation:`),
 * a pull request watch's update (`pull-request-watch:<thread>:<uuid>`) and a command watch's
 * (`command-watch:<thread>:<uuid>`). Clients render them by origin and may never send or queue
 * them.
 */
export const DELEGATION_RESULT_MESSAGE_ID_PREFIX = "delegation-result:";
export const AGENT_CONTROL_MESSAGE_ID_PREFIX = "message-agent-control-";
/**
 * What an integration did to a thread without a message (stopped, renamed, archived). Its payload
 * is `{via, name, brand, action}`, its summary the whole sentence.
 */
export const INTEGRATION_ACTION_ACTIVITY_KIND = "integration.action" satisfies ThreadActivityKind;
export const AGENT_SENT_MESSAGE_ID_SUFFIX = "-send-message";
/** The server's goal continuation module keeps its own copy (it imports no values). */
export const GOAL_CONTINUATION_MESSAGE_ID_PREFIX = "goal-continuation:";
export const PULL_REQUEST_WATCH_WAKE_MESSAGE_PREFIX = "pull-request-watch:";
export const COMMAND_WATCH_WAKE_MESSAGE_PREFIX = "command-watch:";
export const SERVER_MINTED_MESSAGE_ID_PREFIXES: ReadonlyArray<string> = [
  DELEGATION_RESULT_MESSAGE_ID_PREFIX,
  AGENT_CONTROL_MESSAGE_ID_PREFIX,
  GOAL_CONTINUATION_MESSAGE_ID_PREFIX,
  PULL_REQUEST_WATCH_WAKE_MESSAGE_PREFIX,
  COMMAND_WATCH_WAKE_MESSAGE_PREFIX,
];

/**
 * Asks the node to refuse this `thread.turn.start` with `modelSwitchBlockedByBackgroundWork`,
 * recording nothing, when its model switch would end native background tasks the thread's
 * provider runtime still runs. Senders that handle that refusal set it on every turn start. A
 * turn start without it switches as it always did and ends the tasks: clients that predate the
 * refusal cannot handle it (an older mobile outbox would drop the refused message), so the node
 * refuses only those that ask. A turn start that switches nothing ignores it.
 */
const KeepBackgroundWork = Schema.optional(Schema.Literal(true));

/**
 * Set instead of `keepBackgroundWork` on a `thread.turn.start` sent again after the node refused
 * its model switch and the user chose to stop those tasks: the switch then proceeds, and
 * replacing the provider runtime ends whatever still runs. It wins over `keepBackgroundWork`.
 */
const StopBackgroundWork = Schema.optional(Schema.Literal(true));

/**
 * Server-only (the follow-up queue drain): the turn start sends the queue's head, which must
 * still be this entry at this revision. The entry leaves the queue in the same event batch, so
 * it is never both queued and sent. Never part of `ClientThreadTurnStartCommand`.
 */
export const FollowUpQueueDispatch = Schema.Struct({
  messageId: MessageId,
  revision: PositiveInt,
});
export type FollowUpQueueDispatch = typeof FollowUpQueueDispatch.Type;

/**
 * A `thread.turn.start` whose message answers a Codex optional question after the question's
 * turn ended. The node records the question answered in the same commit as the message, so the
 * card leaves every client and a second answer is refused. While the question's turn still runs,
 * clients answer with `thread.user-input.respond` instead, which steers that turn.
 */
export const OptionalQuestionTurnAnswer = Schema.Struct({
  requestId: ApprovalRequestId,
  userInputIdentity: ApprovalResponseIdentity,
  answers: ProviderUserInputAnswers,
});
export type OptionalQuestionTurnAnswer = typeof OptionalQuestionTurnAnswer.Type;

export const ThreadTurnStartCommand = Schema.Struct({
  claudeResumeGuard: Schema.optional(ClaudeResumeGuard),
  restartContinuationGuard: Schema.optional(RestartContinuationGuard),
  queueDispatch: Schema.optional(FollowUpQueueDispatch),
  computerUse: Schema.optionalKey(ComputerTurnIntent),
  // Reject retired recall requests instead of silently stripping their context.
  projectMemory: Schema.optional(Schema.Never),
  type: Schema.Literal("thread.turn.start"),
  delegationReturnGuard: Schema.optional(DelegationReturnGuard),
  usageLimitResumeGuard: Schema.optional(UsageLimitResumeGuard),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: ChatAttachments,
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  goal: Schema.optional(ThreadGoalUpdate),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  sourceControlContexts: Schema.optional(Schema.Array(ComposerSourceControlContext)),
  threadReferences: Schema.optional(ThreadReferences),
  optionalAnswer: Schema.optional(OptionalQuestionTurnAnswer),
  keepBackgroundWork: KeepBackgroundWork,
  stopBackgroundWork: StopBackgroundWork,
  origin: Schema.optional(TurnOrigin),
  /**
   * Server-only: the thread on a linked node that starts this one (`linkedAgentThreadId` on the
   * client command), recorded with the thread the bootstrap creates.
   */
  startedBy: Schema.optional(WorkGroupStartedBy),
  createdAt: IsoDateTime,
});
/** A turn start as dispatched: its attachments are already stored. */
export type ThreadTurnStartCommand = typeof ThreadTurnStartCommand.Type;

export const ClientThreadTurnStartCommand = Schema.Struct({
  /** Only a node link can name the chat on that link whose agent starts the thread. */
  linkedAgentThreadId: Schema.optional(ThreadId),
  claudeResumeGuard: Schema.optional(ClaudeResumeGuard),
  computerUse: Schema.optionalKey(ComputerTurnIntent),
  // Reject retired recall requests instead of silently stripping their context.
  projectMemory: Schema.optional(Schema.Never),
  type: Schema.Literal("thread.turn.start"),
  delegationReturnGuard: Schema.optional(DelegationReturnGuard),
  usageLimitResumeGuard: Schema.optional(UsageLimitResumeGuard),
  commandId: CommandId,
  threadId: ThreadId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: UploadChatAttachments,
  }),
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  goal: Schema.optional(ThreadGoalUpdate),
  bootstrap: Schema.optional(ThreadTurnStartBootstrap),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  sourceControlContexts: Schema.optional(Schema.Array(ComposerSourceControlContext)),
  threadReferences: Schema.optional(ThreadReferences),
  optionalAnswer: Schema.optional(OptionalQuestionTurnAnswer),
  keepBackgroundWork: KeepBackgroundWork,
  stopBackgroundWork: StopBackgroundWork,
  createdAt: IsoDateTime,
});

export const ThreadTurnSteerCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.steer"),
  commandId: CommandId,
  threadId: ThreadId,
  expectedTurnId: TurnId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: ChatAttachments,
  }),
  threadReferences: Schema.optional(ThreadReferences),
  origin: Schema.optional(TurnOrigin),
  createdAt: IsoDateTime,
  requestedAt: IsoDateTime,
});
export type ThreadTurnSteerCommand = typeof ThreadTurnSteerCommand.Type;

const ClientThreadTurnSteerCommand = Schema.Struct({
  /** Only a node link can attribute its agent's message to a chat on that link. */
  linkedAgentThreadId: Schema.optional(ThreadId),
  type: Schema.Literal("thread.turn.steer"),
  commandId: CommandId,
  threadId: ThreadId,
  expectedTurnId: TurnId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: UploadChatAttachments,
  }),
  threadReferences: Schema.optional(ThreadReferences),
  createdAt: IsoDateTime,
  requestedAt: IsoDateTime,
});

const ThreadTurnInterruptCommand = Schema.Struct({
  type: Schema.Literal("thread.turn.interrupt"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  /**
   * A person's Stop: it also holds the thread's follow-up queue (`interrupted`), in the same
   * event batch, so nothing queued starts after it. Agent Control interrupts leave it out.
   */
  holdQueue: Schema.optional(Schema.Literal(true)),
  createdAt: IsoDateTime,
});

/** The fields a client sends to queue a follow-up; attachments differ by direction. */
const FollowUpQueueEntryInputFields = {
  messageId: MessageId,
  ...FollowUpQueueEntryContentFields,
  /** Queues it as failed (a device queue's entry whose delivery is unknown): never sent by itself. */
  failure: Schema.optional(FollowUpQueueEntryFailure),
};
const FollowUpQueueAddFields = {
  type: Schema.Literal("thread.queue.add"),
  commandId: CommandId,
  threadId: ThreadId,
  /** Tail by default. */
  position: Schema.optional(Schema.Literals(["tail", "head"])),
  /** Also holds the queue (a device queue's own hold when it moves to the node). */
  hold: Schema.optional(FollowUpQueueHoldInput),
  createdAt: IsoDateTime,
};
/**
 * Queues a follow-up of the thread. Idempotent on `entry.messageId`: an id already queued,
 * already a message of the thread, or already steered succeeds without a change.
 */
export const ThreadQueueAddCommand = Schema.Struct({
  ...FollowUpQueueAddFields,
  entry: Schema.Struct({ ...FollowUpQueueEntryInputFields, attachments: ChatAttachments }),
  /** Server-only: who queued it (a client always queues as the user). */
  author: Schema.optional(FollowUpQueueEntryAuthor),
  /** Server-only: the chat whose agent queued it (`QueuedFollowUp.queuedBy`). */
  queuedBy: Schema.optional(ThreadId),
  /** When set, queuedBy names a chat on this authenticated inbound link. */
  queuedByLinkId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  /** Server-only: the integration that queued it (`QueuedFollowUp.queuedByIntegration`). */
  queuedByIntegration: Schema.optional(QueuingIntegrationId),
  /** Server-only: normalization found `entry.messageId` already a message of the thread. */
  alreadySent: Schema.optional(Schema.Literal(true)),
  /**
   * Server-only: also holds the queue as a Stop of this turn does (`interrupt:<turnId>`) when it
   * is the thread's latest turn and ended interrupted. Decided with the add, so a Stop that lands
   * after the caller's own read of the thread is never lost (a Stop holds only a non-empty queue).
   */
  holdIfTurnInterrupted: Schema.optional(TurnId),
  /** Server-only: the connection edge's origin (`stampTurnOrigin`), kept on the entry. */
  origin: Schema.optional(TurnOrigin),
});
export type ThreadQueueAddCommand = typeof ThreadQueueAddCommand.Type;
const ClientThreadQueueAddCommand = Schema.Struct({
  /** Only a node link can attribute its agent's follow-up to a chat on that link. */
  linkedAgentThreadId: Schema.optional(ThreadId),
  ...FollowUpQueueAddFields,
  entry: Schema.Struct({ ...FollowUpQueueEntryInputFields, attachments: UploadChatAttachments }),
});

const FollowUpQueueEditFields = {
  type: Schema.Literal("thread.queue.edit"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  /** The entry's revision the edit was made on; a newer one refuses it. */
  expectedRevision: PositiveInt,
  ...FollowUpQueueEntryContentFields,
  /**
   * The entry's stored attachments that stay, by id (absent: none); `attachments` adds new ones
   * after them.
   */
  keptAttachmentIds: Schema.optional(
    Schema.Array(ChatAttachmentId).check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS)),
  ),
  createdAt: IsoDateTime,
};
/** Replaces what one queued entry sends; its place, status and author stay. */
export const ThreadQueueEditCommand = Schema.Struct({
  ...FollowUpQueueEditFields,
  attachments: ChatAttachments,
  /**
   * Server-only: an agent's edit (Agent Control), refused unless the entry is still the one that
   * chat's agent queued. An edit without it is a person's, and the entry stops being the agent's.
   */
  queuedBy: Schema.optional(ThreadId),
  /** When set, queuedBy names a chat on this authenticated inbound link. */
  queuedByLinkId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
});
export type ThreadQueueEditCommand = typeof ThreadQueueEditCommand.Type;
const ClientThreadQueueEditCommand = Schema.Struct({
  ...FollowUpQueueEditFields,
  attachments: UploadChatAttachments,
});

/** Moves an entry before another one (null: to the end). */
const ThreadQueueMoveCommand = Schema.Struct({
  type: Schema.Literal("thread.queue.move"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  beforeMessageId: Schema.NullOr(MessageId),
  createdAt: IsoDateTime,
});

const FollowUpQueueRemoveFields = {
  type: Schema.Literal("thread.queue.remove"),
  commandId: CommandId,
  threadId: ThreadId,
  messageIds: Schema.Array(MessageId).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(MAX_FOLLOW_UP_QUEUE_ENTRIES),
  ),
  createdAt: IsoDateTime,
};
/** Removes entries; ids no longer queued are skipped. */
export const ThreadQueueRemoveCommand = Schema.Struct({
  ...FollowUpQueueRemoveFields,
  /**
   * Server-only: an agent's removal (Agent Control): all of that chat's agent's own entries,
   * still queued and not being steered, or nothing.
   */
  queuedBy: Schema.optional(ThreadId),
  /** When set, queuedBy names a chat on this authenticated inbound link. */
  queuedByLinkId: Schema.optional(Schema.String.check(Schema.isMaxLength(64))),
  /** Server-only: the same for what this integration queued. */
  queuedByIntegration: Schema.optional(QueuingIntegrationId),
  /**
   * Server-only: whoever queued them, all of them while still queued and not being steered, or
   * nothing. The caller then knows exactly what it removed.
   */
  unsentOnly: Schema.optional(Schema.Literal(true)),
});
export type ThreadQueueRemoveCommand = typeof ThreadQueueRemoveCommand.Type;
const ClientThreadQueueRemoveCommand = Schema.Struct(FollowUpQueueRemoveFields);

/** A distinct RPC prevents older peers from silently dropping the ownership precondition. */
export const LinkedQueueMutation = Schema.Struct({
  callerThreadId: ThreadId,
  command: Schema.Union([ClientThreadQueueEditCommand, ClientThreadQueueRemoveCommand]),
});

/**
 * Sends a queued entry into the running turn `expectedTurnId` as a steer. When that turn is no
 * longer running the entry stays queued and goes as the next turn.
 */
const ThreadQueueSteerCommand = Schema.Struct({
  type: Schema.Literal("thread.queue.steer"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  expectedTurnId: TurnId,
  createdAt: IsoDateTime,
});

/** The Pause button: holds the queue (`paused`) until Resume. */
const ThreadQueueHoldCommand = Schema.Struct({
  type: Schema.Literal("thread.queue.hold"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

/**
 * Resume: releases the hold's causes the client showed. A cause recorded since stays held, so
 * the user always sees why the queue waits before it sends.
 */
const ThreadQueueResumeCommand = Schema.Struct({
  type: Schema.Literal("thread.queue.resume"),
  commandId: CommandId,
  threadId: ThreadId,
  acknowledgeCauseKeys: Schema.Array(Schema.String).check(Schema.isMaxLength(64)),
  createdAt: IsoDateTime,
});

/** A failed entry is queued again. */
const ThreadQueueRetryCommand = Schema.Struct({
  type: Schema.Literal("thread.queue.retry"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  createdAt: IsoDateTime,
});

const ThreadApprovalRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.approval.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  approvalIdentity: Schema.optional(ApprovalResponseIdentity),
  createdAt: IsoDateTime,
});

const ThreadUserInputRespondCommand = Schema.Struct({
  type: Schema.Literal("thread.user-input.respond"),
  commandId: CommandId,
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
  userInputIdentity: Schema.optional(ApprovalResponseIdentity),
});

const ThreadCheckpointRevertCommand = Schema.Struct({
  type: Schema.Literal("thread.checkpoint.revert"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

/**
 * Rewinds the conversation to checkpoint `turnCount` and leaves the files as they are.
 * A command of its own, not an option of `thread.checkpoint.revert`: an older server
 * rejects it instead of ignoring the option and restoring files.
 */
const ThreadConversationRevertCommand = Schema.Struct({
  ...ThreadCheckpointRevertCommand.fields,
  type: Schema.Literal("thread.conversation.revert"),
});

/**
 * Restores the files of checkpoint `turnCount` and keeps every message and turn, so it
 * needs no provider rollback. A command of its own for the same reason as
 * `thread.conversation.revert`: an older server rejects it instead of rewinding the chat.
 */
const ThreadFilesRevertCommand = Schema.Struct({
  ...ThreadCheckpointRevertCommand.fields,
  type: Schema.Literal("thread.files.revert"),
});

const ThreadSessionStopCommand = Schema.Struct({
  type: Schema.Literal("thread.session.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  /**
   * Set by the user's explicit "Stop session" action only: that stop also ends the thread's
   * pull request watches. A workspace switch and the server's own stops leave it out.
   */
  userStop: Schema.optional(Schema.Literal(true)),
  createdAt: IsoDateTime,
});

const WorktreeCreateCommand = Schema.Struct({
  type: Schema.Literal("worktree.create"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  projectId: ProjectId,
  branch: TrimmedNonEmptyString,
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  origin: WorktreeOrigin,
  prNumber: Schema.NullOr(Schema.Number),
  issueNumber: Schema.NullOr(Schema.Number),
  prTitle: Schema.NullOr(TrimmedNonEmptyString),
  issueTitle: Schema.NullOr(TrimmedNonEmptyString),
  workItemProvider: Schema.optional(Schema.NullOr(WorkItemProviderKind)),
  workItemKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workItemTitle: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workItemState: Schema.optional(Schema.NullOr(WorkItemState)),
  workItemStateName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workItemUrl: Schema.optional(Schema.NullOr(Schema.String)),
  createdAt: IsoDateTime,
});

export const WorktreeLifecycleGuard = Schema.Struct({
  mainWorkspaceId: Schema.NullOr(WorktreeId),
  projectId: ProjectId,
  projectUpdatedAt: IsoDateTime,
  workspaceRoot: TrimmedNonEmptyString,
  updatedAt: IsoDateTime,
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  branch: TrimmedNonEmptyString,
  sessions: Schema.Array(Schema.Struct({ threadId: ThreadId, updatedAt: IsoDateTime })),
});

const WorktreeArchiveCommand = Schema.Struct({
  type: Schema.Literal("worktree.archive"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  lifecycleGuard: Schema.optional(WorktreeLifecycleGuard),
  archivedAt: IsoDateTime,
  deletedBranch: Schema.Boolean,
});

const WorktreeMetaUpdateCommand = Schema.Struct({
  type: Schema.Literal("worktree.meta.update"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  title: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  branch: Schema.optional(TrimmedNonEmptyString),
  /** Applies the update only while the workspace records this branch, or already records `branch`. */
  expectedBranch: Schema.optional(TrimmedNonEmptyString),
  changedAt: IsoDateTime,
});

/** Link (or refresh) and dismiss pull requests on a workspace; server-issued only. */
const WorktreePullRequestLinkUpsert = Schema.Struct({
  number: Schema.Number,
  title: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  url: Schema.optional(Schema.NullOr(Schema.String)),
  state: Schema.NullOr(PullRequestState),
  isDraft: Schema.NullOr(Schema.Boolean),
  /** Omitted: derived (kept while the state holds, else the event time). */
  terminalAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  headRefName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  baseRefName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  source: WorktreePullRequestLinkSource,
  /** Linked by hand: brings a dismissed link back (nothing else does). */
  restore: Schema.optional(Schema.Boolean),
});
export type WorktreePullRequestLinkUpsert = typeof WorktreePullRequestLinkUpsert.Type;

const WorktreePullRequestsUpdateCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("worktree.pull-requests.update"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  upserts: Schema.optional(Schema.Array(WorktreePullRequestLinkUpsert)),
  dismissals: Schema.optional(Schema.Array(Schema.Number)),
  /** The linked issue's refreshed state; omitted keeps the stored one. */
  issueState: Schema.optional(Schema.NullOr(IssueState)),
  updatedAt: IsoDateTime,
});

const WorktreeSourceControlStateUpdateCommand = Schema.Struct({
  type: Schema.Literal("worktree.source-control-state.update"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  prNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  prTitle: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  prState: Schema.NullOr(PullRequestState),
  prIsDraft: Schema.NullOr(Schema.Boolean),
  /** When the PR reached its current merged/closed state; see `Worktree.prTerminalAt`. */
  prTerminalAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  issueState: Schema.NullOr(IssueState),
  updatedAt: IsoDateTime,
});

const WorktreeRestoreCommand = Schema.Struct({
  type: Schema.Literal("worktree.restore"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  lifecycleGuard: Schema.optional(WorktreeLifecycleGuard),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  restoredAt: IsoDateTime,
});

/**
 * Drops a workspace record. Never touches conversations: the decider refuses while
 * any conversation (active, archived or trashed) still references the record.
 * `sessions` is decoded for stored commands only; "delete" is always refused.
 */
const WorktreeDeleteCommand = Schema.Struct({
  sessions: Schema.optional(Schema.Literals(["preserve", "delete"])),
  type: Schema.Literal("worktree.delete"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  lifecycleGuard: Schema.optional(WorktreeLifecycleGuard),
  deletedAt: IsoDateTime,
  deletedBranch: Schema.Boolean,
});

/**
 * Server-only (workspace lifecycle service): records that the physical checkout is
 * gone. Archives the record when it is still active; the path and branch stay.
 */
const WorktreeCheckoutRemoveCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("worktree.checkout.remove"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  reason: WorktreeCheckoutRemovalReason,
  lifecycleGuard: Schema.optional(WorktreeLifecycleGuard),
  removedAt: IsoDateTime,
});

/** Server-only: the checkout was recreated at its recorded path. */
const WorktreeCheckoutRestoreCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("worktree.checkout.restore"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  worktreePath: TrimmedNonEmptyString,
  restoredAt: IsoDateTime,
});

/** Server-only: a verified managed checkout moved under workspace lifecycle admission. */
const WorktreeRelocateCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("worktree.relocate"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  projectId: ProjectId,
  sourcePath: TrimmedNonEmptyString,
  destinationPath: TrimmedNonEmptyString,
  expectedUpdatedAt: IsoDateTime,
  relocatedAt: IsoDateTime,
});

const ThreadAttachToWorktreeCommand = Schema.Struct({
  type: Schema.Literal("thread.attach-to-worktree"),
  commandId: CommandId,
  threadId: ThreadId,
  worktreeId: WorktreeId,
  attachedAt: IsoDateTime,
});

const ThreadStatusBucketOverrideCommand = Schema.Struct({
  type: Schema.Literal("thread.status-bucket.override"),
  commandId: CommandId,
  threadId: ThreadId,
  bucket: Schema.NullOr(StatusBucket),
  changedAt: IsoDateTime,
});

/**
 * The user's stop of a command watch (`watchId`), or of every command watch of the thread. A
 * client may only stop watches: agents start them through Agent Control. Stopping what already
 * ended is an accepted no-op.
 */
const ThreadCommandWatchStopCommand = Schema.Struct({
  type: Schema.Literal("thread.command-watch.stop"),
  commandId: CommandId,
  threadId: ThreadId,
  watchId: Schema.optional(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
});
export type ThreadCommandWatchStopCommand = typeof ThreadCommandWatchStopCommand.Type;

const ThreadManualPositionSetCommand = Schema.Struct({
  type: Schema.Literal("thread.manual-position.set"),
  commandId: CommandId,
  threadId: ThreadId,
  position: Schema.Number,
  changedAt: IsoDateTime,
});

const WorktreeManualPositionSetCommand = Schema.Struct({
  type: Schema.Literal("worktree.manual-position.set"),
  commandId: CommandId,
  worktreeId: WorktreeId,
  position: Schema.Number,
  changedAt: IsoDateTime,
});

const DispatchableClientOrchestrationCommand = /* @__PURE__ */ Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectAvatarSetCommand,
  ProjectBotSetCommand,
  ProjectBotRemoveCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadDeleteCommand,
  ThreadTrashCommand,
  ThreadUntrashCommand,
  ThreadArchiveCommand,
  ThreadSidebarUndoCommand,
  ThreadUnarchiveCommand,
  ThreadSnoozeCommand,
  ThreadUnsnoozeCommand,
  ThreadHideCommand,
  ThreadUnhideCommand,
  ThreadTagSetCommand,
  ThreadWorkGroupRenameCommand,
  ThreadTemporarySetCommand,
  ThreadBotMembershipSetCommand,
  ThreadUsageLimitConfigureCommand,
  ThreadSettleCommand,
  ThreadUnsettleCommand,
  ThreadMetaUpdateCommand,
  ThreadProjectMoveCommand,
  ThreadContinuationRecordCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ThreadTokenModeSetCommand,
  ThreadToolOverridesSetCommand,
  ThreadGoalSetCommand,
  ThreadGoalClearCommand,
  ThreadTurnStartCommand,
  ThreadTurnSteerCommand,
  ThreadTurnInterruptCommand,
  ThreadQueueAddCommand,
  ThreadQueueEditCommand,
  ThreadQueueMoveCommand,
  ThreadQueueRemoveCommand,
  ThreadQueueSteerCommand,
  ThreadQueueHoldCommand,
  ThreadQueueResumeCommand,
  ThreadQueueRetryCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadConversationRevertCommand,
  ThreadFilesRevertCommand,
  ThreadSessionStopCommand,
  WorktreeCreateCommand,
  WorktreeArchiveCommand,
  WorktreeMetaUpdateCommand,
  WorktreeSourceControlStateUpdateCommand,
  WorktreeRestoreCommand,
  WorktreeDeleteCommand,
  ThreadAttachToWorktreeCommand,
  ThreadStatusBucketOverrideCommand,
  ThreadManualPositionSetCommand,
  WorktreeManualPositionSetCommand,
  ThreadCommandWatchStopCommand,
]);
export type DispatchableClientOrchestrationCommand =
  typeof DispatchableClientOrchestrationCommand.Type;

export const ClientOrchestrationCommand = Schema.Union([
  ProjectCreateCommand,
  ProjectMetaUpdateCommand,
  ProjectAvatarSetCommand,
  ProjectBotSetCommand,
  ProjectBotRemoveCommand,
  ProjectDeleteCommand,
  ThreadCreateCommand,
  ThreadDeleteCommand,
  ThreadTrashCommand,
  ThreadUntrashCommand,
  ThreadArchiveCommand,
  ThreadSidebarUndoCommand,
  ThreadUnarchiveCommand,
  ThreadSnoozeCommand,
  ThreadUnsnoozeCommand,
  ThreadHideCommand,
  ThreadUnhideCommand,
  ThreadTagSetCommand,
  ThreadWorkGroupRenameCommand,
  ThreadTemporarySetCommand,
  ThreadBotMembershipSetCommand,
  ThreadUsageLimitConfigureCommand,
  ThreadSettleCommand,
  ThreadUnsettleCommand,
  ThreadMetaUpdateCommand,
  ThreadProjectMoveCommand,
  ThreadContinuationRecordCommand,
  ThreadRuntimeModeSetCommand,
  ThreadInteractionModeSetCommand,
  ThreadTokenModeSetCommand,
  ThreadToolOverridesSetCommand,
  ThreadGoalSetCommand,
  ThreadGoalClearCommand,
  ClientThreadTurnStartCommand,
  ClientThreadTurnSteerCommand,
  ThreadTurnInterruptCommand,
  ClientThreadQueueAddCommand,
  ClientThreadQueueEditCommand,
  ThreadQueueMoveCommand,
  ClientThreadQueueRemoveCommand,
  ThreadQueueSteerCommand,
  ThreadQueueHoldCommand,
  ThreadQueueResumeCommand,
  ThreadQueueRetryCommand,
  ThreadApprovalRespondCommand,
  ThreadUserInputRespondCommand,
  ThreadCheckpointRevertCommand,
  ThreadConversationRevertCommand,
  ThreadFilesRevertCommand,
  ThreadSessionStopCommand,
  WorktreeCreateCommand,
  WorktreeArchiveCommand,
  WorktreeMetaUpdateCommand,
  WorktreeSourceControlStateUpdateCommand,
  WorktreeRestoreCommand,
  WorktreeDeleteCommand,
  ThreadAttachToWorktreeCommand,
  ThreadStatusBucketOverrideCommand,
  ThreadManualPositionSetCommand,
  WorktreeManualPositionSetCommand,
  ThreadCommandWatchStopCommand,
]);
export type ClientOrchestrationCommand = typeof ClientOrchestrationCommand.Type;

/**
 * The runtime a provider-originated session update comes from. The update applies only while
 * the thread's session is still bound to exactly this provider instance and runtime (null: none),
 * so a late lifecycle event of a replaced runtime can never overwrite its successor, whatever
 * order the two writes reach the engine in.
 */
export const ThreadSessionSetExpectedRuntime = Schema.Struct({
  providerInstanceId: Schema.NullOr(ProviderInstanceId),
  runtimeSessionId: Schema.NullOr(RuntimeSessionId),
});
export type ThreadSessionSetExpectedRuntime = typeof ThreadSessionSetExpectedRuntime.Type;

const ThreadSessionSetCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.session.set"),
  commandId: CommandId,
  threadId: ThreadId,
  session: OrchestrationSession,
  /** Server-internal precondition; absent for server-decided transitions (bind, stop, restart). */
  expectedRuntime: Schema.optional(ThreadSessionSetExpectedRuntime),
  /** Internal hint: how the turn this session-set releases ended, when the caller knows. */
  turnOutcome: Schema.optional(OrchestrationTurnOutcome),
  /**
   * Internal: whether an `error` session wakes a snoozed thread (absent: it does). False for
   * a release the server decides on its own (startup reconciliation, a context handoff
   * rollback), which is not new thread activity.
   */
  wakesSnoozed: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantDeltaCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.message.assistant.delta"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  delta: Schema.String,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadMessageAssistantCompleteCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.message.assistant.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  messageId: MessageId,
  text: Schema.optional(Schema.String),
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

const ThreadProposedPlanUpsertCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.proposed-plan.upsert"),
  commandId: CommandId,
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
  createdAt: IsoDateTime,
});

const ThreadTurnDiffCompleteCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.turn.diff.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnId: TurnId,
  completedAt: IsoDateTime,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.optional(MessageId),
  checkpointTurnCount: NonNegativeInt,
  createdAt: IsoDateTime,
});

const ThreadActivityAppendCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.activity.append"),
  commandId: CommandId,
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
  createdAt: IsoDateTime,
});

const ThreadTurnSteerResolveCommand = /* @__PURE__ */ Schema.Union([
  Schema.Struct({
    type: Schema.Literal("thread.turn.steer.resolve"),
    commandId: CommandId,
    requestCommandId: CommandId,
    threadId: ThreadId,
    expectedTurnId: TurnId,
    message: Schema.Struct({
      messageId: MessageId,
      role: Schema.Literal("user"),
      text: Schema.String,
      attachments: Schema.Array(ChatAttachment),
    }),
    createdAt: IsoDateTime,
    requestedAt: IsoDateTime,
    resolution: Schema.Struct({
      status: Schema.Literal("accepted"),
      turnId: TurnId,
      resolvedAt: IsoDateTime,
    }),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.turn.steer.resolve"),
    commandId: CommandId,
    requestCommandId: CommandId,
    threadId: ThreadId,
    expectedTurnId: TurnId,
    message: Schema.Struct({
      messageId: MessageId,
      role: Schema.Literal("user"),
      text: Schema.String,
      attachments: Schema.Array(ChatAttachment),
    }),
    createdAt: IsoDateTime,
    requestedAt: IsoDateTime,
    resolution: Schema.Struct({
      status: Schema.Literal("rejected"),
      error: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
      reason: Schema.optionalKey(TurnSteerRejectionReason),
      restartedTurn: TurnSteerRestartedTurn,
      deliveryUncertain: TurnSteerDeliveryUncertain,
      resolvedAt: IsoDateTime,
    }),
  }),
]);

const ThreadRevertCompleteCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.revert.complete"),
  commandId: CommandId,
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  droppedTurnIds: Schema.optional(Schema.Array(TurnId)),
  latestTurn: Schema.optional(Schema.NullOr(OrchestrationLatestTurn)),
  createdAt: IsoDateTime,
});

const ThreadGoalSyncCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.goal.sync"),
  commandId: CommandId,
  threadId: ThreadId,
  goal: ThreadGoal,
  expectedRequestId: Schema.optional(Schema.String),
  createdAt: IsoDateTime,
});

/** Internal only: clients must never be able to forge a usage limit. */
const ThreadUsageLimitRecordCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.usage-limit.record"),
  commandId: CommandId,
  threadId: ThreadId,
  limitId: ThreadUsageLimitId,
  provider: ProviderDriverKind,
  providerInstanceId: ProviderInstanceId,
  turnId: TurnId,
  message: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  resetAt: Schema.NullOr(IsoDateTime),
  createdAt: IsoDateTime,
});

const ThreadGoalProviderClearCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.goal.provider-clear"),
  commandId: CommandId,
  threadId: ThreadId,
  expectedRequestId: Schema.optional(Schema.String),
  createdAt: IsoDateTime,
});

/**
 * What every revision-fenced watch update carries (pull request and command watches), besides
 * the watch after the change (`next`) and an end's reason.
 */
const WatchUpdateFields = {
  commandId: CommandId,
  threadId: ThreadId,
  watchId: TrimmedNonEmptyString,
  /** The revision the change was derived from; null creates the watch (none may be active). */
  expectedRevision: Schema.NullOr(PositiveInt),
  /**
   * The generation (`startedAt`) the change was derived from, null with a null revision. A
   * watch stopped and started again restarts its revisions, so the revision alone cannot tell
   * a stale pass from a current one.
   */
  expectedStartedAt: Schema.NullOr(IsoDateTime),
  /** The queued turn this change sends to the thread's agent. */
  wake: Schema.optional(
    Schema.Struct({
      messageId: MessageId,
      text: Schema.String,
      guard: DelegationReturnGuard,
    }),
  ),
  createdAt: IsoDateTime,
};

/**
 * Server-only (the pull request watch service). One revision-fenced change of one watch and,
 * optionally, the wake it sends, decided and committed together: the watch event first, then
 * the wake's own turn start, which passes the same decision as any `thread.turn.start`. A
 * refusal rejects both, so progress is never recorded without its wake or the reverse.
 */
const ThreadPullRequestWatchUpdateCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.pull-request-watch.update"),
  ...WatchUpdateFields,
  /** The watch after the change; null ends it with `endReason`. */
  next: Schema.NullOr(ThreadPullRequestWatch),
  endReason: Schema.optional(PullRequestWatchEndReason),
});
export type ThreadPullRequestWatchUpdateCommand = typeof ThreadPullRequestWatchUpdateCommand.Type;

/**
 * Server-only (the command watch service): start, record, wake or end one command watch, fenced
 * like the pull request watch's update. Clients never send it: the agent starts a watch through
 * Agent Control, and the user's stop is the client command `thread.command-watch.stop`.
 */
const ThreadCommandWatchUpdateCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.command-watch.update"),
  ...WatchUpdateFields,
  next: Schema.NullOr(ThreadCommandWatch),
  endReason: Schema.optional(CommandWatchEndReason),
});
export type ThreadCommandWatchUpdateCommand = typeof ThreadCommandWatchUpdateCommand.Type;

/**
 * Server-only (the follow-up queue drain): records a hold the node itself causes (a restart, a
 * failed start of a sent entry, a Claude resume review). Merged into the current hold; a no-op
 * while the queue is empty or the hold already covers its causes.
 */
const ThreadQueueHoldRecordCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.queue.hold.record"),
  commandId: CommandId,
  threadId: ThreadId,
  hold: FollowUpQueueHoldInput,
  /**
   * Causes the hold takes the place of, released in the same event (the queue never runs in
   * between); on an equal rank its own reason and detail show.
   */
  replacesCauseKeys: Schema.optional(
    Schema.Array(Schema.String).check(Schema.isMaxLength(FOLLOW_UP_QUEUE_MAX_CAUSE_KEYS)),
  ),
  createdAt: IsoDateTime,
});

/**
 * What a moved thread carries besides its history ("Continue on another computer"), published
 * with it: the goal with what it used so far, its tags, the snooze, the user's settle or
 * auto-settle opt-out, the Hidden shelf, the sidebar position and status override, and the
 * follow-up queue (always held). Its times are the source's, clamped to this node's clock.
 */
export const ThreadForkCarriedPublicationState = Schema.Struct({
  goal: Schema.optional(ThreadGoal),
  tags: Schema.optional(
    Schema.Array(ThreadTag).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(THREAD_TAGS_MAX_PER_THREAD),
    ),
  ),
  snooze: Schema.optional(Schema.Struct({ snoozedUntil: IsoDateTime, snoozedAt: IsoDateTime })),
  settlement: Schema.optional(
    Schema.Struct({ override: ThreadSettlementOverride, settledAt: Schema.NullOr(IsoDateTime) }),
  ),
  hiddenAt: Schema.optional(IsoDateTime),
  manualPosition: Schema.optional(Schema.Finite),
  manualStatusBucket: Schema.optional(StatusBucket),
  followUpQueue: Schema.optional(ThreadFollowUpQueue),
  /**
   * Published before its files are here (an `arriving` move): the thread records
   * `thread.files-arriving` and runs no turn until `thread.carried-files.arrive` moves it into its
   * worktree. Such a thread works in no checkout meanwhile (no `worktreeId`, no path).
   */
  filesArriving: Schema.optional(Schema.Struct({ machineLabel: TrimmedNonEmptyString })),
});
export type ThreadForkCarriedPublicationState = typeof ThreadForkCarriedPublicationState.Type;

/**
 * Server-originated only (`threads.fork`). Publishes a fork atomically: optional new worktree
 * record, the thread with "forked" lineage, its inherited history (fresh ids, original order and
 * timestamps), the `thread.forked` provenance activity, and the worktree attachment.
 */
const ThreadForkCreateCommand = /* @__PURE__ */ Schema.Struct({
  ...ThreadCreateCommand.fields,
  type: Schema.Literal("thread.fork.create"),
  sourceThreadId: ThreadId,
  sourceMessageId: MessageId,
  sourceTurnId: TurnId,
  /** Worktree the fork attaches to (the source's, or `newWorktree`); null for none. */
  worktreeId: Schema.NullOr(WorktreeId),
  /** Recorded in the same commit when the fork created this checkout. */
  newWorktree: Schema.NullOr(
    Schema.Struct({
      worktreeId: WorktreeId,
      branch: TrimmedNonEmptyString,
      worktreePath: TrimmedNonEmptyString,
    }),
  ),
  messages: Schema.Array(OrchestrationMessage).check(Schema.isMaxLength(2000)),
  proposedPlans: Schema.Array(OrchestrationProposedPlan).check(Schema.isMaxLength(200)),
  activities: Schema.Array(OrchestrationThreadActivity).check(Schema.isMaxLength(2000)),
  forked: ThreadForkedActivityPayload,
  /** A moved thread's carried state (`forked.origin` set); absent for every other fork. */
  carried: Schema.optional(ThreadForkCarriedPublicationState),
});
export type ThreadForkCreateCommand = typeof ThreadForkCreateCommand.Type;

/**
 * Server-only (`threads.forkCarriedArrive`): a moved thread's files are here. Records the new
 * worktree, moves the thread into it and records `thread.files-arrived`, in one commit, so the
 * thread never runs a turn anywhere else. Only a thread whose files are still arriving takes it.
 */
const ThreadCarriedFilesArriveCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.carried-files.arrive"),
  commandId: CommandId,
  threadId: ThreadId,
  worktreeId: WorktreeId,
  branch: TrimmedNonEmptyString,
  worktreePath: TrimmedNonEmptyString,
  createdAt: IsoDateTime,
});

/**
 * Server-only (the settle-when-idle runtime): settles a thread the user settled while it was
 * working, once its work ended. The decider checks the thread again: a failed or stopped turn
 * clears the intent instead, and a thread that is busy again waits.
 */
const ThreadSettleWhenIdleCommand = /* @__PURE__ */ Schema.Struct({
  type: Schema.Literal("thread.settle-when-idle"),
  commandId: CommandId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

const InternalOrchestrationCommand = /* @__PURE__ */ Schema.Union([
  ThreadSettleWhenIdleCommand,
  ThreadDelegatedCreateCommand,
  ThreadForkCreateCommand,
  ThreadCarriedFilesArriveCommand,
  Schema.Struct({
    ...ThreadCreateCommand.fields,
    type: Schema.Literal("thread.history.import"),
    source: Schema.Literals(["codex", "claudeAgent", "pi"]),
    archived: Schema.Boolean,
    messages: Schema.Array(OrchestrationMessage).check(Schema.isMaxLength(2000)),
  }),
  Schema.Struct({
    type: Schema.Literal("thread.history.restore"),
    commandId: CommandId,
    threadId: ThreadId,
    providerInstanceId: ProviderInstanceId,
    runtimeSessionId: RuntimeSessionId,
    expectedUpdatedAt: IsoDateTime,
    messages: Schema.Array(OrchestrationMessage),
    activities: Schema.Array(OrchestrationThreadActivity),
    completedTurnIds: Schema.Array(TurnId),
    failedTurnIds: Schema.Array(TurnId),
    createdAt: IsoDateTime,
  }),
  ThreadSessionSetCommand,
  ThreadMessageAssistantDeltaCommand,
  ThreadMessageAssistantCompleteCommand,
  ThreadProposedPlanUpsertCommand,
  ThreadTurnDiffCompleteCommand,
  ThreadActivityAppendCommand,
  ThreadTurnSteerResolveCommand,
  ThreadRevertCompleteCommand,
  ThreadGoalSyncCommand,
  ThreadGoalProviderClearCommand,
  ThreadUsageLimitRecordCommand,
  WorktreeCheckoutRemoveCommand,
  WorktreeCheckoutRestoreCommand,
  WorktreePullRequestsUpdateCommand,
  WorktreeRelocateCommand,
  ThreadPullRequestWatchUpdateCommand,
  ThreadCommandWatchUpdateCommand,
  ThreadQueueHoldRecordCommand,
  ThreadWorkGroupRecordCommand,
  ThreadTemporaryCloseCommand,
  ThreadTemporaryDeleteCommand,
]);
export type InternalOrchestrationCommand = typeof InternalOrchestrationCommand.Type;

export const OrchestrationCommand = /* @__PURE__ */ Schema.Union([
  DispatchableClientOrchestrationCommand,
  InternalOrchestrationCommand,
]);
export type OrchestrationCommand = typeof OrchestrationCommand.Type;

export const OrchestrationEventType = /* @__PURE__ */ Schema.Literals([
  "project.created",
  "project.meta-updated",
  "project.avatar-set",
  "project.deleted",
  "thread.created",
  "thread.deleted",
  "thread.trashed",
  "thread.untrashed",
  "thread.archived",
  "thread.unarchived",
  "thread.snoozed",
  "thread.unsnoozed",
  "thread.settled",
  "thread.unsettled",
  "thread.settle-deferred",
  "thread.hidden",
  "thread.unhidden",
  "thread.tags-updated",
  "thread.work-group-updated",
  "thread.temporary-updated",
  "thread.bot-membership-updated",
  "thread.usage-limit-set",
  "thread.usage-limit-cleared",
  "thread.meta-updated",
  "thread.project-moved",
  "thread.runtime-mode-set",
  "thread.interaction-mode-set",
  "thread.token-mode-set",
  "thread.tool-overrides-set",
  "thread.goal-updated",
  "thread.goal-cleared",
  "thread.pull-request-watch-updated",
  "thread.command-watch-updated",
  "thread.queue-entry-added",
  "thread.queue-entry-edited",
  "thread.queue-reordered",
  "thread.queue-entries-removed",
  "thread.queue-entry-failed",
  "thread.queue-held",
  "thread.queue-released",
  "thread.context-handoff-requested",
  "thread.message-sent",
  "thread.turn-steer-requested",
  "thread.turn-steer-accepted",
  "thread.turn-steer-rejected",
  "thread.turn-start-requested",
  "thread.turn-interrupt-requested",
  "thread.approval-response-requested",
  "thread.user-input-response-requested",
  "thread.checkpoint-revert-requested",
  "thread.reverted",
  "thread.session-stop-requested",
  "thread.session-set",
  "thread.proposed-plan-upserted",
  "thread.turn-diff-completed",
  "thread.activity-appended",
  "worktree.created",
  "worktree.archived",
  "worktree.metaUpdated",
  "worktree.sourceControlStateUpdated",
  "worktree.restored",
  "worktree.deleted",
  "worktree.checkoutRemoved",
  "worktree.checkoutRestored",
  "worktree.relocated",
  "thread.attachedToWorktree",
  "thread.statusBucketOverridden",
  "thread.manualPositionSet",
  "worktree.manualPositionSet",
]);
export type OrchestrationEventType = typeof OrchestrationEventType.Type;

export const OrchestrationAggregateKind = Schema.Literals(["project", "thread", "worktree"]);
export type OrchestrationAggregateKind = typeof OrchestrationAggregateKind.Type;
export const OrchestrationActorKind = /* @__PURE__ */ Schema.Literals([
  "client",
  "server",
  "provider",
]);

export const ProjectCreatedPayload = Schema.Struct({
  projectId: ProjectId,
  kind: OptionalProjectKind,
  title: TrimmedNonEmptyString,
  workspaceRoot: TrimmedNonEmptyString,
  projectMetadataDir: Schema.optional(ProjectMetadataDir).pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROJECT_METADATA_DIR)),
  ),
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.NullOr(ModelSelection),
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  scripts: Schema.Array(ProjectScript),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ProjectMetaUpdatedPayload = Schema.Struct({
  projectId: ProjectId,
  /** Present only when the kind changed, which is always `chat` -> `project`. */
  kind: Schema.optional(ProjectKind),
  title: Schema.optional(TrimmedNonEmptyString),
  workspaceRoot: Schema.optional(TrimmedNonEmptyString),
  projectMetadataDir: Schema.optional(ProjectMetadataDir),
  repositoryIdentity: Schema.optional(Schema.NullOr(RepositoryIdentity)),
  defaultModelSelection: Schema.optional(Schema.NullOr(ModelSelection)),
  customSystemPrompt: Schema.optional(Schema.NullOr(ProjectCustomSystemPrompt)),
  scripts: Schema.optional(Schema.Array(ProjectScript)),
  preferredRemoteName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  /** Present only when the pin changed; null unpins. Older clients strip it. */
  pinnedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** Present only when the archive state changed; null unarchives. Older clients strip it. */
  archivedAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  /** Present only when the bot changed; null removes it. Older clients strip it. */
  bot: Schema.optionalKey(StoredProjectBot),
  updatedAt: IsoDateTime,
});

export const ProjectAvatarSetPayload = Schema.Struct({
  projectId: ProjectId,
  contentHash: Schema.NullOr(TrimmedNonEmptyString),
  updatedAt: IsoDateTime,
});

export const ProjectDeletedPayload = Schema.Struct({
  projectId: ProjectId,
  deletedAt: IsoDateTime,
});

export const ThreadCreatedPayload = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  title: TrimmedNonEmptyString,
  modelSelection: ModelSelection,
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  tokenMode: Schema.optionalKey(AgentTokenMode),
  /** MCP servers and skills this thread switches on or off (`agentTools.ts`). Absent: inherit. */
  toolOverrides: Schema.optionalKey(AgentToolOverrides),
  branch: Schema.NullOr(TrimmedNonEmptyString),
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
  lineage: Schema.optional(ThreadLineage),
});

export const ThreadDeletedPayload = Schema.Struct({
  threadId: ThreadId,
  deletedAt: IsoDateTime,
});

export const ThreadTrashedPayload = Schema.Struct({
  threadId: ThreadId,
  trashedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUntrashedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadArchivedPayload = Schema.Struct({
  threadId: ThreadId,
  archivedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadSidebarRestoreState = Schema.Struct({
  settledOverride: Schema.NullOr(ThreadSettlementOverride),
  settledAt: Schema.NullOr(IsoDateTime),
  snoozedUntil: Schema.NullOr(IsoDateTime),
  snoozedAt: Schema.NullOr(IsoDateTime),
});

export const ThreadUnarchivedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

export const ThreadSnoozedPayload = Schema.Struct({
  threadId: ThreadId,
  snoozedUntil: IsoDateTime,
  snoozedAt: IsoDateTime,
  updatedAt: IsoDateTime,
});
export const ThreadUnsnoozedPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
  restoredSidebarState: Schema.optional(ThreadSidebarRestoreState),
});

export const ThreadSettledPayload = Schema.Struct({
  threadId: ThreadId,
  settledAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnsettledPayload = Schema.Struct({
  threadId: ThreadId,
  reason: Schema.Literals(["user", "activity"]),
  updatedAt: IsoDateTime,
  restoredSidebarState: Schema.optional(ThreadSidebarRestoreState),
});

/** A settle of a working thread: the node settles it when its work ends. */
export const ThreadSettleDeferredPayload = Schema.Struct({
  threadId: ThreadId,
  settleWhenIdleAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadHiddenPayload = Schema.Struct({
  threadId: ThreadId,
  hiddenAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadUnhiddenPayload = Schema.Struct({
  threadId: ThreadId,
  updatedAt: IsoDateTime,
});

/** The thread's tags after a `thread.tag.set`, whole. */
export const ThreadTagsUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  tags: StoredThreadTags,
});

/** What the thread records about its work group, whole. */
export const ThreadWorkGroupUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  workGroup: StoredThreadWorkGroup,
});

/** The thread's temporary state, whole; null once it is kept as an ordinary chat. */
export const ThreadTemporaryUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  temporary: StoredThreadTemporaryChange,
});

/** The thread's place with its project's bot, whole; null once it is the person's own again. */
export const ThreadBotMembershipUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  withBot: StoredThreadBotMembershipChange,
});

export const ThreadUsageLimitSetPayload = Schema.Struct({
  threadId: ThreadId,
  usageLimit: ThreadUsageLimit,
});

export const ThreadUsageLimitClearedPayload = Schema.Struct({
  threadId: ThreadId,
  limitId: ThreadUsageLimitId,
  reason: Schema.Literals(["turn-started", "archived", "reverted"]),
  updatedAt: IsoDateTime,
});

export const ThreadMetaUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  title: Schema.optional(TrimmedNonEmptyString),
  modelSelection: Schema.optional(ModelSelection),
  branch: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  updatedAt: IsoDateTime,
});

export const ThreadRuntimeModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  runtimeMode: RuntimeMode,
  updatedAt: IsoDateTime,
});

export const ThreadInteractionModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  updatedAt: IsoDateTime,
});

export const ThreadTokenModeSetPayload = Schema.Struct({
  threadId: ThreadId,
  tokenMode: Schema.optionalKey(AgentTokenMode),
  updatedAt: IsoDateTime,
});

export const ThreadToolOverridesSetPayload = Schema.Struct({
  threadId: ThreadId,
  toolOverrides: AgentToolOverrides,
  updatedAt: IsoDateTime,
});

export const ThreadGoalUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  goal: ThreadGoal,
  origin: ThreadGoalEventOrigin,
});

export const ThreadGoalClearedPayload = Schema.Struct({
  threadId: ThreadId,
  origin: ThreadGoalEventOrigin,
  updatedAt: IsoDateTime,
});

/**
 * A thread's pull request watches after a change: the full list, so projecting is a plain
 * replace and replaying is idempotent. `changed` names the watches the change touched.
 */
export const ThreadPullRequestWatchUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  watches: ThreadPullRequestWatches,
  changed: Schema.Array(
    Schema.Struct({
      watchId: TrimmedNonEmptyString,
      /** Why it ended; null when it changed and stays active. */
      ended: Schema.NullOr(PullRequestWatchEndReason),
    }),
  ),
  updatedAt: IsoDateTime,
});
export type ThreadPullRequestWatchUpdatedPayload = typeof ThreadPullRequestWatchUpdatedPayload.Type;

/** A thread's command watches after a change, like the pull request watch's payload. */
export const ThreadCommandWatchUpdatedPayload = Schema.Struct({
  threadId: ThreadId,
  watches: ThreadCommandWatches,
  changed: Schema.Array(
    Schema.Struct({ watchId: TrimmedNonEmptyString, ended: Schema.NullOr(CommandWatchEndReason) }),
  ),
  updatedAt: IsoDateTime,
});
export type ThreadCommandWatchUpdatedPayload = typeof ThreadCommandWatchUpdatedPayload.Type;

/**
 * Follow-up queue events. Only `added` and `edited` carry an entry (the full entry, so
 * projecting is a plain replace); order, removal and holds carry ids, so no event carries the
 * whole queue. None of them is thread activity: the thread's `updatedAt` stays.
 */
export const ThreadQueueEntryAddedPayload = Schema.Struct({
  threadId: ThreadId,
  entry: QueuedFollowUp,
  /** The entry it was put before; null: at the end. */
  beforeMessageId: Schema.NullOr(MessageId),
});
export type ThreadQueueEntryAddedPayload = typeof ThreadQueueEntryAddedPayload.Type;
/** The entry after a change of its content or status. */
export const ThreadQueueEntryEditedPayload = Schema.Struct({
  threadId: ThreadId,
  entry: QueuedFollowUp,
});
export type ThreadQueueEntryEditedPayload = typeof ThreadQueueEntryEditedPayload.Type;
export const ThreadQueueReorderedPayload = Schema.Struct({
  threadId: ThreadId,
  /** Every queued entry, head first. */
  order: Schema.Array(MessageId),
  updatedAt: IsoDateTime,
});
export type ThreadQueueReorderedPayload = typeof ThreadQueueReorderedPayload.Type;
export const FollowUpQueueRemovalReason = Schema.Literals([
  "user",
  "dispatched",
  "steered",
  "thread-ended",
]);
export type FollowUpQueueRemovalReason = typeof FollowUpQueueRemovalReason.Type;
export const ThreadQueueEntriesRemovedPayload = Schema.Struct({
  threadId: ThreadId,
  messageIds: Schema.Array(MessageId),
  reason: FollowUpQueueRemovalReason,
  updatedAt: IsoDateTime,
});
export type ThreadQueueEntriesRemovedPayload = typeof ThreadQueueEntriesRemovedPayload.Type;
export const ThreadQueueEntryFailedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  /** The entry's revision after the failure. */
  revision: PositiveInt,
  failure: FollowUpQueueEntryFailure,
  updatedAt: IsoDateTime,
});
export type ThreadQueueEntryFailedPayload = typeof ThreadQueueEntryFailedPayload.Type;
/** The queue's hold after a cause was recorded or released (the whole hold). */
export const ThreadQueueHeldPayload = Schema.Struct({
  threadId: ThreadId,
  hold: FollowUpQueueHold,
  updatedAt: IsoDateTime,
});
export type ThreadQueueHeldPayload = typeof ThreadQueueHeldPayload.Type;
/** The hold ended; it covered these causes. */
export const ThreadQueueReleasedPayload = Schema.Struct({
  threadId: ThreadId,
  acknowledgedCauseKeys: Schema.Array(Schema.String),
  updatedAt: IsoDateTime,
});
export type ThreadQueueReleasedPayload = typeof ThreadQueueReleasedPayload.Type;

export const ThreadMessageSentPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  role: OrchestrationMessageRole,
  text: Schema.String,
  attachments: Schema.optional(Schema.Array(ChatAttachment)),
  dispatchMode: Schema.optional(TurnDispatchMode),
  /** `OrchestrationMessage.modelSelection`. */
  modelSelection: Schema.optional(ModelSelection),
  turnId: Schema.NullOr(TurnId),
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const ThreadTurnSteerRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  expectedTurnId: TurnId,
  message: Schema.Struct({
    messageId: MessageId,
    role: Schema.Literal("user"),
    text: Schema.String,
    attachments: Schema.Array(ChatAttachment),
  }),
  threadReferences: Schema.optional(ThreadReferences),
  origin: Schema.optional(TurnOrigin),
  createdAt: IsoDateTime,
  requestedAt: IsoDateTime,
});
export type ThreadTurnSteerRequestedPayload = typeof ThreadTurnSteerRequestedPayload.Type;

export const ThreadTurnSteerAcceptedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  expectedTurnId: TurnId,
  turnId: TurnId,
  resolvedAt: IsoDateTime,
});
export type ThreadTurnSteerAcceptedPayload = typeof ThreadTurnSteerAcceptedPayload.Type;

export const ThreadTurnSteerRejectedPayload = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  expectedTurnId: TurnId,
  error: TrimmedNonEmptyString.check(Schema.isMaxLength(1_000)),
  reason: Schema.optionalKey(TurnSteerRejectionReason),
  deliveryUncertain: TurnSteerDeliveryUncertain,
  restartedTurn: TurnSteerRestartedTurn,
  resolvedAt: IsoDateTime,
});
export type ThreadTurnSteerRejectedPayload = typeof ThreadTurnSteerRejectedPayload.Type;

export const ThreadContextHandoffRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  handoffId: ContextHandoffId,
  activityId: EventId,
  mode: ContextHandoffMode,
  targetMessageId: MessageId,
  sourceSelection: ModelSelection,
  targetSelection: ModelSelection,
  sourceRuntimeSessionId: Schema.optional(RuntimeSessionId),
  createdAt: IsoDateTime,
});
export type ThreadContextHandoffRequestedPayload = typeof ThreadContextHandoffRequestedPayload.Type;

export const ThreadTurnStartRequestedPayload = Schema.Struct({
  delegationReturnGuard: Schema.optional(DelegationReturnGuard),
  /** A person's queued follow-up: its `QueuedFollowUp.queuedOverModelSelection`. */
  queuedOverModelSelection: Schema.optional(ModelSelection),
  computerUse: Schema.optionalKey(ComputerTurnIntent),
  // Decode historical records without enabling recall or persisting rendered text.
  projectMemory: Schema.optional(Schema.Unknown),
  threadId: ThreadId,
  messageId: MessageId,
  modelSelection: Schema.optional(ModelSelection),
  titleSeed: Schema.optional(TrimmedNonEmptyString),
  runtimeMode: RuntimeMode.pipe(Schema.withDecodingDefault(Effect.succeed(DEFAULT_RUNTIME_MODE))),
  interactionMode: ProviderInteractionMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_PROVIDER_INTERACTION_MODE)),
  ),
  tokenMode: AgentTokenMode.pipe(
    Schema.withDecodingDefault(Effect.succeed(DEFAULT_AGENT_TOKEN_MODE)),
  ),
  sourceProposedPlan: Schema.optional(SourceProposedPlanReference),
  contextHandoff: Schema.optional(ContextHandoffReference),
  threadReferences: Schema.optional(ThreadReferences),
  origin: Schema.optional(TurnOrigin),
  createdAt: IsoDateTime,
});

export const ThreadTurnInterruptRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: Schema.optional(TurnId),
  createdAt: IsoDateTime,
});

export const ThreadApprovalResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  decision: ProviderApprovalDecision,
  approvalIdentity: Schema.optional(ApprovalResponseIdentity),
  createdAt: IsoDateTime,
});

const ThreadUserInputResponseRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  requestId: ApprovalRequestId,
  answers: ProviderUserInputAnswers,
  createdAt: IsoDateTime,
  userInputIdentity: Schema.optional(ApprovalResponseIdentity),
});

export const ThreadCheckpointRevertRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  /**
   * `false` for `thread.conversation.revert`: rewind the conversation, leave the files.
   * Absent (older events) means restore them. The event projects nothing, so a reader
   * that ignores the field changes no state.
   */
  restoreFiles: Schema.optional(Schema.Boolean),
  /**
   * `false` for `thread.files.revert`: restore the files, keep the conversation. Absent
   * (older events) means rewind it.
   */
  rollbackConversation: Schema.optional(Schema.Boolean),
  createdAt: IsoDateTime,
});

export const ThreadRevertedPayload = Schema.Struct({
  threadId: ThreadId,
  turnCount: NonNegativeInt,
  /**
   * Authoritative revert result read from the projection. Absent on legacy
   * events, which keep the count-based projection.
   */
  droppedTurnIds: Schema.optional(Schema.Array(TurnId)),
  latestTurn: Schema.optional(Schema.NullOr(OrchestrationLatestTurn)),
});

export const ThreadSessionStopRequestedPayload = Schema.Struct({
  threadId: ThreadId,
  createdAt: IsoDateTime,
});

export const ThreadSessionSetPayload = Schema.Struct({
  threadId: ThreadId,
  session: OrchestrationSession,
  /** Decided by the server: the turn this session-set releases and its terminal state. */
  releasedTurn: Schema.optional(OrchestrationReleasedTurn),
});

export const ThreadProposedPlanUpsertedPayload = Schema.Struct({
  threadId: ThreadId,
  proposedPlan: OrchestrationProposedPlan,
});

export const ThreadTurnDiffCompletedPayload = Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});

export const ThreadActivityAppendedPayload = Schema.Struct({
  threadId: ThreadId,
  activity: OrchestrationThreadActivity,
});

export const WorktreeCreatedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  projectId: ProjectId,
  branch: TrimmedNonEmptyString,
  worktreePath: Schema.NullOr(TrimmedNonEmptyString),
  origin: WorktreeOrigin,
  prNumber: Schema.NullOr(Schema.Number),
  issueNumber: Schema.NullOr(Schema.Number),
  prTitle: Schema.NullOr(TrimmedNonEmptyString),
  issueTitle: Schema.NullOr(TrimmedNonEmptyString),
  workItemProvider: Schema.optional(Schema.NullOr(WorkItemProviderKind)),
  workItemKey: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workItemTitle: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workItemState: Schema.optional(Schema.NullOr(WorkItemState)),
  workItemStateName: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  workItemUrl: Schema.optional(Schema.NullOr(Schema.String)),
  /** The workspace's pull request links; absent from older servers (derive from `prNumber`). */
  pullRequests: Schema.optional(Schema.Array(WorktreePullRequestLink)),
  createdAt: IsoDateTime,
  updatedAt: IsoDateTime,
});

export const WorktreeArchivedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  archivedAt: IsoDateTime,
  deletedBranch: Schema.Boolean,
});

export const WorktreeMetaUpdatedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  title: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  branch: Schema.optional(TrimmedNonEmptyString),
  changedAt: IsoDateTime,
});

export const WorktreeSourceControlStateUpdatedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  prNumber: Schema.optional(Schema.NullOr(Schema.Number)),
  prTitle: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  prState: Schema.NullOr(PullRequestState),
  prIsDraft: Schema.NullOr(Schema.Boolean),
  /** When the PR reached its current merged/closed state; see `Worktree.prTerminalAt`. */
  prTerminalAt: Schema.optional(Schema.NullOr(IsoDateTime)),
  issueState: Schema.NullOr(IssueState),
  /**
   * The workspace's links after this update. When present, the `pr*` fields
   * above describe the current link. Absent from older servers' events.
   */
  pullRequests: Schema.optional(Schema.Array(WorktreePullRequestLink)),
  updatedAt: IsoDateTime,
});
export type WorktreeSourceControlStateUpdatedPayload =
  typeof WorktreeSourceControlStateUpdatedPayload.Type;

export const WorktreeRestoredPayload = Schema.Struct({
  worktreeId: WorktreeId,
  worktreePath: Schema.optional(Schema.NullOr(TrimmedNonEmptyString)),
  restoredAt: IsoDateTime,
});

export const WorktreeDeletedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  deletedAt: IsoDateTime,
  deletedBranch: Schema.Boolean,
});

export const WorktreeCheckoutRemovedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  reason: WorktreeCheckoutRemovalReason,
  removedAt: IsoDateTime,
});

export const WorktreeCheckoutRestoredPayload = Schema.Struct({
  worktreeId: WorktreeId,
  worktreePath: TrimmedNonEmptyString,
  restoredAt: IsoDateTime,
});

export const WorktreeRelocatedPayload = Schema.Struct({
  worktreeId: WorktreeId,
  projectId: ProjectId,
  sourcePath: TrimmedNonEmptyString,
  destinationPath: TrimmedNonEmptyString,
  relocatedAt: IsoDateTime,
});

/**
 * A thread moved to another project (`thread.project.move`): it now works in that project's
 * shared checkout, so its own worktree, branch and sidebar position are cleared. The `previous`
 * fields record where it came from; nothing of the old project is deleted.
 */
export const ThreadProjectMovedPayload = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  previousProjectId: ProjectId,
  previousWorktreePath: Schema.NullOr(TrimmedNonEmptyString),
  previousWorktreeId: Schema.NullOr(WorktreeId),
  previousBranch: Schema.NullOr(TrimmedNonEmptyString),
  movedAt: IsoDateTime,
});
export type ThreadProjectMovedPayload = typeof ThreadProjectMovedPayload.Type;

export const ThreadAttachedToWorktreePayload = Schema.Struct({
  threadId: ThreadId,
  worktreeId: WorktreeId,
  attachedAt: IsoDateTime,
});

export const ThreadStatusBucketOverriddenPayload = Schema.Struct({
  threadId: ThreadId,
  bucket: Schema.NullOr(StatusBucket),
  changedAt: IsoDateTime,
});

export const ThreadManualPositionSetPayload = Schema.Struct({
  threadId: ThreadId,
  position: Schema.Number,
  changedAt: IsoDateTime,
});

export const WorktreeManualPositionSetPayload = Schema.Struct({
  worktreeId: WorktreeId,
  position: Schema.Number,
  changedAt: IsoDateTime,
});

export const OrchestrationEventMetadata = Schema.Struct({
  providerTurnId: Schema.optional(TrimmedNonEmptyString),
  providerItemId: Schema.optional(ProviderItemId),
  adapterKey: Schema.optional(TrimmedNonEmptyString),
  requestId: Schema.optional(ApprovalRequestId),
  ingestedAt: Schema.optional(IsoDateTime),
});
export type OrchestrationEventMetadata = typeof OrchestrationEventMetadata.Type;

const EventBaseFields = {
  sequence: NonNegativeInt,
  eventId: EventId,
  aggregateKind: OrchestrationAggregateKind,
  aggregateId: Schema.Union([ProjectId, ThreadId, WorktreeId]),
  occurredAt: IsoDateTime,
  commandId: Schema.NullOr(CommandId),
  causationEventId: Schema.NullOr(EventId),
  correlationId: Schema.NullOr(CommandId),
  metadata: OrchestrationEventMetadata,
} as const;

export const OrchestrationEvent = Schema.Union([
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.created"),
    payload: ProjectCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.meta-updated"),
    payload: ProjectMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.deleted"),
    payload: ProjectDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("project.avatar-set"),
    payload: ProjectAvatarSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.created"),
    payload: ThreadCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.deleted"),
    payload: ThreadDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.trashed"),
    payload: ThreadTrashedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.untrashed"),
    payload: ThreadUntrashedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.archived"),
    payload: ThreadArchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unarchived"),
    payload: ThreadUnarchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.snoozed"),
    payload: ThreadSnoozedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unsnoozed"),
    payload: ThreadUnsnoozedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.settled"),
    payload: ThreadSettledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unsettled"),
    payload: ThreadUnsettledPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.settle-deferred"),
    payload: ThreadSettleDeferredPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.hidden"),
    payload: ThreadHiddenPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.unhidden"),
    payload: ThreadUnhiddenPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.tags-updated"),
    payload: ThreadTagsUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.work-group-updated"),
    payload: ThreadWorkGroupUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.temporary-updated"),
    payload: ThreadTemporaryUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.bot-membership-updated"),
    payload: ThreadBotMembershipUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.usage-limit-set"),
    payload: ThreadUsageLimitSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.usage-limit-cleared"),
    payload: ThreadUsageLimitClearedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.meta-updated"),
    payload: ThreadMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.project-moved"),
    payload: ThreadProjectMovedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.runtime-mode-set"),
    payload: ThreadRuntimeModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.interaction-mode-set"),
    payload: ThreadInteractionModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.token-mode-set"),
    payload: ThreadTokenModeSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.tool-overrides-set"),
    payload: ThreadToolOverridesSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.goal-updated"),
    payload: ThreadGoalUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.goal-cleared"),
    payload: ThreadGoalClearedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.pull-request-watch-updated"),
    payload: ThreadPullRequestWatchUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.command-watch-updated"),
    payload: ThreadCommandWatchUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-entry-added"),
    payload: ThreadQueueEntryAddedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-entry-edited"),
    payload: ThreadQueueEntryEditedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-reordered"),
    payload: ThreadQueueReorderedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-entries-removed"),
    payload: ThreadQueueEntriesRemovedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-entry-failed"),
    payload: ThreadQueueEntryFailedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-held"),
    payload: ThreadQueueHeldPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.queue-released"),
    payload: ThreadQueueReleasedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.context-handoff-requested"),
    payload: ThreadContextHandoffRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.message-sent"),
    payload: ThreadMessageSentPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-steer-requested"),
    payload: ThreadTurnSteerRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-steer-accepted"),
    payload: ThreadTurnSteerAcceptedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-steer-rejected"),
    payload: ThreadTurnSteerRejectedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-start-requested"),
    payload: ThreadTurnStartRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-interrupt-requested"),
    payload: ThreadTurnInterruptRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.approval-response-requested"),
    payload: ThreadApprovalResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.user-input-response-requested"),
    payload: ThreadUserInputResponseRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.checkpoint-revert-requested"),
    payload: ThreadCheckpointRevertRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.reverted"),
    payload: ThreadRevertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-stop-requested"),
    payload: ThreadSessionStopRequestedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.session-set"),
    payload: ThreadSessionSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.proposed-plan-upserted"),
    payload: ThreadProposedPlanUpsertedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.turn-diff-completed"),
    payload: ThreadTurnDiffCompletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.activity-appended"),
    payload: ThreadActivityAppendedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.created"),
    payload: WorktreeCreatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.archived"),
    payload: WorktreeArchivedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.metaUpdated"),
    payload: WorktreeMetaUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.sourceControlStateUpdated"),
    payload: WorktreeSourceControlStateUpdatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.restored"),
    payload: WorktreeRestoredPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.deleted"),
    payload: WorktreeDeletedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.checkoutRemoved"),
    payload: WorktreeCheckoutRemovedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.checkoutRestored"),
    payload: WorktreeCheckoutRestoredPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.relocated"),
    payload: WorktreeRelocatedPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.attachedToWorktree"),
    payload: ThreadAttachedToWorktreePayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.statusBucketOverridden"),
    payload: ThreadStatusBucketOverriddenPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("thread.manualPositionSet"),
    payload: ThreadManualPositionSetPayload,
  }),
  Schema.Struct({
    ...EventBaseFields,
    type: Schema.Literal("worktree.manualPositionSet"),
    payload: WorktreeManualPositionSetPayload,
  }),
]);
export type OrchestrationEvent = typeof OrchestrationEvent.Type;

/**
 * An orchestration event as a client decodes it from a node's streams and
 * replays. A newer node adds event types; one this build does not know
 * decodes to an `UnknownOrchestrationEvent` that keeps the event's place in
 * the sequence and the aggregate it belongs to, so the client skips it and
 * still resumes after it instead of failing the subscription. A known type
 * whose payload does not decode still fails. The event store, the decider and
 * the projections keep the strict `OrchestrationEvent`.
 */
export const OrchestrationWireEvent = ForwardCompatibleUnion(OrchestrationEvent.members, "type", {
  sequence: NonNegativeInt,
  // Plain strings: an event type a newer node adds may belong to a new aggregate.
  aggregateKind: Schema.String,
  aggregateId: Schema.String,
});
export type OrchestrationWireEvent = typeof OrchestrationWireEvent.Type;
export type UnknownOrchestrationEvent = Extract<OrchestrationWireEvent, UnknownUnionMember>;

/**
 * A live or replayed event of one thread's subscription without the fields the
 * client does not use: event, command, causation and correlation ids, metadata,
 * and the aggregate (the subscription's thread). Every frame is compressed on
 * its own, so those ids made up about half of a streamed delta's bytes. Sent
 * only to a client that asked for it (`liveEventForm: "slim"`); the client
 * restores the omitted fields (`expandSlimThreadEvent` in client-runtime).
 * Forward-compatible like `OrchestrationWireEvent`.
 */
export const OrchestrationSlimThreadEvent = ForwardCompatibleUnion(
  OrchestrationEvent.members.map((member) =>
    Schema.Struct({
      sequence: NonNegativeInt,
      occurredAt: IsoDateTime,
      type: member.fields.type,
      payload: member.fields.payload,
    }),
  ),
  "type",
  { sequence: NonNegativeInt },
);
export type OrchestrationSlimThreadEvent = typeof OrchestrationSlimThreadEvent.Type;

/**
 * How a thread window subscription sends its live and replayed events.
 * `"slim"` sends `slim-event` items (`OrchestrationSlimThreadEvent`); absent
 * means full `event` items, all an older client understands. An older server
 * ignores the field and sends full events, which a client asking for slim
 * ones handles unchanged.
 */
export const OrchestrationLiveEventForm = /* @__PURE__ */ Schema.Literals(["full", "slim"]);
export type OrchestrationLiveEventForm = typeof OrchestrationLiveEventForm.Type;

/**
 * Wire-only, so a client decodes it forward-compatibly: an item kind this
 * build does not know decodes to an `UnknownUnionMember` (new kinds are sent
 * only to clients that ask for them, so this is a backstop), and so does an
 * event type it does not know (see `OrchestrationWireEvent`).
 */
export const OrchestrationThreadStreamItem = ForwardCompatibleUnion(
  [
    Schema.Struct({
      kind: Schema.Literal("snapshot"),
      snapshot: OrchestrationThreadDetailSnapshot,
    }),
    /**
     * The server accepted `resumeFromSequence`: no snapshot follows, only the
     * thread's events after `fromSequence`, applied on top of what the client
     * already holds. Only ever sent to a client that asked to resume.
     */
    Schema.Struct({
      kind: Schema.Literal("resumed"),
      fromSequence: NonNegativeInt,
    }),
    Schema.Struct({
      kind: Schema.Literal("event"),
      event: OrchestrationWireEvent,
    }),
  ],
  "kind",
);
export type OrchestrationThreadStreamItem = typeof OrchestrationThreadStreamItem.Type;

/** Wire-only and forward-compatible, like `OrchestrationThreadStreamItem`. */
export const OrchestrationThreadWindowStreamItem = ForwardCompatibleUnion(
  [
    /** Only sent to a client that asked for `liveEventForm: "slim"`. */
    Schema.Struct({
      kind: Schema.Literal("slim-event"),
      event: OrchestrationSlimThreadEvent,
    }),
    Schema.Struct({
      kind: Schema.Literal("snapshot"),
      snapshot: OrchestrationThreadWindowSnapshot,
    }),
    /**
     * The server accepted `resumeFromSequence`: no snapshot follows, only the
     * thread's events after `fromSequence`, applied on top of what the client
     * already holds. Only ever sent to a client that asked to resume.
     */
    Schema.Struct({
      kind: Schema.Literal("resumed"),
      fromSequence: NonNegativeInt,
    }),
    Schema.Struct({
      kind: Schema.Literal("event"),
      event: OrchestrationWireEvent,
    }),
  ],
  "kind",
);
export type OrchestrationThreadWindowStreamItem = typeof OrchestrationThreadWindowStreamItem.Type;

export const OrchestrationCommandReceiptStatus = /* @__PURE__ */ Schema.Literals([
  "accepted",
  "rejected",
]);
export type OrchestrationCommandReceiptStatus = typeof OrchestrationCommandReceiptStatus.Type;

export const TurnCountRange = Schema.Struct({
  fromTurnCount: NonNegativeInt,
  toTurnCount: NonNegativeInt,
}).check(
  Schema.makeFilter(
    (input) =>
      input.fromTurnCount <= input.toTurnCount ||
      new SchemaIssue.InvalidValue(
        { message: "fromTurnCount must be less than or equal to toTurnCount" },
        input.fromTurnCount,
      ),
    { identifier: "OrchestrationTurnDiffRange" },
  ),
);

/** The most files one page of a diff's file list may ask for. */
export const ORCHESTRATION_TURN_DIFF_FILE_INDEX_PAGE_MAX = 2_000;

/**
 * A turn diff read file by file (D6): `index` asks for the file list only,
 * `files` for the patches of some files by their place in that list. A node
 * that answers sends `fileView` and an empty `diff`; older nodes ignore the
 * field and send the whole `diff`, which a client then splits itself.
 */

export const OrchestrationTurnDiffFileViewRequest = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("index"),
    /**
     * A page of the file list: the files from `offset` (default 0), at most
     * `limit`. Without `limit` the whole list, what an older client asks for.
     * A node that pages answers `fileCount`; an older one ignores both fields
     * and sends the whole list.
     */
    offset: Schema.optional(NonNegativeInt),
    limit: Schema.optional(
      PositiveInt.check(Schema.isLessThanOrEqualTo(ORCHESTRATION_TURN_DIFF_FILE_INDEX_PAGE_MAX)),
    ),
  }),
  Schema.Struct({
    kind: Schema.Literal("files"),
    indices: Schema.Array(NonNegativeInt).check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  }),
]);
export type OrchestrationTurnDiffFileViewRequest = typeof OrchestrationTurnDiffFileViewRequest.Type;

export const OrchestrationTurnDiffFile = Schema.Struct({
  /** Place in the patch; how `files` requests name it. */
  index: NonNegativeInt,
  path: Schema.String,
  previousPath: Schema.optional(Schema.String),
  status: Schema.Literals(["added", "deleted", "modified", "renamed"]),
  binary: Schema.optional(Schema.Boolean),
  additions: NonNegativeInt,
  deletions: NonNegativeInt,
  /** Characters of the file's patch: what loading it costs. */
  patchChars: NonNegativeInt,
});
export type OrchestrationTurnDiffFile = typeof OrchestrationTurnDiffFile.Type;

export const OrchestrationTurnDiffFileView = Schema.Struct({
  /** The checkpoint commits the diff is between; a file patch is immutable for the pair. */
  fromCommitOid: Schema.String,
  toCommitOid: Schema.String,
  /** Every file of the diff for an `index` request, or the page it asked for. */
  files: Schema.optional(Schema.Array(OrchestrationTurnDiffFile)),
  /** How many files the whole diff has, for an `index` request a node paged. */
  fileCount: Schema.optional(NonNegativeInt),
  /** The requested files' patches, for a `files` request. */
  patches: Schema.optional(
    Schema.Array(Schema.Struct({ index: NonNegativeInt, patch: Schema.String })),
  ),
});
export type OrchestrationTurnDiffFileView = typeof OrchestrationTurnDiffFileView.Type;

export const ThreadTurnDiff = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    /** Empty when `fileView` answered a file view request. */
    diff: Schema.String,
    fileView: Schema.optionalKey(OrchestrationTurnDiffFileView),
  }),
  { unsafePreserveChecks: true },
);

export const ProviderSessionRuntimeStatus = /* @__PURE__ */ Schema.Literals([
  "starting",
  "running",
  "stopped",
  "error",
]);
export type ProviderSessionRuntimeStatus = typeof ProviderSessionRuntimeStatus.Type;

const ProjectionThreadTurnStatus = /* @__PURE__ */ Schema.Literals([
  "running",
  "completed",
  "interrupted",
  "error",
]);
export type ProjectionThreadTurnStatus = typeof ProjectionThreadTurnStatus.Type;

const ProjectionCheckpointRow = /* @__PURE__ */ Schema.Struct({
  threadId: ThreadId,
  turnId: TurnId,
  checkpointTurnCount: NonNegativeInt,
  checkpointRef: CheckpointRef,
  status: OrchestrationCheckpointStatus,
  files: Schema.Array(OrchestrationCheckpointFile),
  assistantMessageId: Schema.NullOr(MessageId),
  completedAt: IsoDateTime,
});
export type ProjectionCheckpointRow = typeof ProjectionCheckpointRow.Type;

export const ProjectionPendingApprovalStatus = /* @__PURE__ */ Schema.Literals([
  "pending",
  "resolved",
]);
export type ProjectionPendingApprovalStatus = typeof ProjectionPendingApprovalStatus.Type;

export const ProjectionPendingApprovalDecision =
  /* @__PURE__ */ Schema.NullOr(ProviderApprovalDecision);
export type ProjectionPendingApprovalDecision = typeof ProjectionPendingApprovalDecision.Type;

export const DispatchResult = Schema.Struct({
  sequence: NonNegativeInt,
});
export type DispatchResult = typeof DispatchResult.Type;

export const OrchestrationGetTurnDiffInput = TurnCountRange.mapFields(
  Struct.assign({
    threadId: ThreadId,
    ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
    fileView: Schema.optionalKey(OrchestrationTurnDiffFileViewRequest),
  }),
  { unsafePreserveChecks: true },
);
export type OrchestrationGetTurnDiffInput = typeof OrchestrationGetTurnDiffInput.Type;

export const OrchestrationGetTurnDiffResult = ThreadTurnDiff;
export type OrchestrationGetTurnDiffResult = typeof OrchestrationGetTurnDiffResult.Type;

export const OrchestrationGetFullThreadDiffInput = Schema.Struct({
  threadId: ThreadId,
  toTurnCount: NonNegativeInt,
  ignoreWhitespace: Schema.optionalKey(Schema.Boolean),
  fileView: Schema.optionalKey(OrchestrationTurnDiffFileViewRequest),
});
export type OrchestrationGetFullThreadDiffInput = typeof OrchestrationGetFullThreadDiffInput.Type;

export const OrchestrationGetFullThreadDiffResult = ThreadTurnDiff;
export type OrchestrationGetFullThreadDiffResult = typeof OrchestrationGetFullThreadDiffResult.Type;

export const OrchestrationSearchThreadMessagesInput = Schema.Struct({
  query: TrimmedNonEmptyString,
  projectId: Schema.optional(ProjectId),
  threadId: Schema.optional(ThreadId),
  limit: PositiveInt,
});
export type OrchestrationSearchThreadMessagesInput =
  typeof OrchestrationSearchThreadMessagesInput.Type;

export const OrchestrationThreadMessageSearchResult = Schema.Struct({
  threadId: ThreadId,
  messageId: MessageId,
  snippet: Schema.String,
  timestamp: IsoDateTime,
  historyCursor: Schema.optional(OrchestrationThreadHistoryCursor),
});
export type OrchestrationThreadMessageSearchResult =
  typeof OrchestrationThreadMessageSearchResult.Type;

export const OrchestrationSearchThreadMessagesResult = Schema.Array(
  OrchestrationThreadMessageSearchResult,
);
export type OrchestrationSearchThreadMessagesResult =
  typeof OrchestrationSearchThreadMessagesResult.Type;

export const OrchestrationGetWorkflowScriptInput = Schema.Struct({
  threadId: ThreadId,
  /** Absolute path from the workflow's runHandles.scriptPath. The server
   * re-derives containment; the client value is a hint, never trusted. */
  scriptPath: TrimmedNonEmptyString,
});
export type OrchestrationGetWorkflowScriptInput = typeof OrchestrationGetWorkflowScriptInput.Type;

export const OrchestrationGetWorkflowScriptResult = Schema.Struct({
  scriptPath: TrimmedNonEmptyString,
  contents: Schema.String,
  truncated: Schema.Boolean,
});
export type OrchestrationGetWorkflowScriptResult = typeof OrchestrationGetWorkflowScriptResult.Type;

export const WORKFLOW_SCRIPT_ERROR_MESSAGES = {
  "invalid-path": "Workflow scripts must be absolute .js paths.",
  "root-unavailable": "Script root unavailable.",
  "not-found": "Script not found.",
  "outside-root": "Script path is outside the workflow scripts root.",
  "not-js": "Resolved script is not a .js file.",
  "not-regular-file": "Script is not a regular file.",
  "changed-during-read": "Script changed between resolution and open.",
  "read-failed": "Script read failed.",
} as const;

export class OrchestrationGetWorkflowScriptError extends Schema.TaggedError<OrchestrationGetWorkflowScriptError>()(
  "OrchestrationGetWorkflowScriptError",
  {
    reason: Schema.Literals([
      "invalid-path",
      "root-unavailable",
      "not-found",
      "outside-root",
      "not-js",
      "not-regular-file",
      "changed-during-read",
      "read-failed",
    ]),
    /** Always the client-supplied path: failures never echo the server-side
     * resolved path (or a raw cause) — those stay in server logs. */
    scriptPath: Schema.String,
  },
) {
  override get message(): string {
    return WORKFLOW_SCRIPT_ERROR_MESSAGES[this.reason];
  }
}

export const OrchestrationGetTaskOutputInput = Schema.Struct({
  threadId: ThreadId,
  /** Absolute path from the task's outputFile linkage field. The server
   * re-derives containment; the client value is a hint, never trusted. */
  outputPath: TrimmedNonEmptyString,
  /** Byte offset from a previous read's nextOffset to poll appended output;
   * omit to tail (start near the end of large files). */
  offset: Schema.optional(NonNegativeInt),
});
export type OrchestrationGetTaskOutputInput = typeof OrchestrationGetTaskOutputInput.Type;

export const OrchestrationGetTaskOutputResult = Schema.Struct({
  outputPath: TrimmedNonEmptyString,
  chunk: Schema.String,
  /** Byte offset to pass back as `offset` to continue reading appended output. */
  nextOffset: NonNegativeInt,
  /** Total file size in bytes at read time. */
  size: NonNegativeInt,
  /** True when this read skipped earlier bytes (tail mode on a large file). */
  truncatedHead: Schema.Boolean,
});
export type OrchestrationGetTaskOutputResult = typeof OrchestrationGetTaskOutputResult.Type;

export const TASK_OUTPUT_ERROR_MESSAGES = {
  "invalid-path": "Task output must be an absolute path.",
  "root-unavailable": "Task output root unavailable.",
  "not-found": "Task output not found.",
  "outside-root": "Task output path is outside the task output roots.",
  "not-regular-file": "Task output is not a regular file.",
  "changed-during-read": "Task output changed between resolution and open.",
  "read-failed": "Task output read failed.",
} as const;

export class OrchestrationGetTaskOutputError extends Schema.TaggedError<OrchestrationGetTaskOutputError>()(
  "OrchestrationGetTaskOutputError",
  {
    reason: Schema.Literals([
      "invalid-path",
      "root-unavailable",
      "not-found",
      "outside-root",
      "not-regular-file",
      "changed-during-read",
      "read-failed",
    ]),
    /** Always the client-supplied path: failures never echo the server-side
     * resolved path (or a raw cause) — those stay in server logs. */
    outputPath: Schema.String,
  },
) {
  override get message(): string {
    return TASK_OUTPUT_ERROR_MESSAGES[this.reason];
  }
}

/** Identity of the displayed task activation; prevents stale stop actions. */
export const BackgroundTaskStopIdentity = Schema.Struct({
  runtimeSessionId: RuntimeSessionId,
  attempt: NonNegativeInt,
});
export type BackgroundTaskStopIdentity = typeof BackgroundTaskStopIdentity.Type;

export const OrchestrationStopBackgroundTaskInput = Schema.Struct({
  /** Optional for older callers; new background disclosures always supply it. */
  expected: Schema.optional(BackgroundTaskStopIdentity),
  threadId: ThreadId,
  /** Provider-runtime task id from the task.* linkage fields. */
  taskId: TrimmedNonEmptyString,
});
export type OrchestrationStopBackgroundTaskInput = typeof OrchestrationStopBackgroundTaskInput.Type;

export const OrchestrationStopBackgroundTaskResult = Schema.Struct({});
export type OrchestrationStopBackgroundTaskResult =
  typeof OrchestrationStopBackgroundTaskResult.Type;

export const STOP_BACKGROUND_TASK_ERROR_MESSAGES = {
  unsupported: "This provider cannot stop individual background tasks.",
  "session-not-found": "No live provider session for this thread.",
  "stop-failed": "Stopping the background task failed.",
} as const;

/** Typed like `ThreadId`, decoded as before (any string), so older peers stay compatible. */
const BackgroundTaskErrorThreadId = Schema.String.pipe(Schema.brand("ThreadId"));

export class OrchestrationStopBackgroundTaskError extends Schema.TaggedError<OrchestrationStopBackgroundTaskError>()(
  "OrchestrationStopBackgroundTaskError",
  {
    reason: Schema.Literals(["unsupported", "session-not-found", "stop-failed"]),
    threadId: BackgroundTaskErrorThreadId,
    taskId: Schema.String,
  },
) {
  override get message(): string {
    return STOP_BACKGROUND_TASK_ERROR_MESSAGES[this.reason];
  }
}

/** The longest message a person can send a running agent. */
export const BACKGROUND_TASK_MESSAGE_MAX_CHARS = 8_000;

/**
 * A person's message to one running agent (a Claude subagent today). The agent reads it at its
 * next step; it never interrupts the agent or the turn. Refused once the task's runtime or attempt
 * moved on.
 */
export const OrchestrationMessageBackgroundTaskInput = Schema.Struct({
  expected: BackgroundTaskStopIdentity,
  threadId: ThreadId,
  /** Provider-runtime task id from the task.* linkage fields. */
  taskId: TrimmedNonEmptyString,
  text: TrimmedNonEmptyString.check(Schema.isMaxLength(BACKGROUND_TASK_MESSAGE_MAX_CHARS)),
});
export type OrchestrationMessageBackgroundTaskInput =
  typeof OrchestrationMessageBackgroundTaskInput.Type;

export const OrchestrationMessageBackgroundTaskResult = Schema.Struct({});
export type OrchestrationMessageBackgroundTaskResult =
  typeof OrchestrationMessageBackgroundTaskResult.Type;

export const MESSAGE_BACKGROUND_TASK_ERROR_MESSAGES = {
  unsupported: "This agent can't take messages.",
  "session-not-found": "This agent's session has ended.",
  "task-ended": "This agent already finished, so it can't read your message.",
  "too-many-pending":
    "Several messages already wait for this agent's next step. Try again after it reads them.",
  "message-failed": "Your message could not be sent. Try again.",
} as const;

export class OrchestrationMessageBackgroundTaskError extends Schema.TaggedError<OrchestrationMessageBackgroundTaskError>()(
  "OrchestrationMessageBackgroundTaskError",
  {
    reason: Schema.Literals([
      "unsupported",
      "session-not-found",
      "task-ended",
      "too-many-pending",
      "message-failed",
    ]),
    threadId: BackgroundTaskErrorThreadId,
    taskId: Schema.String,
  },
) {
  override get message(): string {
    return MESSAGE_BACKGROUND_TASK_ERROR_MESSAGES[this.reason];
  }
}

export const OrchestrationRpcSchemas = {
  dispatchCommand: {
    input: ClientOrchestrationCommand,
    output: DispatchResult,
  },
  getWorkflowScript: {
    input: OrchestrationGetWorkflowScriptInput,
    output: OrchestrationGetWorkflowScriptResult,
  },
  getTaskOutput: {
    input: OrchestrationGetTaskOutputInput,
    output: OrchestrationGetTaskOutputResult,
  },
  stopBackgroundTask: {
    input: OrchestrationStopBackgroundTaskInput,
    output: OrchestrationStopBackgroundTaskResult,
  },
  messageBackgroundTask: {
    input: OrchestrationMessageBackgroundTaskInput,
    output: OrchestrationMessageBackgroundTaskResult,
  },
  getTurnDiff: {
    input: OrchestrationGetTurnDiffInput,
    output: OrchestrationGetTurnDiffResult,
  },
  getFullThreadDiff: {
    input: OrchestrationGetFullThreadDiffInput,
    output: OrchestrationGetFullThreadDiffResult,
  },
  searchThreadMessages: {
    input: OrchestrationSearchThreadMessagesInput,
    output: OrchestrationSearchThreadMessagesResult,
  },
  getThreadWindow: {
    input: OrchestrationGetThreadWindowInput,
    output: OrchestrationThreadWindowSnapshot,
  },
  getThreadShells: {
    input: OrchestrationGetThreadShellsInput,
    output: OrchestrationGetThreadShellsResult,
  },
  getThreadHistoryPage: {
    input: OrchestrationGetThreadHistoryPageInput,
    output: OrchestrationThreadHistoryPage,
  },
  getActivityPayload: {
    input: OrchestrationGetActivityPayloadInput,
    output: OrchestrationGetActivityPayloadResult,
  },
  getMessageText: {
    input: OrchestrationGetMessageTextInput,
    output: OrchestrationGetMessageTextResult,
  },
  setThreadHistoryRecovery: {
    input: OrchestrationSetThreadHistoryRecoveryInput,
    output: Schema.Struct({}),
  },
  subscribeThread: {
    input: OrchestrationSubscribeThreadInput,
    output: OrchestrationThreadStreamItem,
  },
  subscribeThreadWindow: {
    input: OrchestrationSubscribeThreadWindowInput,
    output: OrchestrationThreadWindowStreamItem,
  },
  subscribeShell: {
    input: OrchestrationSubscribeShellInput,
    output: OrchestrationShellStreamWireItem,
  },
} as const;

export class OrchestrationGetSnapshotError extends Schema.TaggedError<OrchestrationGetSnapshotError>()(
  "OrchestrationGetSnapshotError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

/**
 * Machine-readable dispatch failures a client acts on. Absent for every other failure, which a
 * client only shows by `message`.
 *
 * - `chat-project-retired`: a `thread.turn.start` whose `bootstrap.createChatProject` names a
 *   project id this node has already deleted, such as an unused chat removed by startup cleanup.
 *   Nothing was created and the id can never be used again. The client gives the draft a fresh
 *   project id and sends again once.
 */
export const OrchestrationDispatchCommandErrorReason = Schema.Literals(["chat-project-retired"]);
export type OrchestrationDispatchCommandErrorReason =
  typeof OrchestrationDispatchCommandErrorReason.Type;

/**
 * A model switch the node refused because the thread's current provider runtime still runs
 * native background tasks (subagents, background shells, watch loops) that the switch would
 * end: a context handoff to another provider instance, or a model or option change that
 * restarts the session. Only a turn start marked `keepBackgroundWork` is refused. Nothing was
 * recorded for the command: the same `thread.turn.start`, with the same command id, can be sent
 * again once the tasks finish, or with `stopBackgroundWork` once the user chose to stop them.
 */
export const ModelSwitchBlockedByBackgroundWork = Schema.Struct({
  /**
   * The live tasks as the node tracks them: provider task ids, or `subagent:<id>` for
   * subagents without one. Informational; the switch itself ends them.
   */
  taskIds: Schema.Array(TrimmedNonEmptyString),
});
export type ModelSwitchBlockedByBackgroundWork = typeof ModelSwitchBlockedByBackgroundWork.Type;

export class OrchestrationDispatchCommandError extends Schema.TaggedError<OrchestrationDispatchCommandError>()(
  "OrchestrationDispatchCommandError",
  {
    message: TrimmedNonEmptyString,
    /** Additive: older clients ignore it and show `message`. */
    reason: Schema.optionalKey(OrchestrationDispatchCommandErrorReason),
    /**
     * Additive, like `reason`, but its own key: clients decode `reason` as a closed set, so a
     * new reason value would make every older client fail to decode the whole error.
     */
    modelSwitchBlockedByBackgroundWork: Schema.optionalKey(ModelSwitchBlockedByBackgroundWork),
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class OrchestrationGetTurnDiffError extends Schema.TaggedError<OrchestrationGetTurnDiffError>()(
  "OrchestrationGetTurnDiffError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class OrchestrationGetFullThreadDiffError extends Schema.TaggedError<OrchestrationGetFullThreadDiffError>()(
  "OrchestrationGetFullThreadDiffError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

export class FileAttachmentCreateUploadUrlError extends Schema.TaggedError<FileAttachmentCreateUploadUrlError>()(
  "FileAttachmentCreateUploadUrlError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
