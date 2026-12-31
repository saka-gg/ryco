import {
  ApprovalResponseIdentity,
  ApprovalResponseState,
} from "@ryco/contracts/approval-responses";
import * as Schema from "effect/Schema";
import type { ComputerToolIdentity } from "@ryco/shared/computerToolPresentation";
import type { DeviceToolIdentity } from "@ryco/shared/deviceToolPresentation";
import { activityIntegrationOf, type MessageIntegration } from "@ryco/shared/messageIntegration";
import { extractToolContentText, extractToolResultText } from "@ryco/shared/toolOutput";
import {
  CHANGED_FILE_NESTED_KEYS,
  CHANGED_FILE_PATH_KEYS,
  CHANGED_FILE_SCAN_MAX_DEPTH,
  CHANGED_FILE_SCAN_MAX_FILES,
  collectChangedFiles,
  compareThreadActivitiesInLifecycleOrder,
  isContextCompactionActivity,
  requestOutcome,
} from "@ryco/shared/threadActivity";
import {
  isApprovalActivity,
  isUserInputActivity,
  readApprovalActivityPayload,
  readContextCompactionActivityPayload,
  readTaskRowOwnership,
  readToolActivityPayload,
  readTurnPlanActivityPayload,
  readUserInputActivityPayload,
  type ActivityPayloadView,
  type ApprovalActivityKind,
  type ApprovalActivityPayload,
  type RequestActivityPayload,
  type TaskRowOwnership,
  type UserInputActivityKind,
} from "@ryco/shared/threadActivityPayloads";
import { readTurnSteerRejectionActivity } from "@ryco/shared/turnSteer";
import { parseUserInputQuestions } from "@ryco/shared/userInputExchange";

import { isBackgroundTaskActivity } from "./subagentRuntime.ts";
import {
  ApprovalRequestId,
  type MessageId,
  type ThreadId,
  type TurnId,
} from "@ryco/contracts/base-schemas";
import {
  CONTEXT_HANDOFF_ACTIVITY_KIND,
  type OrchestrationLatestTurn,
  type OrchestrationThreadActivity,
  type OrchestrationProposedPlanId,
  type ThreadActivityKind,
} from "@ryco/contracts/orchestration";
import { ProviderDriverKind } from "@ryco/contracts/provider-instance";
import {
  isToolLifecycleItemType,
  type ToolLifecycleItemType,
  type UserInputQuestion,
} from "@ryco/contracts/provider-runtime";
import { THREAD_FORKED_ACTIVITY_KIND } from "@ryco/contracts/thread-fork";

import type {
  ChatMessage,
  ProposedPlan,
  SessionPhase,
  Thread,
  ThreadSession,
  TurnDiffFileChange,
  TurnDiffSummary,
} from "../threads/types.ts";
import {
  toContextHandoffTimelineEntry,
  type ContextHandoffTimelineEntry,
} from "./contextHandoff.ts";
import { deriveModelSwitchEntries, type ModelSwitchTimelineEntry } from "./modelSwitch.ts";
import {
  forkBoundaryTurnId,
  forkTimelineBand,
  forkTimelineInheritedPrefix,
  toForkOriginTimelineEntry,
  type ForkOriginTimelineEntry,
} from "./forkOrigin.ts";
import {
  createUserInputExchangeCollector,
  userInputExchangeTimeline,
  type UserInputExchangeTimelineEntry,
} from "./userInputExchange.ts";

export type ProviderPickerKind = ProviderDriverKind;

export const PROVIDER_OPTIONS: Array<{
  value: ProviderPickerKind;
  label: string;
  available: boolean;
  /** Shown on the model picker sidebar when relevant */
  pickerSidebarBadge?: "new" | "soon";
}> = [
  { value: ProviderDriverKind.make("codex"), label: "Codex", available: true },
  { value: ProviderDriverKind.make("claudeAgent"), label: "Claude", available: true },
  {
    value: ProviderDriverKind.make("copilot"),
    label: "GitHub Copilot",
    available: true,
  },
  {
    value: ProviderDriverKind.make("opencode"),
    label: "OpenCode",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("cursor"),
    label: "Grok Build",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("antigravity"),
    label: "Antigravity",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("devin"),
    label: "Devin",
    available: true,
    pickerSidebarBadge: "new",
  },
  {
    value: ProviderDriverKind.make("pi"),
    label: "Pi",
    available: true,
    pickerSidebarBadge: "new",
  },
];

export interface WorkLogEntry {
  id: string;
  sequence?: number;
  createdAt: string;
  label: string;
  detail?: string;
  command?: string;
  rawCommand?: string;
  changedFiles?: ReadonlyArray<string>;
  changedFileStats?: ReadonlyArray<TurnDiffFileChange>;
  completed?: boolean;
  tone: "thinking" | "tool" | "info" | "error";
  /** The connected app or MCP client that did this to the thread (`integration.action`). */
  integration?: MessageIntegration;
  toolTitle?: string;
  /** Tool lifecycle kind, or "reasoning" for a projected thinking block. */
  itemType?: ToolLifecycleItemType | "reasoning";
  requestKind?: PendingApproval["requestKind"];
  turnId?: TurnId | null;
  /** Full untruncated output text for the expanded panel. */
  output?: string;
  /**
   * The activity `output` came from, when the server sent its payload as a
   * preview: `output` is then cut short, and the expanded panel fetches the
   * stored payload (`orchestration.getActivityPayload`) for the full text.
   */
  outputPreviewActivityId?: string;
  /**
   * The stored size of that activity's payload when the preview was sent. A
   * running tool rewrites its activity under the same id, so the full payload
   * is fetched again once this grows.
   */
  outputPreviewBytes?: number;
  /** Process exit code when the activity reported one. */
  exitCode?: number;
  /**
   * When the tool call began. Sourced from the matching `tool.started` activity
   * (which is itself filtered out of the log), falling back to the first
   * lifecycle event folded into this entry. Absent when neither is available.
   */
  startedAt?: string;
  /** Timestamp of the newest lifecycle event folded into this entry. */
  lastActivityAt?: string;
  /** Grouping key for subagent lifecycle rows (one row per agent). */
  taskId?: string;
  /** Agent role (subagent_type) for labeled timeline rows. */
  agentRole?: string;
  /**
   * Name, server and arguments of a tool call that may be one of Ryco's device
   * tools; `@ryco/shared/deviceToolPresentation` decides and labels it.
   */
  deviceTool?: DeviceToolIdentity;
  /**
   * Name, server and arguments of a tool call that may be one of Ryco's Computer
   * Use tools; `@ryco/shared/computerToolPresentation` decides and labels it.
   */
  computerTool?: ComputerToolIdentity;
  /**
   * Approval lifecycle row (request, response, resolution). The pending
   * approval card owns this interaction; transcripts that narrate the agent's
   * own steps (chapters) leave these out.
   */
  approvalLifecycle?: true;
  /** The request an approval lifecycle row is about, and on its resolution what was decided. */
  approval?: {
    readonly requestId: string;
    readonly decision?: string;
    /** On the request: the tool call it is about. */
    readonly toolCallId?: string;
  };
  /** The provider's id of the tool call this row is about. */
  toolCallId?: string;
  /** The usage limit's reset the thread waited for before it went on by itself. */
  resumedAfterLimitAt?: string;
  /**
   * Present on agent-spawn CTA rows: one per workflow run or per-turn batch
   * of direct spawns. The row renders as a call-to-action ("Kicked off N
   * subagents") whose live status is derived from the agent panel model at
   * render time; clicking opens the Agents panel.
   */
  agentSpawn?: {
    /** Workflow coordinator taskId, or null for a direct-spawn batch. */
    workflowId: string | null;
    agentTaskIds: ReadonlyArray<string>;
  };
}

export interface ContextCompactionTimelineEntry {
  id: string;
  activityId: string;
  createdAt: string;
  label: string;
  turnId: TurnId | null;
  /**
   * The compaction's last reported state. "compacting" is live only while its turn runs: a session
   * that died in the middle leaves it behind.
   */
  state: "compacting" | "compacted" | "failed";
  /** What the provider reported about it, each part null when it did not; null when it said nothing. */
  compaction: {
    readonly trigger: "manual" | "auto" | null;
    readonly tokensBefore: number | null;
    readonly tokensAfter: number | null;
    readonly durationMs: number | null;
    readonly keptMessages: number | null;
    readonly summary: string | null;
  } | null;
}

interface DerivedWorkLogEntry extends WorkLogEntry {
  activityKind: OrchestrationThreadActivity["kind"];
  collapseKey?: string;
  isWorkflowCoordinator?: boolean;
  /** Shell/monitor/plan tasks: ordinary work-log rows, never spawn CTAs. */
  isBackgroundTask?: boolean;
}

export interface PendingApproval {
  approvalIdentity?: ApprovalResponseIdentity;
  responseState?: ApprovalResponseState;
  responseAttemptId?: string;
  requestId: ApprovalRequestId;
  requestKind: "command" | "file-read" | "file-change";
  createdAt: string;
  /** The turn that asked. */
  turnId?: TurnId;
  detail?: string;
  /** The provider's own reason for asking; read it through `pendingApprovalReason`. */
  reason?: string;
  /** The provider refused a session-wide grant for this request. */
  acceptForSessionOffered?: false;
  /** An MCP app's own call asked, not the agent: the app's server and tool. */
  originApp?: { readonly server: string; readonly tool: string };
}

export interface PendingUserInput {
  nonBlocking?: boolean;
  /** The turn that asked. */
  turnId?: TurnId;
  /** An optional question's provider item, which its answer names. */
  itemId?: string;
  requestId: ApprovalRequestId;
  userInputIdentity?: ApprovalResponseIdentity;
  responseState?: ApprovalResponseState;
  responseAttemptId?: string;
  createdAt: string;
  questions: ReadonlyArray<UserInputQuestion>;
}

export interface ActivePlanState {
  createdAt: string;
  turnId: TurnId | null;
  explanation?: string | null;
  steps: Array<{
    step: string;
    status: "pending" | "inProgress" | "completed";
  }>;
}

export interface ThreadActivityViewModel {
  workLogEntries: WorkLogEntry[];
  contextCompactionEntries: ContextCompactionTimelineEntry[];
  contextHandoffEntries: ContextHandoffTimelineEntry[];
  forkOriginEntries: ForkOriginTimelineEntry[];
  /**
   * Every answered or cancelled agent question in the loaded activities, not only the latest
   * turn's. `workLogEntries` keeps their request and resolution rows; in the timeline each
   * exchange stands in for its two (`userInputExchangeTimeline`).
   */
  userInputExchangeEntries: UserInputExchangeTimelineEntry[];
  latestTurnHasToolActivity: boolean;
  pendingApprovals: PendingApproval[];
  pendingUserInputs: PendingUserInput[];
  optionalUserInputs: PendingUserInput[];
  activePlan: ActivePlanState | null;
}

export interface LatestProposedPlanState {
  id: OrchestrationProposedPlanId;
  createdAt: string;
  updatedAt: string;
  turnId: TurnId | null;
  planMarkdown: string;
  implementedAt: string | null;
  implementationThreadId: ThreadId | null;
}

export type TimelineEntry =
  | {
      id: string;
      kind: "message";
      createdAt: string;
      message: ChatMessage;
    }
  | {
      id: string;
      kind: "proposed-plan";
      createdAt: string;
      proposedPlan: ProposedPlan;
    }
  | {
      id: string;
      kind: "work";
      createdAt: string;
      entry: WorkLogEntry;
    }
  | {
      id: string;
      kind: "context-compaction";
      createdAt: string;
      marker: ContextCompactionTimelineEntry;
    }
  | {
      id: string;
      kind: "context-handoff";
      createdAt: string;
      marker: ContextHandoffTimelineEntry;
    }
  | {
      id: string;
      /**
       * A model or effort change within one provider instance, right above the user message it
       * took effect with (`deriveModelSwitchEntries`).
       */
      kind: "model-switch";
      createdAt: string;
      marker: ModelSwitchTimelineEntry;
    }
  | {
      id: string;
      /** A forked thread's divider between its inherited history and its own. */
      kind: "fork-origin";
      createdAt: string;
      marker: ForkOriginTimelineEntry;
    }
  | {
      id: string;
      /** An agent question with the user's answers; it never folds into its turn. */
      kind: "user-input-exchange";
      createdAt: string;
      exchange: UserInputExchangeTimelineEntry;
      /**
       * The request and resolution work rows it stands in for, which the timeline leaves out. A
       * surface that renders no exchanges (the frozen web phone tier) shows these instead.
       */
      workEntries: ReadonlyArray<WorkLogEntry>;
    };

export function formatDuration(durationMs: number): string {
  if (!Number.isFinite(durationMs) || durationMs < 0) return "0ms";
  if (durationMs < 1_000) return `${Math.max(1, Math.round(durationMs))}ms`;
  if (durationMs < 10_000) return `${(durationMs / 1_000).toFixed(1)}s`;
  if (durationMs < 60_000) return `${Math.round(durationMs / 1_000)}s`;
  const minutes = Math.floor(durationMs / 60_000);
  const seconds = Math.round((durationMs % 60_000) / 1_000);
  if (seconds === 0) return `${minutes}m`;
  if (seconds === 60) return `${minutes + 1}m`;
  return `${minutes}m ${seconds}s`;
}

export function formatElapsed(startIso: string, endIso: string | undefined): string | null {
  if (!endIso) return null;
  const startedAt = Date.parse(startIso);
  const endedAt = Date.parse(endIso);
  if (Number.isNaN(startedAt) || Number.isNaN(endedAt) || endedAt < startedAt) {
    return null;
  }
  return formatDuration(endedAt - startedAt);
}

type LatestTurnTiming = Pick<OrchestrationLatestTurn, "turnId" | "startedAt" | "completedAt">;
type SessionActivityState = Pick<ThreadSession, "orchestrationStatus" | "activeTurnId">;

export function isLatestTurnSettled(
  latestTurn: LatestTurnTiming | null,
  session: SessionActivityState | null,
): boolean {
  if (!latestTurn?.startedAt) return false;
  if (!latestTurn.completedAt) return false;
  if (!session) return true;
  if (session.orchestrationStatus === "running") return false;
  return true;
}

/** The plan follow-up prompt is actionable only after work has settled in plan mode. */
export function isPlanFollowUpReady(input: {
  readonly interactionMode: string;
  readonly latestTurnSettled: boolean;
  readonly hasPendingUserInput: boolean;
  readonly hasActionableProposedPlan: boolean;
}): boolean {
  return (
    input.interactionMode === "plan" &&
    input.latestTurnSettled &&
    !input.hasPendingUserInput &&
    input.hasActionableProposedPlan
  );
}

export function deriveActiveWorkStartedAt(
  latestTurn: LatestTurnTiming | null,
  session: SessionActivityState | null,
  sendStartedAt: string | null,
): string | null {
  const runningTurnId =
    session?.orchestrationStatus === "running" ? (session.activeTurnId ?? null) : null;
  if (runningTurnId !== null) {
    if (latestTurn?.turnId === runningTurnId) {
      return latestTurn.startedAt ?? sendStartedAt;
    }
    return sendStartedAt;
  }
  if (!isLatestTurnSettled(latestTurn, session)) {
    return latestTurn?.startedAt ?? sendStartedAt;
  }
  return sendStartedAt;
}

function requestKindFromRequestType(requestType: unknown): PendingApproval["requestKind"] | null {
  switch (requestType) {
    case "command_execution_approval":
    case "exec_command_approval":
    case "dynamic_tool_call":
      return "command";
    case "file_read_approval":
      return "file-read";
    case "file_change_approval":
    case "apply_patch_approval":
      return "file-change";
    default:
      return null;
  }
}

function requestIdFromPayload(
  payload: ActivityPayloadView<RequestActivityPayload>,
): ApprovalRequestId | null {
  return payload.requestId !== undefined ? ApprovalRequestId.make(payload.requestId) : null;
}

function requestKindFromPayload(
  payload: ActivityPayloadView<ApprovalActivityPayload>,
): PendingApproval["requestKind"] | null {
  if (
    payload.requestKind === "command" ||
    payload.requestKind === "file-read" ||
    payload.requestKind === "file-change"
  ) {
    return payload.requestKind;
  }
  return requestKindFromRequestType(payload.requestType);
}

/**
 * Takes an approval row: the caller's `isApprovalActivity` narrows the kind, so each
 * `activity.kind === "…"` below is checked against `ApprovalActivityKind`.
 */
function updatePendingApprovalState(
  openByRequestId: Map<ApprovalRequestId, PendingApproval>,
  activity: OrchestrationThreadActivity & { readonly kind: ApprovalActivityKind },
) {
  const payload = readApprovalActivityPayload(activity);
  if (payload === undefined) {
    return;
  }

  const requestId = requestIdFromPayload(payload);
  const requestKind = requestKindFromPayload(payload);
  const detail = payload.detail;

  if (activity.kind === "approval.requested" && requestId && requestKind) {
    openByRequestId.set(requestId, {
      requestId,
      requestKind,
      ...(Schema.is(ApprovalResponseIdentity)(payload.approvalIdentity)
        ? { approvalIdentity: payload.approvalIdentity }
        : {}),
      createdAt: activity.createdAt,
      ...(activity.turnId ? { turnId: activity.turnId } : {}),
      ...(detail ? { detail } : {}),
      ...(payload.reason !== undefined ? { reason: payload.reason } : {}),
      ...(payload.acceptForSessionOffered === false ? { acceptForSessionOffered: false } : {}),
      ...(payload.originAppServer !== undefined && payload.originAppTool !== undefined
        ? { originApp: { server: payload.originAppServer, tool: payload.originAppTool } }
        : {}),
    });
    return;
  }

  const current = requestId ? openByRequestId.get(requestId) : undefined;
  if (!requestId || !current) return;
  const outcome = requestOutcome(
    { identity: current.approvalIdentity, responseAttemptId: current.responseAttemptId },
    activity.kind,
    payload,
    payload.approvalIdentity,
  );
  if (outcome === "settled") openByRequestId.delete(requestId);
  else if (outcome !== null) openByRequestId.set(requestId, { ...current, ...outcome });
}

function pendingApprovalsFromState(
  openByRequestId: ReadonlyMap<ApprovalRequestId, PendingApproval>,
): PendingApproval[] {
  return [...openByRequestId.values()].toSorted((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
}

export function derivePendingApprovals(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): PendingApproval[] {
  const openByRequestId = new Map<ApprovalRequestId, PendingApproval>();
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);

  for (const activity of ordered) {
    if (isApprovalActivity(activity)) updatePendingApprovalState(openByRequestId, activity);
  }

  return pendingApprovalsFromState(openByRequestId);
}

export function derivePendingUserInputs(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): PendingUserInput[] {
  const openByRequestId = new Map<ApprovalRequestId, PendingUserInput>();
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);

  for (const activity of ordered) {
    if (isUserInputActivity(activity)) updatePendingUserInputState(openByRequestId, activity);
  }

  return pendingUserInputsFromState(openByRequestId);
}

/** Takes a question row; kinds are checked against `UserInputActivityKind`, as above. */
function updatePendingUserInputState(
  openByRequestId: Map<ApprovalRequestId, PendingUserInput>,
  activity: OrchestrationThreadActivity & { readonly kind: UserInputActivityKind },
) {
  const payload = readUserInputActivityPayload(activity);
  if (payload === undefined) {
    return;
  }

  const requestId = requestIdFromPayload(payload);
  const detail = payload.detail;

  if (activity.kind === "user-input.requested" && requestId) {
    const questions = parseUserInputQuestions(payload);
    if (!questions) {
      return;
    }
    openByRequestId.set(requestId, {
      requestId,
      ...(Schema.is(ApprovalResponseIdentity)(payload.userInputIdentity)
        ? { userInputIdentity: payload.userInputIdentity }
        : {}),
      createdAt: activity.createdAt,
      ...(activity.turnId ? { turnId: activity.turnId } : {}),
      ...(payload.nonBlocking === true ? { nonBlocking: true } : {}),
      ...(payload.nonBlocking === true && payload.itemId !== undefined
        ? { itemId: payload.itemId }
        : {}),
      questions,
    });
    return;
  }

  const current = requestId ? openByRequestId.get(requestId) : undefined;
  if (!requestId || !current) return;
  const outcome = requestOutcome(
    { identity: current.userInputIdentity, responseAttemptId: current.responseAttemptId },
    activity.kind,
    payload,
    payload.userInputIdentity,
  );
  if (outcome === "settled") openByRequestId.delete(requestId);
  else if (outcome !== null) openByRequestId.set(requestId, { ...current, ...outcome });
}
function pendingUserInputsFromState(
  openByRequestId: ReadonlyMap<ApprovalRequestId, PendingUserInput>,
): PendingUserInput[] {
  return [...openByRequestId.values()].toSorted((left, right) =>
    left.createdAt.localeCompare(right.createdAt),
  );
}

function toActivePlanState(activity: OrchestrationThreadActivity | null): ActivePlanState | null {
  if (!activity) {
    return null;
  }
  const payload = readTurnPlanActivityPayload(activity);
  const rawPlan = payload?.plan;
  if (rawPlan === undefined) {
    return null;
  }
  const steps = rawPlan
    .map((entry) => {
      if (!entry || typeof entry !== "object") return null;
      const record = entry as Record<string, unknown>;
      if (typeof record.step !== "string") {
        return null;
      }
      const status =
        record.status === "completed" || record.status === "inProgress" ? record.status : "pending";
      return {
        step: record.step,
        status,
      };
    })
    .filter(
      (
        step,
      ): step is {
        step: string;
        status: "pending" | "inProgress" | "completed";
      } => step !== null,
    );
  if (steps.length === 0) {
    return null;
  }
  return {
    createdAt: activity.createdAt,
    turnId: activity.turnId,
    ...(payload && "explanation" in payload
      ? { explanation: payload.explanation as string | null }
      : {}),
    steps,
  };
}

export function deriveActivePlanState(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
): ActivePlanState | null {
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);
  let latestPlanActivity: OrchestrationThreadActivity | null = null;
  let latestPlanActivityForTurn: OrchestrationThreadActivity | null = null;

  for (const activity of ordered) {
    if (activity.kind !== TURN_PLAN_UPDATED_KIND) {
      continue;
    }
    latestPlanActivity = activity;
    if (latestTurnId && activity.turnId === latestTurnId) {
      latestPlanActivityForTurn = activity;
    }
  }

  // Prefer plan from the current turn; fall back to the most recent plan from any turn
  // so that TodoWrite tasks persist across follow-up messages.
  return toActivePlanState(latestPlanActivityForTurn ?? latestPlanActivity);
}

export function findLatestProposedPlan(
  proposedPlans: ReadonlyArray<ProposedPlan>,
  latestTurnId: TurnId | string | null | undefined,
): LatestProposedPlanState | null {
  if (latestTurnId) {
    const matchingTurnPlan = [...proposedPlans]
      .filter((proposedPlan) => proposedPlan.turnId === latestTurnId)
      .toSorted(
        (left, right) =>
          left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id),
      )
      .at(-1);
    if (matchingTurnPlan) {
      return toLatestProposedPlanState(matchingTurnPlan);
    }
  }

  const latestPlan = [...proposedPlans]
    .toSorted(
      (left, right) =>
        left.updatedAt.localeCompare(right.updatedAt) || left.id.localeCompare(right.id),
    )
    .at(-1);
  if (!latestPlan) {
    return null;
  }

  return toLatestProposedPlanState(latestPlan);
}

export function findSidebarProposedPlan(input: {
  threads: ReadonlyArray<Pick<Thread, "id" | "proposedPlans">>;
  latestTurn: Pick<OrchestrationLatestTurn, "turnId" | "sourceProposedPlan"> | null;
  latestTurnSettled: boolean;
  threadId: ThreadId | string | null | undefined;
}): LatestProposedPlanState | null {
  const activeThreadPlans =
    input.threads.find((thread) => thread.id === input.threadId)?.proposedPlans ?? [];

  if (!input.latestTurnSettled) {
    const sourceProposedPlan = input.latestTurn?.sourceProposedPlan;
    if (sourceProposedPlan) {
      const sourcePlan = input.threads
        .find((thread) => thread.id === sourceProposedPlan.threadId)
        ?.proposedPlans.find((plan) => plan.id === sourceProposedPlan.planId);
      if (sourcePlan) {
        return toLatestProposedPlanState(sourcePlan);
      }
    }
  }

  return findLatestProposedPlan(activeThreadPlans, input.latestTurn?.turnId ?? null);
}

export function hasActionableProposedPlan(
  proposedPlan: LatestProposedPlanState | Pick<ProposedPlan, "implementedAt"> | null,
): boolean {
  return proposedPlan !== null && proposedPlan.implementedAt === null;
}

/**
 * Kinds the per-row work-log and plan checks compare against, typed once here: a call per check
 * (`hasActivityKind`) costs more than the comparison itself on a phone's interpreter, and these
 * run for every activity of a thread.
 */
const TOOL_STARTED_KIND = "tool.started" satisfies ThreadActivityKind;
const TASK_STARTED_KIND = "task.started" satisfies ThreadActivityKind;
const TASK_PROGRESS_KIND = "task.progress" satisfies ThreadActivityKind;
const TASK_UPDATED_KIND = "task.updated" satisfies ThreadActivityKind;
const TURN_PLAN_UPDATED_KIND = "turn.plan.updated" satisfies ThreadActivityKind;

export function deriveWorkLogEntries(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | undefined,
  options?: { readonly agentTimeline?: boolean },
): WorkLogEntry[] {
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);
  // `tool.started` never becomes a row of its own, but it carries the only
  // authoritative start time for a tool call. Index it first so the surviving
  // lifecycle entries can report how long their call actually took.
  const startedAtByToolCallId = collectToolStartTimestamps(ordered);
  const firstSequenceByToolId = new Map<string, number>();
  if (options?.agentTimeline)
    for (const activity of ordered) {
      const id = extractToolCallId(asRecord(activity.payload));
      if (id && activity.sequence !== undefined && !firstSequenceByToolId.has(id))
        firstSequenceByToolId.set(id, activity.sequence);
    }
  const entries: DerivedWorkLogEntry[] = [];
  for (const activity of ordered) {
    const visibleActivity =
      options?.agentTimeline && activity.kind === TOOL_STARTED_KIND
        ? { ...activity, kind: "tool.updated" }
        : activity;
    if (shouldIncludeActivityInWorkLog(visibleActivity, latestTurnId, options?.agentTimeline)) {
      // The agent timeline rewrites its entries (`sequence`), so it gets its own.
      const entry = options?.agentTimeline
        ? toDerivedWorkLogEntry(visibleActivity, startedAtByToolCallId)
        : cachedDerivedWorkLogEntry(activity, startedAtByToolCallId);
      const sequence =
        (entry.toolCallId ? firstSequenceByToolId.get(entry.toolCallId) : undefined) ??
        activity.sequence;
      if (options?.agentTimeline && sequence !== undefined) entry.sequence = sequence;
      entries.push(entry);
    }
  }
  if (options?.agentTimeline) {
    const byCall = new Map<string, number>();
    const merged: DerivedWorkLogEntry[] = [];
    for (const entry of entries) {
      const key = entry.toolCallId ? `${entry.turnId ?? ""}:${entry.toolCallId}` : null;
      const index = key ? byCall.get(key) : undefined;
      if (index !== undefined) {
        const previous = merged[index]!;
        if (!previous.completed || entry.completed)
          merged[index] = { ...mergeDerivedWorkLogEntries(previous, entry), id: previous.id };
      } else {
        if (key) byCall.set(key, merged.length);
        merged.push(entry);
      }
    }
    return toWorkLogEntries(merged);
  }
  return toWorkLogEntries(entries);
}

function collectToolStartTimestamps(
  ordered: ReadonlyArray<OrchestrationThreadActivity>,
): ReadonlyMap<string, string> {
  const startedAtByToolCallId = new Map<string, string>();
  for (const activity of ordered) {
    if (activity.kind !== TOOL_STARTED_KIND) {
      continue;
    }
    const payload =
      activity.payload && typeof activity.payload === "object"
        ? (activity.payload as Record<string, unknown>)
        : null;
    const toolCallId = extractToolCallId(payload);
    // Activities are already ordered, so the first sighting is the earliest.
    if (toolCallId && !startedAtByToolCallId.has(toolCallId)) {
      startedAtByToolCallId.set(toolCallId, activity.createdAt);
    }
  }
  return startedAtByToolCallId;
}

/**
 * Quiet-timeline guarantee: the work log carries the parent's narrative plus
 * at most one row per agent-spawn batch. Everything an agent does internally
 * lives in the Agents surface:
 * - timelineBypass rows (Codex children, workflow members) never render here;
 * - tool rows attributed to an owning agent (payload.agentId) are re-homed;
 * - task.progress ticks collapse into one row per batch;
 * - task.updated / tool.progress are fold input only (not narrative).
 * Unattributed rows always stay: over-hiding loses the only terminal signal.
 */
/** A task row's ownership fields, read once per row and passed to the checks below. */
type TaskRowPayload = ActivityPayloadView<TaskRowOwnership> | undefined;

/** An agent (non-background) task row: it has a task id and is not background work. */
function isAgentTaskRow(task: TaskRowPayload): boolean {
  return task?.taskId !== undefined && !isBackgroundTaskActivity(task);
}

/** Agent-stamped task lifecycle rows: exempt from the latest-turn filter so a
 * batch's CTA anchor and cross-turn completions survive turn settlement. */
function isAgentTaskLifecycleActivity(
  activity: OrchestrationThreadActivity,
  task: TaskRowPayload,
): boolean {
  return activity.kind !== TASK_UPDATED_KIND && isAgentTaskRow(task);
}

function isAgentInternalActivity(
  activity: OrchestrationThreadActivity,
  task: TaskRowPayload,
): boolean {
  if (activity.kind.startsWith("background-work.")) return true;
  // Task rows classify by the server stamp: a subagent's own background
  // shell (agentId + "background") is agent-internal, but a nested AGENT
  // (agentId + "agent") stays visible so its rows can anchor a spawn CTA.
  // Bypassed agent lifecycle rows also pass — collapse folds every such
  // row into its batch's single CTA row, which is how Codex children
  // (whose rows are ALL bypassed) get an anchor at the spawn point.
  if (task !== undefined) {
    const ownedByAgent = task.agentId !== undefined && task.agentId.trim().length > 0;
    if (ownedByAgent || task.timelineBypass === true) {
      return activity.kind === TASK_UPDATED_KIND || !isAgentTaskRow(task);
    }
    return false;
  }
  const payload = asRecord(activity.payload);
  if (!payload) {
    return false;
  }
  if (payload.timelineBypass === true) {
    return true;
  }
  // Non-task rows (attributed tool activity) owned by an agent are internal.
  return typeof payload.agentId === "string" && payload.agentId.trim().length > 0;
}

/**
 * Kind lists the work-log filter checks on every row, typed against `ThreadActivityKind`. One
 * scan of a short list instead of a call per kind: this runs for every activity of a thread.
 */
const WORK_LOG_FOLD_INPUT_KINDS: ReadonlyArray<string> = [
  // Status patches and heartbeats are not narrative.
  "task.updated",
  "tool.progress",
] satisfies ReadonlyArray<ThreadActivityKind>;

const WORK_LOG_HIDDEN_KINDS: ReadonlyArray<string> = [
  "tool.started",
  "agent.message",
  "context-window.updated",
  // `FAST_MODE_STATE_ACTIVITY_KIND` (`@ryco/shared/claudeFastMode`), spelled out: importing it
  // here put that module, parser included, on the web boot path.
  "fast-mode.state",
  // `PROMPT_SUGGESTION_ACTIVITY_KIND` (`@ryco/shared/promptSuggestion`): the composer's
  // predicted next prompt, never a timeline row.
  "prompt.suggestion",
  CONTEXT_HANDOFF_ACTIVITY_KIND,
  THREAD_FORKED_ACTIVITY_KIND,
  // A hand-off's sign-in links and codes: shown on its card, never a row of their own.
  "user-action.hint",
] satisfies ReadonlyArray<ThreadActivityKind>;

/** Task rows whose summary a work-log entry shows. */
const WORK_LOG_TASK_SUMMARY_KINDS: ReadonlyArray<string> = [
  "task.started",
  "task.progress",
  "task.completed",
] satisfies ReadonlyArray<ThreadActivityKind>;

const WORK_LOG_COMPLETED_KINDS: ReadonlyArray<string> = [
  "tool.completed",
  "task.completed",
] satisfies ReadonlyArray<ThreadActivityKind>;

const PLAN_BOUNDARY_TOOL_KINDS: ReadonlyArray<string> = [
  "tool.updated",
  "tool.completed",
] satisfies ReadonlyArray<ThreadActivityKind>;

function shouldIncludeActivityInWorkLog(
  activity: OrchestrationThreadActivity,
  latestTurnId: TurnId | undefined,
  agentTimeline = false,
): boolean {
  const task = readTaskRowOwnership(activity);
  if (
    latestTurnId &&
    activity.turnId !== latestTurnId &&
    // Agent task rows carry the true spawn turn and batch by it: a CTA
    // anchored in turn N must survive turn N+1 starting, and Claude
    // background completions arrive under later synthetic turns.
    !isAgentTaskLifecycleActivity(activity, task)
  ) {
    return false;
  }
  if (activity.kind === TASK_STARTED_KIND) {
    // Agent task.started rows are CTA seeds: they carry the true spawn
    // turn, which is the batch key. They collapse into the batch's single
    // CTA row, never render standalone.
    return isAgentTaskRow(task);
  }
  if (WORK_LOG_FOLD_INPUT_KINDS.includes(activity.kind)) {
    return false;
  }
  if (!agentTimeline && isAgentInternalActivity(activity, task)) {
    return false;
  }
  // A deferred steer is not news: the message stays queued and is sent next.
  if (readTurnSteerRejectionActivity(activity)?.reason === "deferred") {
    return false;
  }
  return (
    !WORK_LOG_HIDDEN_KINDS.includes(activity.kind) &&
    !isContextCompactionActivity(activity) &&
    activity.summary !== "Checkpoint captured" &&
    !isPlanBoundaryToolActivity(activity)
  );
}

function toWorkLogEntries(entries: ReadonlyArray<DerivedWorkLogEntry>): WorkLogEntry[] {
  return collapseDerivedWorkLogEntries(entries).map((derived) => {
    let entry = publicEntryByDerived.get(derived);
    if (entry === undefined) {
      const { activityKind: _activityKind, collapseKey: _collapseKey, ...rest } = derived;
      entry = rest;
      publicEntryByDerived.set(derived, entry);
    }
    return entry;
  });
}

function isPlanBoundaryToolActivity(activity: OrchestrationThreadActivity): boolean {
  if (!PLAN_BOUNDARY_TOOL_KINDS.includes(activity.kind)) {
    return false;
  }
  return readToolActivityPayload(activity)?.detail?.startsWith("ExitPlanMode:") === true;
}

/** Activity kind the server uses for one upserted reasoning block. */
const REASONING_ACTIVITY_KIND = "reasoning" satisfies ThreadActivityKind;

/**
 * A reasoning block (Claude thinking, Codex summary, ACP thought): `output`
 * carries its text (a short tail while it streams, the full text once it
 * closes) and `detail` the provider's headline when it has one.
 */
function toReasoningWorkLogEntry(
  activity: OrchestrationThreadActivity,
  payload: Record<string, unknown> | null,
): DerivedWorkLogEntry {
  const headline = asTrimmedString(payload?.headline);
  const completedAt = asTrimmedString(payload?.completedAt);
  const entry: DerivedWorkLogEntry = {
    id: activity.id,
    createdAt: activity.createdAt,
    label: headline ?? "Reasoning",
    tone: "thinking",
    activityKind: activity.kind,
    itemType: "reasoning",
    startedAt: asTrimmedString(payload?.startedAt) ?? activity.createdAt,
    lastActivityAt: completedAt ?? asTrimmedString(payload?.updatedAt) ?? activity.createdAt,
  };
  const text = typeof payload?.text === "string" ? payload.text.trim() : "";
  if (text.length > 0) {
    entry.output = text;
  }
  if (headline) {
    entry.detail = headline;
  }
  if (payload?.streaming === false || completedAt) {
    entry.completed = true;
  }
  if (activity.turnId !== null) {
    entry.turnId = activity.turnId;
  }
  return entry;
}

const derivedEntryByActivity = new WeakMap<OrchestrationThreadActivity, DerivedWorkLogEntry>();

/**
 * An activity's work-log entry, read from its payload once instead of on every event of its
 * thread. Stored activities are immutable, so an entry only changes with its call's start time.
 * Entries are shared between derivations: never write to one.
 */
function cachedDerivedWorkLogEntry(
  activity: OrchestrationThreadActivity,
  startedAtByToolCallId: ReadonlyMap<string, string>,
): DerivedWorkLogEntry {
  const cached = derivedEntryByActivity.get(activity);
  if (
    cached !== undefined &&
    (cached.toolCallId === undefined ||
      cached.startedAt === startedAtByToolCallId.get(cached.toolCallId))
  ) {
    return cached;
  }
  const entry = toDerivedWorkLogEntry(activity, startedAtByToolCallId);
  derivedEntryByActivity.set(activity, entry);
  return entry;
}

/** The entry without its internal fields: one object per derived entry, so its row keeps it. */
const publicEntryByDerived = new WeakMap<DerivedWorkLogEntry, WorkLogEntry>();

function toDerivedWorkLogEntry(
  activity: OrchestrationThreadActivity,
  startedAtByToolCallId: ReadonlyMap<string, string>,
): DerivedWorkLogEntry {
  const payload =
    activity.payload && typeof activity.payload === "object"
      ? (activity.payload as Record<string, unknown>)
      : null;
  if (activity.kind === REASONING_ACTIVITY_KIND) {
    return toReasoningWorkLogEntry(activity, payload);
  }
  const integration = activityIntegrationOf(activity);
  if (integration !== null) {
    return {
      id: activity.id,
      createdAt: activity.createdAt,
      label: activity.summary,
      tone: "info",
      completed: true,
      activityKind: activity.kind,
      integration,
    };
  }
  const commandPreview = extractToolCommand(payload);
  const changedFiles = extractChangedFiles(payload);
  const changedFileStats = extractChangedFileStats(payload);
  const title = extractToolTitle(payload);
  const isTaskActivity = WORK_LOG_TASK_SUMMARY_KINDS.includes(activity.kind);
  const taskSummary =
    isTaskActivity && typeof payload?.summary === "string" && payload.summary.length > 0
      ? payload.summary
      : null;
  const taskDetailAsLabel =
    isTaskActivity &&
    !taskSummary &&
    typeof payload?.detail === "string" &&
    payload.detail.length > 0
      ? payload.detail
      : null;
  const taskLabel = taskSummary || taskDetailAsLabel;
  const detail = isTaskActivity
    ? !taskDetailAsLabel &&
      payload &&
      typeof payload.detail === "string" &&
      payload.detail.length > 0
      ? stripTrailingExitCode(payload.detail).output
      : null
    : extractToolDetail(payload, title ?? activity.summary);
  const toolCallId = isTaskActivity ? null : extractToolCallId(payload);
  const entry: DerivedWorkLogEntry = {
    id: activity.id,
    createdAt: activity.createdAt,
    label: taskLabel || activity.summary,
    tone:
      activity.kind === TASK_PROGRESS_KIND
        ? "thinking"
        : activity.tone === "approval"
          ? "info"
          : activity.tone,
    activityKind: activity.kind,
  };
  const itemType = extractWorkLogItemType(payload);
  const requestKind = extractWorkLogRequestKind(payload);
  const fullOutput = extractToolFullOutput(payload);
  const exitCode = extractToolExitCode(payload);
  if (detail) {
    entry.detail = detail;
  }
  if (commandPreview.command) {
    entry.command = commandPreview.command;
  }
  if (commandPreview.rawCommand) {
    entry.rawCommand = commandPreview.rawCommand;
  }
  if (changedFiles.length > 0) {
    entry.changedFiles = changedFiles;
  }
  if (changedFileStats.length > 0) {
    entry.changedFileStats = changedFileStats;
  }
  if (title) {
    entry.toolTitle = title;
  }
  if (itemType) {
    entry.itemType = itemType;
  }
  if (requestKind) {
    entry.requestKind = requestKind;
  }
  const deviceTool = activity.kind.startsWith("tool.") ? extractDeviceToolIdentity(payload) : null;
  if (deviceTool) {
    entry.deviceTool = deviceTool;
  }
  const computerTool = activity.kind.startsWith("tool.")
    ? extractToolIdentity(payload, "computer")
    : null;
  if (computerTool) {
    entry.computerTool = computerTool;
  }
  if (toolCallId) {
    entry.toolCallId = toolCallId;
    const startedAt = startedAtByToolCallId.get(toolCallId);
    if (startedAt) {
      entry.startedAt = startedAt;
    }
  }
  // An image that could not be made leaves no exit code, only its status.
  if (itemType === "image_view" && payload?.status === "failed") {
    entry.tone = "error";
  }
  entry.lastActivityAt = activity.createdAt;
  if (fullOutput) {
    entry.output = fullOutput;
  }
  if (activity.payloadPreview !== undefined) {
    entry.outputPreviewActivityId = activity.id;
    entry.outputPreviewBytes = activity.payloadPreview.fullBytes;
  }
  if (exitCode !== null) {
    entry.exitCode = exitCode;
  }
  if (activity.turnId !== null) {
    entry.turnId = activity.turnId;
  }
  if (WORK_LOG_COMPLETED_KINDS.includes(activity.kind)) {
    entry.completed = true;
  }
  if (activity.kind.startsWith("approval.")) {
    entry.approvalLifecycle = true;
    if (typeof payload?.requestId === "string") {
      entry.approval = {
        requestId: payload.requestId,
        ...(typeof payload.decision === "string" ? { decision: payload.decision } : {}),
        ...(typeof payload.toolCallId === "string" ? { toolCallId: payload.toolCallId } : {}),
      };
    }
  }
  if (activity.kind === "usage-limit.resumed" && typeof payload?.resetAt === "string") {
    entry.resumedAfterLimitAt = payload.resetAt;
  }
  if (isTaskActivity && typeof payload?.taskId === "string" && payload.taskId.length > 0) {
    entry.taskId = payload.taskId;
  }
  if (isTaskActivity && typeof payload?.role === "string" && payload.role.length > 0) {
    entry.agentRole = payload.role;
  }
  if (
    isTaskActivity &&
    (payload?.taskType === "local_workflow" ||
      (typeof payload?.workflowName === "string" && payload.workflowName.length > 0))
  ) {
    entry.isWorkflowCoordinator = true;
  }
  if (isTaskActivity && payload && isBackgroundTaskActivity(payload)) {
    entry.isBackgroundTask = true;
  }
  const collapseKey = deriveToolLifecycleCollapseKey(entry);
  if (collapseKey) {
    entry.collapseKey = collapseKey;
  }
  return entry;
}

/**
 * Spawn-group key for a subagent lifecycle row. Workflow members and their
 * coordinator share the coordinator's group; direct spawns batch per turn.
 * One CTA row per group: "Kicked off N subagents".
 */
function agentSpawnGroupKey(entry: DerivedWorkLogEntry): string {
  const taskId = entry.taskId ?? "";
  const workflowSlot = taskId.indexOf(":wf:");
  if (workflowSlot !== -1) {
    return `wf:${taskId.slice(0, workflowSlot)}`;
  }
  if (entry.agentSpawn?.workflowId) {
    return `wf:${entry.agentSpawn.workflowId}`;
  }
  if (entry.isWorkflowCoordinator) {
    return `wf:${taskId}`;
  }
  // No turn id means no batch signal: the caller joins it to the fleet still
  // in flight, or starts a per-task group. Adapters stamp spawn turns (Codex
  // spawnTurnId, Claude launch turn), so this path covers older history.
  return entry.turnId ? `direct:${entry.turnId}` : `direct:task:${taskId}`;
}

function collapseDerivedWorkLogEntries(
  entries: ReadonlyArray<DerivedWorkLogEntry>,
): DerivedWorkLogEntry[] {
  const collapsed: DerivedWorkLogEntry[] = [];
  // Subagent rows collapse by spawn group, not adjacency: a workflow run (or
  // a turn's batch of direct spawns) is ONE narrative event in the chat — a
  // CTA row that opens the Agents panel — no matter how many agents it
  // contains or how their progress rows interleave (quiet-timeline
  // guarantee).
  const spawnRowIndex = new Map<string, number>();
  // Batch membership is decided once, at the FIRST row seen for a taskId.
  // Claude background subagents settle between turns, so their completion
  // rows carry fresh synthetic turn ids (or none) — keying each row by its
  // own turn would splinter one batch into a stream of "Kicked off N
  // subagents" rows.
  const groupKeyByTaskId = new Map<string, string>();
  // Unsettled members per direct-spawn group, newest group last. A turn-less
  // spawn joins the newest group still in flight: it belongs to the running
  // fleet, and one row per agent turns the chat into a wall of "Kicked off 1
  // subagent". Settled fleets never absorb later spawns, so no single CTA
  // accumulates every agent the thread ever ran.
  const liveDirectMembersByGroup = new Map<string, Set<string>>();
  // A tool call's open row by its call id. Calls a provider runs in parallel
  // interleave their lifecycle events, so a call's next event is not always
  // next to its row; without this each would leave a stuck "running" copy.
  const openToolRowIndex = new Map<string, number>();
  const trackToolRow = (index: number) => {
    const row = collapsed[index]!;
    if (!row.collapseKey?.startsWith("tool:")) return;
    if (row.activityKind === "tool.updated") openToolRowIndex.set(row.collapseKey, index);
    else openToolRowIndex.delete(row.collapseKey);
  };
  for (const entry of entries) {
    const isTaskRow =
      entry.taskId !== undefined &&
      !entry.isBackgroundTask &&
      (entry.activityKind === "task.started" ||
        entry.activityKind === "task.progress" ||
        entry.activityKind === "task.completed");
    if (isTaskRow && entry.taskId !== undefined) {
      const rememberedKey = groupKeyByTaskId.get(entry.taskId);
      let groupKey = rememberedKey ?? agentSpawnGroupKey(entry);
      if (rememberedKey === undefined) {
        // A completion for an agent never seen starting is no evidence it
        // belonged to the running fleet.
        if (groupKey.startsWith("direct:task:") && entry.activityKind !== "task.completed") {
          groupKey = newestLiveGroupKey(liveDirectMembersByGroup) ?? groupKey;
        }
        groupKeyByTaskId.set(entry.taskId, groupKey);
      }
      if (groupKey.startsWith("direct:")) {
        let liveMembers = liveDirectMembersByGroup.get(groupKey);
        if (!liveMembers) {
          liveMembers = new Set();
          liveDirectMembersByGroup.set(groupKey, liveMembers);
        }
        if (entry.activityKind === "task.completed") liveMembers.delete(entry.taskId);
        else if (rememberedKey === undefined) liveMembers.add(entry.taskId);
      }
      const workflowId = groupKey.startsWith("wf:") ? groupKey.slice(3) : null;
      const existingIndex = spawnRowIndex.get(groupKey);
      if (existingIndex !== undefined) {
        const existing = collapsed[existingIndex]!;
        const agentTaskIds = existing.agentSpawn?.agentTaskIds.includes(entry.taskId)
          ? existing.agentSpawn.agentTaskIds
          : [...(existing.agentSpawn?.agentTaskIds ?? []), entry.taskId];
        collapsed[existingIndex] = {
          ...mergeDerivedWorkLogEntries(existing, entry),
          // The CTA row keeps the group's ANCHOR identity, not the last
          // agent's: id/createdAt/turnId stay pinned to the spawn point so
          // the row renders where the run launched instead of drifting to
          // the newest progress tick, and the stable id keeps React
          // state/virtualization sane. turnId pins unconditionally — a
          // turn-less anchor must stay turn-less instead of adopting a
          // later completion's synthetic turn and joining its fold group.
          id: existing.id,
          createdAt: existing.createdAt,
          turnId: existing.turnId ?? null,
          ...(existing.taskId !== undefined ? { taskId: existing.taskId } : {}),
          label: existing.label,
          agentSpawn: { workflowId, agentTaskIds },
        };
        continue;
      }
      spawnRowIndex.set(groupKey, collapsed.length);
      collapsed.push({
        ...entry,
        agentSpawn: { workflowId, agentTaskIds: [entry.taskId] },
      });
      continue;
    }
    const openIndex =
      entry.collapseKey !== undefined ? openToolRowIndex.get(entry.collapseKey) : undefined;
    const targetIndex =
      openIndex !== undefined && shouldCollapseToolLifecycleEntries(collapsed[openIndex]!, entry)
        ? openIndex
        : collapsed.length > 0 && shouldCollapseToolLifecycleEntries(collapsed.at(-1)!, entry)
          ? collapsed.length - 1
          : undefined;
    if (targetIndex !== undefined) {
      const target = collapsed[targetIndex]!;
      // One tool call is one row from its first lifecycle event on: it keeps
      // that event's id and position while updates stream in and when it
      // settles. Adopting each update's id re-keyed the row on every event
      // (a remount, lost expansion state, a ghost row in the live chapter)
      // and its completion time could move it past steps started meanwhile.
      collapsed[targetIndex] = {
        ...mergeDerivedWorkLogEntries(target, entry),
        id: target.id,
        createdAt: target.createdAt,
      };
      trackToolRow(targetIndex);
      continue;
    }
    collapsed.push(entry);
    trackToolRow(collapsed.length - 1);
  }
  return collapsed;
}

function newestLiveGroupKey(liveMembersByGroup: ReadonlyMap<string, ReadonlySet<string>>) {
  let newest: string | undefined;
  for (const [groupKey, liveMembers] of liveMembersByGroup) {
    if (liveMembers.size > 0) newest = groupKey;
  }
  return newest;
}

function shouldCollapseToolLifecycleEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): boolean {
  if (previous.activityKind !== "tool.updated" && previous.activityKind !== "tool.completed") {
    return false;
  }
  if (next.activityKind !== "tool.updated" && next.activityKind !== "tool.completed") {
    return false;
  }
  if (previous.activityKind === "tool.completed") {
    return false;
  }
  if (previous.collapseKey !== undefined && previous.collapseKey === next.collapseKey) {
    return true;
  }
  return (
    previous.toolCallId !== undefined &&
    next.toolCallId === undefined &&
    previous.itemType === next.itemType &&
    normalizeCompactToolLabel(previous.toolTitle ?? previous.label) ===
      normalizeCompactToolLabel(next.toolTitle ?? next.label)
  );
}

function mergeDerivedWorkLogEntries(
  previous: DerivedWorkLogEntry,
  next: DerivedWorkLogEntry,
): DerivedWorkLogEntry {
  const changedFiles = mergeChangedFiles(previous.changedFiles, next.changedFiles);
  const changedFileStats = mergeChangedFileStats(previous.changedFileStats, next.changedFileStats);
  const detail = next.detail ?? previous.detail;
  const command = next.command ?? previous.command;
  const rawCommand = next.rawCommand ?? previous.rawCommand;
  const toolTitle = next.toolTitle ?? previous.toolTitle;
  // A later event may name the tool without its arguments (or not at all): keep the fuller one.
  const deviceTool =
    next.deviceTool && (next.deviceTool.input || !previous.deviceTool?.input)
      ? next.deviceTool
      : (previous.deviceTool ?? next.deviceTool);
  const computerTool =
    next.computerTool && (next.computerTool.input || !previous.computerTool?.input)
      ? next.computerTool
      : (previous.computerTool ?? next.computerTool);
  const itemType = next.itemType ?? previous.itemType;
  const requestKind = next.requestKind ?? previous.requestKind;
  const collapseKey = next.collapseKey ?? previous.collapseKey;
  const toolCallId = next.toolCallId ?? previous.toolCallId;
  const output = next.output ?? previous.output;
  // The preview marker follows the output it describes: a later full output clears it.
  const previewSource = next.output ? next : previous.outputPreviewActivityId ? previous : next;
  const outputPreviewActivityId = previewSource.outputPreviewActivityId;
  const outputPreviewBytes = previewSource.outputPreviewBytes;
  const exitCode = next.exitCode ?? previous.exitCode;
  // `previous` is the earlier lifecycle event, so its own timestamp stands in as
  // the start when no `tool.started` was recorded for this call.
  const startedAt = previous.startedAt ?? next.startedAt ?? previous.createdAt;
  const lastActivityAt = next.lastActivityAt ?? next.createdAt;
  const merged: DerivedWorkLogEntry = {
    ...previous,
    ...next,
    startedAt,
    lastActivityAt,
    ...(detail ? { detail } : {}),
    ...(command ? { command } : {}),
    ...(rawCommand ? { rawCommand } : {}),
    ...(changedFiles.length > 0 ? { changedFiles } : {}),
    ...(changedFileStats.length > 0 ? { changedFileStats } : {}),
    ...(toolTitle ? { toolTitle } : {}),
    ...(deviceTool ? { deviceTool } : {}),
    ...(computerTool ? { computerTool } : {}),
    ...(itemType ? { itemType } : {}),
    ...(requestKind ? { requestKind } : {}),
    ...(collapseKey ? { collapseKey } : {}),
    ...(toolCallId ? { toolCallId } : {}),
    ...(output ? { output } : {}),
    ...(exitCode !== undefined ? { exitCode } : {}),
  };
  if (outputPreviewActivityId) merged.outputPreviewActivityId = outputPreviewActivityId;
  else delete merged.outputPreviewActivityId;
  if (outputPreviewActivityId && outputPreviewBytes !== undefined) {
    merged.outputPreviewBytes = outputPreviewBytes;
  } else delete merged.outputPreviewBytes;
  return merged;
}

function mergeChangedFiles(
  previous: ReadonlyArray<string> | undefined,
  next: ReadonlyArray<string> | undefined,
): string[] {
  const merged = [...(previous ?? []), ...(next ?? [])];
  if (merged.length === 0) {
    return [];
  }
  return [...new Set(merged)];
}

function mergeChangedFileStats(
  previous: ReadonlyArray<TurnDiffFileChange> | undefined,
  next: ReadonlyArray<TurnDiffFileChange> | undefined,
): TurnDiffFileChange[] {
  const byPath = new Map<string, TurnDiffFileChange>();
  for (const entry of [...(previous ?? []), ...(next ?? [])]) {
    const existing = byPath.get(entry.path);
    byPath.set(entry.path, {
      path: entry.path,
      kind: entry.kind ?? existing?.kind,
      additions: entry.additions ?? existing?.additions,
      deletions: entry.deletions ?? existing?.deletions,
    });
  }
  return Array.from(byPath.values());
}

function deriveToolLifecycleCollapseKey(entry: DerivedWorkLogEntry): string | undefined {
  // Subagent lifecycle rows collapse by agent identity: one row per agent,
  // progress ticks fold into it, the terminal row wins the label.
  if (
    entry.taskId &&
    (entry.activityKind === "task.progress" || entry.activityKind === "task.completed")
  ) {
    return `task${entry.taskId}`;
  }
  if (entry.activityKind !== "tool.updated" && entry.activityKind !== "tool.completed") {
    return undefined;
  }
  if (entry.toolCallId) {
    return `tool:${entry.toolCallId}`;
  }
  const normalizedLabel = normalizeCompactToolLabel(entry.toolTitle ?? entry.label);
  const detail = entry.detail?.trim() ?? "";
  const itemType = entry.itemType ?? "";
  if (normalizedLabel.length === 0 && detail.length === 0 && itemType.length === 0) {
    return undefined;
  }
  return [itemType, normalizedLabel, detail].join("\u001f");
}

function normalizeCompactToolLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

function toLatestProposedPlanState(proposedPlan: ProposedPlan): LatestProposedPlanState {
  return {
    id: proposedPlan.id,
    createdAt: proposedPlan.createdAt,
    updatedAt: proposedPlan.updatedAt,
    turnId: proposedPlan.turnId,
    planMarkdown: proposedPlan.planMarkdown,
    implementedAt: proposedPlan.implementedAt,
    implementationThreadId: proposedPlan.implementationThreadId,
  };
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" ? (value as Record<string, unknown>) : null;
}

function asTrimmedString(value: unknown): string | null {
  if (typeof value !== "string") {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function asNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function trimMatchingOuterQuotes(value: string): string {
  const trimmed = value.trim();
  if (
    (trimmed.startsWith("'") && trimmed.endsWith("'")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    const unquoted = trimmed.slice(1, -1).trim();
    return unquoted.length > 0 ? unquoted : trimmed;
  }
  return trimmed;
}

function executableBasename(value: string): string | null {
  const trimmed = trimMatchingOuterQuotes(value);
  if (trimmed.length === 0) {
    return null;
  }
  const normalized = trimmed.replace(/\\/g, "/");
  const segments = normalized.split("/");
  const last = segments.at(-1)?.trim() ?? "";
  return last.length > 0 ? last.toLowerCase() : null;
}

function splitExecutableAndRest(value: string): { executable: string; rest: string } | null {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    return null;
  }

  if (trimmed.startsWith('"') || trimmed.startsWith("'")) {
    const quote = trimmed.charAt(0);
    const closeIndex = trimmed.indexOf(quote, 1);
    if (closeIndex <= 0) {
      return null;
    }
    return {
      executable: trimmed.slice(0, closeIndex + 1),
      rest: trimmed.slice(closeIndex + 1).trim(),
    };
  }

  const firstWhitespace = trimmed.search(/\s/);
  if (firstWhitespace < 0) {
    return {
      executable: trimmed,
      rest: "",
    };
  }

  return {
    executable: trimmed.slice(0, firstWhitespace),
    rest: trimmed.slice(firstWhitespace).trim(),
  };
}

const SHELL_WRAPPER_SPECS = [
  {
    executables: ["pwsh", "pwsh.exe", "powershell", "powershell.exe"],
    wrapperFlagPattern: /(?:^|\s)-command\s+/i,
  },
  {
    executables: ["cmd", "cmd.exe"],
    wrapperFlagPattern: /(?:^|\s)\/c\s+/i,
  },
  {
    executables: ["bash", "sh", "zsh"],
    wrapperFlagPattern: /(?:^|\s)-(?:l)?c\s+/i,
  },
] as const;

function findShellWrapperSpec(shell: string) {
  return SHELL_WRAPPER_SPECS.find((spec) =>
    (spec.executables as ReadonlyArray<string>).includes(shell),
  );
}

function unwrapCommandRemainder(value: string, wrapperFlagPattern: RegExp): string | null {
  const match = wrapperFlagPattern.exec(value);
  if (!match) {
    return null;
  }

  const command = value.slice(match.index + match[0].length).trim();
  if (command.length === 0) {
    return null;
  }

  const unwrapped = trimMatchingOuterQuotes(command);
  return unwrapped.length > 0 ? unwrapped : null;
}

function unwrapKnownShellCommandWrapper(value: string): string {
  const split = splitExecutableAndRest(value);
  if (!split || split.rest.length === 0) {
    return value;
  }

  const shell = executableBasename(split.executable);
  if (!shell) {
    return value;
  }

  const spec = findShellWrapperSpec(shell);
  if (!spec) {
    return value;
  }

  return unwrapCommandRemainder(split.rest, spec.wrapperFlagPattern) ?? value;
}

function formatCommandArrayPart(value: string): string {
  return /[\s"'`]/.test(value) ? `"${value.replace(/"/g, '\\"')}"` : value;
}

function formatCommandValue(value: unknown): string | null {
  const direct = asTrimmedString(value);
  if (direct) {
    return direct;
  }
  if (!Array.isArray(value)) {
    return null;
  }
  const parts = value
    .map((entry) => asTrimmedString(entry))
    .filter((entry): entry is string => entry !== null);
  if (parts.length === 0) {
    return null;
  }
  return parts.map((part) => formatCommandArrayPart(part)).join(" ");
}

function normalizeCommandValue(value: unknown): string | null {
  const formatted = formatCommandValue(value);
  return formatted ? unwrapKnownShellCommandWrapper(formatted) : null;
}

function toRawToolCommand(value: unknown, normalizedCommand: string | null): string | null {
  const formatted = formatCommandValue(value);
  if (!formatted || normalizedCommand === null) {
    return null;
  }
  return formatted === normalizedCommand ? null : formatted;
}

function extractToolCommand(payload: Record<string, unknown> | null): {
  command: string | null;
  rawCommand: string | null;
} {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const itemResult = asRecord(item?.result);
  const itemInput = asRecord(item?.input);
  const itemType = asTrimmedString(payload?.itemType);
  const detail = asTrimmedString(payload?.detail);
  const candidates: unknown[] = [
    item?.command,
    itemInput?.command,
    itemResult?.command,
    data?.command,
    asRecord(data?.input)?.command,
    asRecord(data?.rawInput)?.command,
    asRecord(asRecord(data?.state)?.input)?.command,
    itemType === "command_execution" && detail ? stripTrailingExitCode(detail).output : null,
  ];

  for (const candidate of candidates) {
    const command = normalizeCommandValue(candidate);
    if (!command) {
      continue;
    }
    return {
      command,
      rawCommand: toRawToolCommand(candidate, command),
    };
  }

  return {
    command: null,
    rawCommand: null,
  };
}

function extractToolTitle(payload: Record<string, unknown> | null): string | null {
  return asTrimmedString(payload?.title);
}

/**
 * A tool call's name, server and arguments when its name mentions a device:
 * Claude's `toolName`/`input`, Codex's MCP `item`, OpenCode's `tool`/`state`,
 * ACP's `rawInput`, else the title (Copilot, OpenCode and ACP name the tool there).
 */
function extractDeviceToolIdentity(
  payload: Record<string, unknown> | null,
): DeviceToolIdentity | null {
  return extractToolIdentity(payload, "device");
}

/** Name, server and arguments of a tool call whose server or name mentions `keyword`. */
function extractToolIdentity(
  payload: Record<string, unknown> | null,
  keyword: string,
): DeviceToolIdentity | null {
  const data = asRecord(payload?.data);
  const item = asRecord(data?.item);
  const itemTool = asTrimmedString(item?.tool);
  const name =
    asTrimmedString(data?.toolName) ??
    itemTool ??
    asTrimmedString(data?.tool) ??
    asTrimmedString(payload?.title);
  const server = itemTool ? asTrimmedString(item?.server) : null;
  if (!name || !`${server ?? ""}${name}`.toLowerCase().includes(keyword)) {
    return null;
  }
  const input =
    asRecord(data?.input) ??
    asRecord(item?.arguments) ??
    asRecord(data?.rawInput) ??
    asRecord(asRecord(data?.state)?.input);
  return { name, ...(server ? { server } : {}), ...(input ? { input } : {}) };
}

function extractToolCallId(payload: Record<string, unknown> | null): string | null {
  const data = asRecord(payload?.data);
  return asTrimmedString(data?.toolCallId) ?? asTrimmedString(payload?.providerItemId);
}

function normalizeInlinePreview(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function truncateInlinePreview(value: string, maxLength = 84): string {
  if (value.length <= maxLength) {
    return value;
  }
  return `${value.slice(0, maxLength - 1).trimEnd()}…`;
}

function normalizePreviewForComparison(value: string | null | undefined): string | null {
  const normalized = asTrimmedString(value);
  if (!normalized) {
    return null;
  }
  return normalizeCompactToolLabel(normalizeInlinePreview(normalized)).toLowerCase();
}

function summarizeToolTextOutput(value: string): string | null {
  const lines = value
    .split(/\r?\n/u)
    .map((line) => normalizeInlinePreview(line))
    .filter((line) => line.length > 0);
  const firstLine = lines.find((line) => line !== "```");
  if (firstLine) {
    return truncateInlinePreview(firstLine);
  }
  if (lines.length > 1) {
    return `${lines.length.toLocaleString()} lines`;
  }
  return null;
}

function summarizeToolRawOutput(payload: Record<string, unknown> | null): string | null {
  const data = asRecord(payload?.data);
  const rawOutput = asRecord(data?.rawOutput);
  if (!rawOutput) {
    return null;
  }

  const totalFiles = asNumber(rawOutput.totalFiles);
  if (totalFiles !== null) {
    const suffix = rawOutput.truncated === true ? "+" : "";
    return `${totalFiles.toLocaleString()} file${totalFiles === 1 ? "" : "s"}${suffix}`;
  }

  const content = asTrimmedString(rawOutput.content);
  if (content) {
    return summarizeToolTextOutput(content);
  }

  const stdout = asTrimmedString(rawOutput.stdout);
  if (stdout) {
    return summarizeToolTextOutput(stdout);
  }

  return null;
}

function isCommandToolDetail(payload: Record<string, unknown> | null, heading: string): boolean {
  const data = asRecord(payload?.data);
  const kind = asTrimmedString(data?.kind)?.toLowerCase();
  const title = asTrimmedString(payload?.title ?? heading)?.toLowerCase();
  return (
    extractWorkLogItemType(payload) === "command_execution" ||
    kind === "execute" ||
    title === "terminal" ||
    title === "ran command"
  );
}

function extractToolDetail(
  payload: Record<string, unknown> | null,
  heading: string,
): string | null {
  const rawDetail = asTrimmedString(payload?.detail);
  const detail = rawDetail ? stripTrailingExitCode(rawDetail).output : null;
  const normalizedHeading = normalizePreviewForComparison(heading);
  const normalizedDetail = normalizePreviewForComparison(detail);

  if (detail && normalizedHeading !== normalizedDetail) {
    return detail;
  }

  if (isCommandToolDetail(payload, heading)) {
    return null;
  }

  const rawOutputSummary = summarizeToolRawOutput(payload);
  if (rawOutputSummary) {
    const normalizedRawOutputSummary = normalizePreviewForComparison(rawOutputSummary);
    if (normalizedRawOutputSummary !== normalizedHeading) {
      return rawOutputSummary;
    }
  }

  return null;
}

function extractTextFromContentArray(value: unknown): string | null {
  return extractToolContentText(value) ?? null;
}

function extractCodexItemOutput(item: Record<string, unknown> | null): string | null {
  if (!item) {
    return null;
  }
  const itemType = asTrimmedString(item.type);

  if (itemType === "commandExecution") {
    return asTrimmedString(item.aggregatedOutput);
  }

  if (itemType === "mcpToolCall") {
    const error = asRecord(item.error);
    const errorMessage = asTrimmedString(error?.message);
    if (errorMessage) {
      return errorMessage;
    }
    const result = asRecord(item.result);
    if (result) {
      const fromContent = extractTextFromContentArray(result.content);
      if (fromContent) {
        return fromContent;
      }
      const structured = result.structuredContent;
      if (structured && typeof structured === "object") {
        try {
          return JSON.stringify(structured, null, 2);
        } catch {
          return null;
        }
      }
    }
    return null;
  }

  if (itemType === "dynamicToolCall") {
    return extractTextFromContentArray(item.contentItems);
  }

  if (itemType === "fileChange") {
    const changes = item.changes;
    if (Array.isArray(changes)) {
      const diffs = changes
        .map((change) => {
          if (!change || typeof change !== "object") return null;
          const record = change as Record<string, unknown>;
          return asTrimmedString(record.diff);
        })
        .filter((diff): diff is string => diff !== null);
      if (diffs.length > 0) {
        return diffs.join("\n\n");
      }
    }
    return null;
  }

  return null;
}

/**
 * The expanded-panel output, exit code and changed files of one activity
 * payload: what the work log derives for an entry, applied to a payload fetched
 * in full after the window sent a preview of it. A preview keeps only the first
 * few changes of a large edit, so its entry lists only those files.
 */
export function deriveActivityPayloadOutput(payload: unknown): {
  readonly output: string | null;
  readonly exitCode: number | null;
  readonly changedFiles: ReadonlyArray<string>;
} {
  const record = asRecord(payload);
  return {
    output: extractToolFullOutput(record),
    exitCode: extractToolExitCode(record),
    changedFiles: extractChangedFiles(record),
  };
}

/**
 * The changed files an expanded work entry lists once its full payload is
 * loaded: the entry's own (possibly merged across lifecycle events, and cut
 * short by a preview) followed by the payload's, without duplicates.
 */
export function mergeLoadedChangedFiles(
  entryChangedFiles: ReadonlyArray<string>,
  payloadChangedFiles: ReadonlyArray<string>,
): ReadonlyArray<string> {
  if (payloadChangedFiles.length === 0) return entryChangedFiles;
  return mergeChangedFiles(entryChangedFiles, payloadChangedFiles);
}

function extractToolFullOutput(payload: Record<string, unknown> | null): string | null {
  const data = asRecord(payload?.data);
  if (!data) {
    return null;
  }

  const codexItem = asRecord(data.item);
  const codexOutput = extractCodexItemOutput(codexItem);
  if (codexOutput) {
    return codexOutput;
  }

  // Provider-normalized per-file changes (ACP tool calls, Codex fileChange
  // conventions): joined per-file diffs render as the item's output.
  const changeDiffs = extractDiffTextsFromChanges(data.changes);
  if (changeDiffs) {
    return changeDiffs;
  }

  const state = asRecord(data.state);
  return (
    extractToolResultText(data.rawOutput) ??
    extractToolResultText(data.output) ??
    extractToolResultText(data.result) ??
    extractToolResultText(state?.output) ??
    asTrimmedString(state?.error) ??
    asTrimmedString(asRecord(data.error)?.message) ??
    extractToolContentText(data.content) ??
    null
  );
}

function extractDiffTextsFromChanges(value: unknown): string | null {
  if (!Array.isArray(value)) {
    return null;
  }
  const diffs: string[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const diff = asTrimmedString(record?.diff);
    if (diff) {
      diffs.push(diff);
    }
  }
  return diffs.length > 0 ? diffs.join("\n\n") : null;
}

function extractToolExitCode(payload: Record<string, unknown> | null): number | null {
  const data = asRecord(payload?.data);
  if (!data) {
    return null;
  }

  const codexItem = asRecord(data.item);
  if (codexItem) {
    const codexExit = asNumber(codexItem.exitCode);
    if (codexExit !== null && Number.isInteger(codexExit)) {
      return codexExit;
    }
  }

  const rawOutput = asRecord(data.rawOutput);
  const rawExit = asNumber(rawOutput?.exitCode);
  if (rawExit !== null && Number.isInteger(rawExit)) {
    return rawExit;
  }

  const detail = asTrimmedString(payload?.detail);
  if (!detail) {
    return null;
  }
  const stripped = stripTrailingExitCode(detail);
  return stripped.exitCode ?? null;
}

function stripTrailingExitCode(value: string): {
  output: string | null;
  exitCode?: number | undefined;
} {
  const trimmed = value.trim();
  const match = /^(?<output>[\s\S]*?)(?:\s*<exited with exit code (?<code>\d+)>)\s*$/i.exec(
    trimmed,
  );
  if (!match?.groups) {
    return {
      output: trimmed.length > 0 ? trimmed : null,
    };
  }
  const exitCode = Number.parseInt(match.groups.code ?? "", 10);
  const normalizedOutput = match.groups.output?.trim() ?? "";
  return {
    output: normalizedOutput.length > 0 ? normalizedOutput : null,
    ...(Number.isInteger(exitCode) ? { exitCode } : {}),
  };
}

function extractWorkLogItemType(
  payload: Record<string, unknown> | null,
): WorkLogEntry["itemType"] | undefined {
  if (typeof payload?.itemType === "string" && isToolLifecycleItemType(payload.itemType)) {
    return payload.itemType;
  }
  return undefined;
}

function extractWorkLogRequestKind(
  payload: Record<string, unknown> | null,
): WorkLogEntry["requestKind"] | undefined {
  if (
    payload?.requestKind === "command" ||
    payload?.requestKind === "file-read" ||
    payload?.requestKind === "file-change"
  ) {
    return payload.requestKind;
  }
  return requestKindFromRequestType(payload?.requestType) ?? undefined;
}

function readChangedFilePath(record: Record<string, unknown>): string | null {
  for (const key of CHANGED_FILE_PATH_KEYS) {
    const normalized = asTrimmedString(record[key]);
    if (normalized) {
      return normalized;
    }
  }
  return null;
}

function readChangedFileCount(value: unknown): number | undefined {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return undefined;
  }
  return Math.max(0, Math.trunc(value));
}

function readChangedFileStat(record: Record<string, unknown>): TurnDiffFileChange | null {
  const path = readChangedFilePath(record);
  if (!path) {
    return null;
  }

  const additions = readChangedFileCount(
    record.additions ?? record.insertions ?? record.addedLines ?? record.additionLines,
  );
  const deletions = readChangedFileCount(
    record.deletions ??
      record.deletedLines ??
      record.deletionLines ??
      record.removedLines ??
      record.removals,
  );
  if (additions === undefined && deletions === undefined) {
    return null;
  }

  return {
    path,
    ...(additions !== undefined ? { additions } : {}),
    ...(deletions !== undefined ? { deletions } : {}),
  };
}

function collectChangedFileStats(
  value: unknown,
  target: TurnDiffFileChange[],
  seen: Set<string>,
  depth: number,
) {
  if (depth > CHANGED_FILE_SCAN_MAX_DEPTH || target.length >= CHANGED_FILE_SCAN_MAX_FILES) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectChangedFileStats(entry, target, seen, depth + 1);
      if (target.length >= CHANGED_FILE_SCAN_MAX_FILES) {
        return;
      }
    }
    return;
  }

  const record = asRecord(value);
  if (!record) {
    return;
  }

  const stat = readChangedFileStat(record);
  if (stat && !seen.has(stat.path)) {
    seen.add(stat.path);
    target.push(stat);
  }

  for (const nestedKey of CHANGED_FILE_NESTED_KEYS) {
    if (!(nestedKey in record)) {
      continue;
    }
    collectChangedFileStats(record[nestedKey], target, seen, depth + 1);
    if (target.length >= CHANGED_FILE_SCAN_MAX_FILES) {
      return;
    }
  }
}

function extractChangedFiles(payload: Record<string, unknown> | null): string[] {
  const changedFiles: string[] = [];
  const seen = new Set<string>();
  collectChangedFiles(asRecord(payload?.data), changedFiles, seen, 0);
  return changedFiles;
}

function extractChangedFileStats(payload: Record<string, unknown> | null): TurnDiffFileChange[] {
  const changedFileStats: TurnDiffFileChange[] = [];
  const seen = new Set<string>();
  collectChangedFileStats(asRecord(payload?.data), changedFileStats, seen, 0);
  return changedFileStats;
}

export function hasToolActivityForTurn(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  turnId: TurnId | null | undefined,
): boolean {
  if (!turnId) return false;
  for (const activity of activities) {
    if (activity.turnId === turnId && activity.tone === "tool") {
      return true;
    }
  }
  return false;
}

export function deriveContextCompactionTimelineEntries(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ContextCompactionTimelineEntry[] {
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);
  const entries: ContextCompactionTimelineEntry[] = [];
  for (const activity of ordered) {
    if (isContextCompactionActivity(activity)) {
      entries.push(toContextCompactionTimelineEntry(activity));
    }
  }
  return entries;
}

export function deriveContextHandoffTimelineEntries(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
): ContextHandoffTimelineEntry[] {
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);
  return ordered.flatMap((activity) => {
    const entry = toContextHandoffTimelineEntry(activity);
    return entry ? [entry] : [];
  });
}

/**
 * Whether a compaction runs now: it said so, and its turn still works. A session that died in the
 * middle never says how it ended.
 */
export function isLiveContextCompaction(
  marker: Pick<ContextCompactionTimelineEntry, "state" | "turnId">,
  runningTurnId: string | null,
): boolean {
  return (
    marker.state === "compacting" &&
    runningTurnId !== null &&
    (marker.turnId === null || marker.turnId === runningTurnId)
  );
}

function toContextCompactionTimelineEntry(
  activity: OrchestrationThreadActivity,
): ContextCompactionTimelineEntry {
  const payload = readContextCompactionActivityPayload(activity);
  return {
    id: `context-compaction:${activity.id}`,
    activityId: activity.id,
    createdAt: activity.createdAt,
    label: activity.summary,
    turnId: activity.turnId,
    state:
      payload?.state === "compacting" || payload?.state === "failed" ? payload.state : "compacted",
    compaction: toContextCompactionDetails(payload?.compaction),
  };
}

/** Checks each field: a preview or a newer node's row may carry anything inside `compaction`. */
function toContextCompactionDetails(
  compaction: Readonly<Record<string, unknown>> | undefined,
): ContextCompactionTimelineEntry["compaction"] {
  if (compaction === undefined) return null;
  const amount = (value: unknown) =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;
  const { trigger, summary } = compaction;
  return {
    trigger: trigger === "manual" || trigger === "auto" ? trigger : null,
    tokensBefore: amount(compaction.tokensBefore),
    tokensAfter: amount(compaction.tokensAfter),
    durationMs: amount(compaction.durationMs),
    keptMessages: amount(compaction.keptMessages),
    summary: typeof summary === "string" && summary.length > 0 ? summary : null,
  };
}

export function deriveThreadActivityViewModel(
  activities: ReadonlyArray<OrchestrationThreadActivity>,
  latestTurnId: TurnId | null | undefined,
): ThreadActivityViewModel {
  const ordered = [...activities].toSorted(compareThreadActivitiesInLifecycleOrder);
  const startedAtByToolCallId = collectToolStartTimestamps(ordered);
  // A fork has no turn of its own until its first send. Its boundary turn stands in, so the
  // inherited history renders as the source rendered it with that turn as its latest instead
  // of listing every inherited tool call.
  const effectiveLatestTurnId = latestTurnId ?? forkBoundaryTurnId(ordered) ?? undefined;
  const pendingApprovalState = new Map<ApprovalRequestId, PendingApproval>();
  const pendingUserInputState = new Map<ApprovalRequestId, PendingUserInput>();
  const workLogState: DerivedWorkLogEntry[] = [];
  const contextCompactionEntries: ContextCompactionTimelineEntry[] = [];
  const contextHandoffEntries: ContextHandoffTimelineEntry[] = [];
  const forkOriginEntries: ForkOriginTimelineEntry[] = [];
  const userInputExchanges = createUserInputExchangeCollector();
  let latestTurnHasToolActivity = false;
  let latestPlanActivity: OrchestrationThreadActivity | null = null;
  let latestPlanActivityForTurn: OrchestrationThreadActivity | null = null;

  for (const activity of ordered) {
    if (isApprovalActivity(activity)) updatePendingApprovalState(pendingApprovalState, activity);
    else if (isUserInputActivity(activity))
      updatePendingUserInputState(pendingUserInputState, activity);
    userInputExchanges.observe(activity);

    if (activity.kind === TURN_PLAN_UPDATED_KIND) {
      latestPlanActivity = activity;
      if (effectiveLatestTurnId && activity.turnId === effectiveLatestTurnId) {
        latestPlanActivityForTurn = activity;
      }
    }

    if (
      effectiveLatestTurnId &&
      !latestTurnHasToolActivity &&
      activity.turnId === effectiveLatestTurnId &&
      activity.tone === "tool"
    ) {
      latestTurnHasToolActivity = true;
    }

    if (isContextCompactionActivity(activity)) {
      contextCompactionEntries.push(toContextCompactionTimelineEntry(activity));
    }

    const contextHandoffEntry = toContextHandoffTimelineEntry(activity);
    if (contextHandoffEntry) {
      contextHandoffEntries.push(contextHandoffEntry);
    }

    const forkOriginEntry = toForkOriginTimelineEntry(activity);
    if (forkOriginEntry) {
      forkOriginEntries.push(forkOriginEntry);
    }

    if (shouldIncludeActivityInWorkLog(activity, effectiveLatestTurnId)) {
      workLogState.push(cachedDerivedWorkLogEntry(activity, startedAtByToolCallId));
    }
  }

  const userInputs = pendingUserInputsFromState(pendingUserInputState);
  return {
    workLogEntries: toWorkLogEntries(workLogState),
    contextCompactionEntries,
    contextHandoffEntries,
    forkOriginEntries,
    userInputExchangeEntries: userInputExchanges.entries,
    latestTurnHasToolActivity,
    pendingApprovals: pendingApprovalsFromState(pendingApprovalState),
    pendingUserInputs: userInputs.filter((input) => !input.nonBlocking),
    optionalUserInputs: userInputs.filter((input) => input.nonBlocking),
    activePlan: toActivePlanState(latestPlanActivityForTurn ?? latestPlanActivity),
  };
}

export function deriveTimelineEntries(
  messages: ChatMessage[],
  proposedPlans: ProposedPlan[],
  workEntries: WorkLogEntry[],
  contextCompactionEntries: ContextCompactionTimelineEntry[] = [],
  contextHandoffEntries: ContextHandoffTimelineEntry[] = [],
  forkOriginEntries: ForkOriginTimelineEntry[] = [],
  userInputExchangeEntries: UserInputExchangeTimelineEntry[] = [],
): TimelineEntry[] {
  const messageRows: TimelineEntry[] = messages.map((message) => ({
    id: message.id,
    kind: "message",
    createdAt: message.createdAt,
    message,
  }));
  const proposedPlanRows: TimelineEntry[] = proposedPlans.map((proposedPlan) => ({
    id: proposedPlan.id,
    kind: "proposed-plan",
    createdAt: proposedPlan.createdAt,
    proposedPlan,
  }));
  // An answered question renders as its exchange, not as "requested" and "submitted" rows.
  const userInputExchanges = userInputExchangeTimeline(workEntries, userInputExchangeEntries);
  const workRows: TimelineEntry[] = workEntries
    .filter(userInputExchanges.keepsWorkEntry)
    .map((entry) => ({
      id: entry.id,
      kind: "work",
      createdAt: entry.createdAt,
      entry,
    }));
  const contextCompactionRows: TimelineEntry[] = contextCompactionEntries.map((marker) => ({
    id: marker.id,
    kind: "context-compaction",
    createdAt: marker.createdAt,
    marker,
  }));
  const forkOriginRows: TimelineEntry[] = forkOriginEntries.map((marker) => ({
    id: marker.id,
    kind: "fork-origin",
    createdAt: marker.createdAt,
    marker,
  }));
  const contextHandoffRows = contextHandoffEntries.map<
    Extract<TimelineEntry, { kind: "context-handoff" }>
  >((marker) => ({
    id: marker.id,
    kind: "context-handoff",
    createdAt: marker.createdAt,
    marker,
  }));

  const messageIds = new Set(messages.map((message) => message.id));
  const modelSwitchRows = new Map(
    deriveModelSwitchEntries(messages).map((marker): [MessageId, TimelineEntry] => [
      marker.targetMessageId,
      { id: marker.id, kind: "model-switch", createdAt: marker.createdAt, marker },
    ]),
  );
  const anchoredHandoffRows = new Map<MessageId, TimelineEntry[]>();
  const fallbackHandoffRows: TimelineEntry[] = [];
  for (const row of contextHandoffRows) {
    if (!messageIds.has(row.marker.targetMessageId)) {
      fallbackHandoffRows.push(row);
      continue;
    }
    const rowsAtAnchor = anchoredHandoffRows.get(row.marker.targetMessageId);
    if (rowsAtAnchor) {
      rowsAtAnchor.push(row);
    } else {
      anchoredHandoffRows.set(row.marker.targetMessageId, [row]);
    }
  }

  // A fork's inherited history, its divider, then its own items; by time within each band.
  const inheritedPrefix = forkTimelineInheritedPrefix(forkOriginEntries);
  const chronologicalRows = [
    ...messageRows,
    ...proposedPlanRows,
    ...workRows,
    ...contextCompactionRows,
    ...fallbackHandoffRows,
    ...forkOriginRows,
    ...userInputExchanges.entries,
  ].toSorted(
    (a, b) =>
      forkTimelineBand(a, inheritedPrefix) - forkTimelineBand(b, inheritedPrefix) ||
      a.createdAt.localeCompare(b.createdAt),
  );

  const timeline: TimelineEntry[] = [];
  for (const row of chronologicalRows) {
    if (row.kind === "message") {
      const markers = anchoredHandoffRows.get(row.message.id);
      if (markers) timeline.push(...markers);
      const modelSwitch = modelSwitchRows.get(row.message.id);
      if (modelSwitch) timeline.push(modelSwitch);
    }
    timeline.push(row);
  }
  return timeline;
}

export function deriveCompletionDividerBeforeEntryId(
  timelineEntries: ReadonlyArray<TimelineEntry>,
  latestTurn: Pick<
    OrchestrationLatestTurn,
    "assistantMessageId" | "startedAt" | "completedAt"
  > | null,
): string | null {
  if (!latestTurn?.startedAt || !latestTurn.completedAt) {
    return null;
  }

  if (latestTurn.assistantMessageId) {
    const exactMatch = timelineEntries.find(
      (timelineEntry) =>
        timelineEntry.kind === "message" &&
        timelineEntry.message.role === "assistant" &&
        timelineEntry.message.id === latestTurn.assistantMessageId,
    );
    if (exactMatch) {
      return exactMatch.id;
    }
  }

  const turnStartedAt = Date.parse(latestTurn.startedAt);
  const turnCompletedAt = Date.parse(latestTurn.completedAt);
  if (Number.isNaN(turnStartedAt) || Number.isNaN(turnCompletedAt)) {
    return null;
  }

  let inRangeMatch: string | null = null;
  let fallbackMatch: string | null = null;
  for (const timelineEntry of timelineEntries) {
    if (timelineEntry.kind !== "message" || timelineEntry.message.role !== "assistant") {
      continue;
    }
    const messageAt = Date.parse(timelineEntry.message.createdAt);
    if (Number.isNaN(messageAt) || messageAt < turnStartedAt) {
      continue;
    }
    fallbackMatch = timelineEntry.id;
    if (messageAt <= turnCompletedAt) {
      inRangeMatch = timelineEntry.id;
    }
  }
  return inRangeMatch ?? fallbackMatch;
}

export function inferCheckpointTurnCountByTurnId(
  summaries: TurnDiffSummary[],
): Record<TurnId, number> {
  const sorted = [...summaries].toSorted((a, b) => a.completedAt.localeCompare(b.completedAt));
  const result: Record<TurnId, number> = {};
  for (let index = 0; index < sorted.length; index += 1) {
    const summary = sorted[index];
    if (!summary) continue;
    result[summary.turnId] = index + 1;
  }
  return result;
}

export function derivePhase(session: ThreadSession | null): SessionPhase {
  if (!session || session.status === "closed") return "disconnected";
  if (session.status === "connecting") return "connecting";
  if (session.status === "running") return "running";
  return "ready";
}
