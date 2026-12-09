import {
  CHECKPOINT_REVERT_ACTIVITY_KIND,
  CONTEXT_HANDOFF_ACTIVITY_KIND,
  ContextHandoffActivityPayload,
  type OrchestrationThreadActivity,
  type ThreadActivityKind,
} from "@ryco/contracts/orchestration";
import {
  THREAD_FILES_ARRIVED_ACTIVITY_KIND,
  THREAD_FILES_ARRIVING_ACTIVITY_KIND,
  THREAD_FORKED_ACTIVITY_KIND,
} from "@ryco/contracts/thread-fork";
import { THREAD_MOVED_ACTIVITY_KIND } from "@ryco/contracts/thread-move";
import {
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
} from "@ryco/contracts/secret-request";
import {
  USER_ACTION_REQUESTED_ACTIVITY_KIND,
  USER_ACTION_RESOLVED_ACTIVITY_KIND,
} from "@ryco/contracts/user-action-request";
import * as Schema from "effect/Schema";
import { backgroundWorkCheckpoint, BACKGROUND_WORK_CHECKPOINT } from "./backgroundWork.ts";
import {
  comparePendingRequestActivities,
  type PendingThreadRequestActivity,
} from "./pendingRequestOrder.ts";
import { isForkBaseItemId } from "./threadFork.ts";
import {
  hasActivityKind,
  readApprovalActivityPayload,
  readUserInputActivityPayload,
  type ActivityPayloadView,
  type RequestActivityPayload,
} from "./threadActivityPayloads.ts";

export const CONTEXT_COMPACTION_ACTIVITY_KIND = "context-compaction";

/** The message a client sends to ask the thread's provider to compact its own context. */
export const NATIVE_COMPACTION_COMMAND = "/compact";

/**
 * Whether a session of this driver compacts its context when sent `NATIVE_COMPACTION_COMMAND`:
 * Claude Code runs its own `/compact`, Codex runs `thread/compact/start`. To others the command
 * is plain text for the model.
 */
export function compactsOnRequest(driver: string | null | undefined): boolean {
  return driver === "claudeAgent" || driver === "codex";
}

/** Only the exact command without attachments asks for compaction; anything else is a prompt. */
export function isNativeCompactionCommand(message: {
  readonly input?: string | undefined;
  readonly attachments?: readonly unknown[] | undefined;
}): boolean {
  return (
    message.input?.trim() === NATIVE_COMPACTION_COMMAND && (message.attachments?.length ?? 0) === 0
  );
}

const decodeContextHandoffActivityPayload = Schema.decodeUnknownSync(ContextHandoffActivityPayload);

export function isContextCompactionActivity(
  activity: Pick<OrchestrationThreadActivity, "kind">,
): boolean {
  return hasActivityKind(activity, CONTEXT_COMPACTION_ACTIVITY_KIND);
}

export function isTerminalContextHandoffActivity(
  activity: Pick<OrchestrationThreadActivity, "kind" | "payload">,
): boolean {
  if (!hasActivityKind(activity, CONTEXT_HANDOFF_ACTIVITY_KIND)) {
    return false;
  }

  try {
    const payload = decodeContextHandoffActivityPayload(activity.payload);
    return (
      payload.status === "consumed" ||
      payload.status === "failed" ||
      payload.status === "delivery-uncertain"
    );
  } catch {
    return false;
  }
}

/**
 * A forked thread's single provenance activity (see `@ryco/shared/threadFork`). It is a
 * milestone by kind alone: it anchors the fork-origin timeline entry, and the decider reads it
 * to decide whether the fork still owes a provider its inherited conversation.
 */
export function isThreadForkedActivity(
  activity: Pick<OrchestrationThreadActivity, "kind">,
): boolean {
  return hasActivityKind(activity, THREAD_FORKED_ACTIVITY_KIND);
}

export function isThreadActivityMilestone(
  activity: Pick<OrchestrationThreadActivity, "kind" | "payload">,
): boolean {
  return (
    isContextCompactionActivity(activity) ||
    isTerminalContextHandoffActivity(activity) ||
    isThreadForkedActivity(activity) ||
    // A move's record marks where the thread's usable checkpoints start, so it is never dropped.
    hasActivityKind(activity, THREAD_MOVED_ACTIVITY_KIND) ||
    // A moved thread's files arriving, then arrived: whether it may run turns (`threadFilesArriving`).
    hasActivityKind(activity, THREAD_FILES_ARRIVING_ACTIVITY_KIND) ||
    hasActivityKind(activity, THREAD_FILES_ARRIVED_ACTIVITY_KIND) ||
    // Rare, small and long-lived (a request waits up to a day): the cap never drops a pending
    // secret request's card or the answer that closed it.
    hasActivityKind(activity, SECRET_REQUESTED_ACTIVITY_KIND) ||
    hasActivityKind(activity, SECRET_RESOLVED_ACTIVITY_KIND) ||
    // The same for a hand-off of a browser tab or terminal (up to an hour).
    hasActivityKind(activity, USER_ACTION_REQUESTED_ACTIVITY_KIND) ||
    hasActivityKind(activity, USER_ACTION_RESOLVED_ACTIVITY_KIND)
  );
}

/**
 * Input must already be sorted in display order. Keeps the recent activity cap
 * predictable while preserving long-lived timeline milestones.
 */
export function capThreadActivitiesPreservingMilestones<
  T extends Pick<OrchestrationThreadActivity, "id" | "kind" | "payload">,
>(activities: ReadonlyArray<T>, limit: number): T[] {
  if (activities.length <= limit) {
    return [...activities];
  }

  const recent = activities.slice(-limit);
  // A newer snapshot checkpoint already covers the older page being merged.
  const checkpoint = recent.some((activity) => activity.kind === BACKGROUND_WORK_CHECKPOINT)
    ? undefined
    : backgroundWorkCheckpoint(activities.slice(0, -limit));
  const recentIds = new Set(recent.map((activity) => activity.id));
  const openQuestions = openOptionalQuestionActivityIds(activities);
  const preserved = activities.filter(
    (activity) =>
      (isThreadActivityMilestone(activity) || openQuestions.has(activity.id)) &&
      !recentIds.has(activity.id),
  );

  return [...preserved, ...(checkpoint ? [checkpoint] : []), ...recent];
}

/**
 * The `user-input.requested` activities of optional questions nobody answered or dismissed
 * yet, and the node did not clear. They stay answerable after their turn (an answer then starts
 * the next turn), so the activity cap keeps them however much came after. Input in order.
 */
function openOptionalQuestionActivityIds(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "id" | "kind" | "payload">>,
): Set<string> {
  const open = new Map<string, string>();
  for (const activity of activities) {
    const payload = readUserInputActivityPayload(activity);
    const requestId = nonEmptyRequestId(payload);
    if (payload === undefined || requestId === null) continue;
    if (hasActivityKind(activity, "user-input.requested") && payload.nonBlocking === true)
      open.set(requestId, activity.id);
    else if (
      hasActivityKind(activity, "user-input.requested") ||
      hasActivityKind(activity, "user-input.resolved") ||
      (hasActivityKind(activity, "provider.user-input.respond.failed") &&
        payload.responseState === "invalidated")
    )
      open.delete(requestId);
  }
  return new Set(open.values());
}

/**
 * The activity kinds `derivePendingThreadRequests` (`@ryco/shared/pendingThreadRequests`) reads:
 * they open, resolve or clear a pending approval, user-input, secret or user action request.
 */
export const PENDING_REQUEST_ACTIVITY_KINDS = [
  "approval.requested",
  "approval.resolved",
  "provider.approval.respond.failed",
  "user-input.requested",
  "user-input.resolved",
  "provider.user-input.respond.failed",
  SECRET_REQUESTED_ACTIVITY_KIND,
  SECRET_RESOLVED_ACTIVITY_KIND,
  USER_ACTION_REQUESTED_ACTIVITY_KIND,
  USER_ACTION_RESOLVED_ACTIVITY_KIND,
] as const satisfies ReadonlyArray<ThreadActivityKind>;

function nonEmptyRequestId(
  payload: ActivityPayloadView<RequestActivityPayload> | undefined,
): string | null {
  return payload?.requestId ? payload.requestId : null;
}

function activityFailureDetail(
  payload: ActivityPayloadView<RequestActivityPayload>,
): string | null {
  return payload.detail?.toLowerCase() ?? null;
}

function isStaleRequestFailure(detail: string | null, requestKind: "approval" | "user-input") {
  if (detail === null) return false;
  if (requestKind === "approval") {
    return (
      detail.includes("stale pending approval request") ||
      detail.includes("unknown pending approval request") ||
      detail.includes("unknown pending permission request")
    );
  }
  return (
    detail.includes("stale pending user-input request") ||
    detail.includes("unknown pending user-input request")
  );
}

export interface PendingProviderCallbackRequest {
  readonly requestId: string;
  readonly kind: "approval" | "user-input";
  readonly nonBlocking?: boolean;
  readonly turnId: string | null;
}

/**
 * The pending requests a provider callback answers (approvals and questions). A turn's end, a
 * superseding turn or a restart invalidates them; a secret request is the node's own and outlives
 * all three, so it is left out here.
 */
export function derivePendingProviderCallbackRequests(
  activities: ReadonlyArray<PendingThreadRequestActivity>,
): ReadonlyArray<PendingProviderCallbackRequest> {
  const approvalIds = new Map<string, string | null>();
  const userInputIds = new Map<string, string | null>();
  const optionalIds = new Set<string>();

  for (const activity of activities.toSorted(comparePendingRequestActivities)) {
    const approval = readApprovalActivityPayload(activity);
    const approvalRequestId = nonEmptyRequestId(approval);
    if (approval !== undefined && approvalRequestId !== null) {
      if (hasActivityKind(activity, "approval.requested")) {
        approvalIds.set(approvalRequestId, activity.turnId ?? null);
      } else if (hasActivityKind(activity, "approval.resolved")) {
        approvalIds.delete(approvalRequestId);
      } else if (
        hasActivityKind(activity, "provider.approval.respond.failed") &&
        isStaleRequestFailure(activityFailureDetail(approval), "approval")
      ) {
        approvalIds.delete(approvalRequestId);
      }
      continue;
    }
    const userInput = readUserInputActivityPayload(activity);
    const userInputRequestId = nonEmptyRequestId(userInput);
    if (userInput === undefined || userInputRequestId === null) continue;
    if (hasActivityKind(activity, "user-input.requested")) {
      userInputIds.set(userInputRequestId, activity.turnId ?? null);
      if (userInput.nonBlocking === true) optionalIds.add(userInputRequestId);
      else optionalIds.delete(userInputRequestId);
    } else if (hasActivityKind(activity, "user-input.resolved")) {
      userInputIds.delete(userInputRequestId);
    } else if (
      hasActivityKind(activity, "provider.user-input.respond.failed") &&
      isStaleRequestFailure(activityFailureDetail(userInput), "user-input")
    ) {
      userInputIds.delete(userInputRequestId);
    }
  }

  return [
    ...Array.from(approvalIds, ([requestId, turnId]) => ({
      requestId,
      turnId,
      kind: "approval" as const,
    })),
    ...Array.from(userInputIds, ([requestId, turnId]) => ({
      requestId,
      turnId,
      kind: "user-input" as const,
      ...(optionalIds.has(requestId) ? { nonBlocking: true } : {}),
    })),
  ];
}

/** Response attempts and provider callbacks share the durable orchestration order.
 * Provider-local sequence numbers cannot be compared to local response attempts.
 */
export function pendingRequestActivityInOrchestrationOrder(
  activity: OrchestrationThreadActivity,
  sequence: number,
): OrchestrationThreadActivity {
  return activity.kind.startsWith("approval.") ||
    hasActivityKind(activity, "provider.approval.respond.failed") ||
    activity.kind.startsWith("user-input.") ||
    hasActivityKind(activity, "provider.user-input.respond.failed") ||
    hasActivityKind(activity, SECRET_REQUESTED_ACTIVITY_KIND) ||
    hasActivityKind(activity, SECRET_RESOLVED_ACTIVITY_KIND) ||
    hasActivityKind(activity, USER_ACTION_REQUESTED_ACTIVITY_KIND) ||
    hasActivityKind(activity, USER_ACTION_RESOLVED_ACTIVITY_KIND)
    ? { ...activity, sequence }
    : activity;
}

interface ThreadActivityOrderKey {
  readonly id: string;
  readonly createdAt: string;
  readonly sequence?: number | undefined;
}

/**
 * Orders by the durable orchestration sequence alone: activities with a sequence sort after
 * those without, and equal or both-missing sequences compare as 0 so the caller's tiebreakers
 * apply.
 */
export function compareThreadActivitySequence(
  left: Pick<ThreadActivityOrderKey, "sequence">,
  right: Pick<ThreadActivityOrderKey, "sequence">,
): number {
  if (left.sequence !== undefined && right.sequence !== undefined) {
    return left.sequence - right.sequence;
  }
  if (left.sequence !== undefined) return 1;
  if (right.sequence !== undefined) return -1;
  return 0;
}

/** The display order of a thread's activities: sequence, then creation time, then id. */
export function compareThreadActivities(
  left: ThreadActivityOrderKey,
  right: ThreadActivityOrderKey,
): number {
  return (
    compareThreadActivitySequence(left, right) ||
    left.createdAt.localeCompare(right.createdAt) ||
    left.id.localeCompare(right.id)
  );
}

function isFailedCheckpointRevert(activity: Pick<OrchestrationThreadActivity, "payload">): boolean {
  const { payload } = activity;
  return (
    payload !== null &&
    typeof payload === "object" &&
    "status" in payload &&
    payload.status === "failed"
  );
}

/**
 * A thread's newest `checkpoint.revert` journal row in display order, or null. With
 * `skipFailed`, rows of reverts that failed are passed over: a failed revert changed nothing,
 * so the row before it still says what the thread's reverts left in its checkout. The server's
 * shared-checkout check and every client's restore warning pick their row here.
 */
export function latestCheckpointRevertActivity<
  T extends ThreadActivityOrderKey & Pick<OrchestrationThreadActivity, "kind" | "payload">,
>(activities: ReadonlyArray<T>, options?: { readonly skipFailed?: boolean }): T | null {
  let latest: T | null = null;
  for (const activity of activities) {
    if (!hasActivityKind(activity, CHECKPOINT_REVERT_ACTIVITY_KIND)) continue;
    if (options?.skipFailed === true && isFailedCheckpointRevert(activity)) continue;
    if (latest === null || compareThreadActivities(activity, latest) > 0) latest = activity;
  }
  return latest;
}

/** A start before its progress, progress before its completion or resolution. */
function threadActivityLifecycleRank(kind: string): number {
  if (kind.endsWith(".started")) return 0;
  if (kind.endsWith(".completed") || kind.endsWith(".resolved")) return 2;
  return 1;
}

/**
 * The transcript's order: `compareThreadActivities`, except that activities recorded in the same
 * instant follow their lifecycle (a request before its resolution) before the id decides.
 */
export function compareThreadActivitiesInLifecycleOrder(
  left: ThreadActivityOrderKey & { readonly kind: string },
  right: ThreadActivityOrderKey & { readonly kind: string },
): number {
  return (
    compareThreadActivitySequence(left, right) ||
    left.createdAt.localeCompare(right.createdAt) ||
    threadActivityLifecycleRank(left.kind) - threadActivityLifecycleRank(right.kind) ||
    left.id.localeCompare(right.id)
  );
}

// ── Changed files in tool payloads ────────────────────────────────────

/** Keys that name a file in a tool payload record, in lookup order. */
export const CHANGED_FILE_PATH_KEYS = [
  "path",
  "filePath",
  "relativePath",
  "filename",
  "newPath",
  "oldPath",
] as const;

/** Keys whose values may nest further file records, in scan order. */
export const CHANGED_FILE_NESTED_KEYS = [
  "item",
  "result",
  "input",
  "data",
  "changes",
  "files",
  "edits",
  "patch",
  "patches",
  "operations",
] as const;

/** How deep a payload is scanned for file records. */
export const CHANGED_FILE_SCAN_MAX_DEPTH = 4;

/** How many files a payload scan collects before it stops. */
export const CHANGED_FILE_SCAN_MAX_FILES = 12;

function asPayloadRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function pushChangedFile(target: string[], seen: Set<string>, value: unknown): void {
  if (typeof value !== "string") return;
  const normalized = value.trim();
  if (normalized.length === 0 || seen.has(normalized)) return;
  seen.add(normalized);
  target.push(normalized);
}

/**
 * Collects the distinct file paths a tool payload names into `target`, scanning nested
 * records and arrays up to `CHANGED_FILE_SCAN_MAX_DEPTH` and stopping at
 * `CHANGED_FILE_SCAN_MAX_FILES`. The server's activity projection and every client's work log
 * read file changes through this one scan.
 */
export function collectChangedFiles(
  value: unknown,
  target: string[],
  seen: Set<string>,
  depth: number,
): void {
  if (depth > CHANGED_FILE_SCAN_MAX_DEPTH || target.length >= CHANGED_FILE_SCAN_MAX_FILES) {
    return;
  }
  if (Array.isArray(value)) {
    for (const entry of value) {
      collectChangedFiles(entry, target, seen, depth + 1);
      if (target.length >= CHANGED_FILE_SCAN_MAX_FILES) return;
    }
    return;
  }

  const record = asPayloadRecord(value);
  if (!record) return;

  for (const key of CHANGED_FILE_PATH_KEYS) {
    pushChangedFile(target, seen, record[key]);
  }
  for (const nestedKey of CHANGED_FILE_NESTED_KEYS) {
    if (!(nestedKey in record)) continue;
    collectChangedFiles(record[nestedKey], target, seen, depth + 1);
    if (target.length >= CHANGED_FILE_SCAN_MAX_FILES) return;
  }
}

// ── Checkpoint revert retention ───────────────────────────────────────

/**
 * Decides whether an item bound to a turn survives a revert. The legacy rule keeps only turns
 * with a retained checkpoint; the authoritative rule (events that carry `latestTurn`) also keeps
 * items of turns that are not dropped and predate the kept boundary, which a hydrated command
 * model has no checkpoints for.
 */
export type RevertTurnItemFilter = (item: {
  readonly turnId: string;
  readonly createdAt: string;
}) => boolean;

export interface RevertRetentionInput {
  /** Turns whose checkpoints the revert keeps. */
  readonly retainedTurnIds: Iterable<string>;
  /**
   * The authoritative latest turn the revert leaves, null for none. Undefined for events that
   * predate it, which keep the count-based rule.
   */
  readonly latestTurn?:
    | { readonly turnId: string; readonly completedAt: string | null }
    | null
    | undefined;
  /** Authoritative turns the revert drops; only read together with `latestTurn`. */
  readonly droppedTurnIds?: ReadonlyArray<string> | undefined;
}

export interface RevertRetention {
  readonly keepTurnItem: RevertTurnItemFilter;
  /**
   * Authoritative boundary: count-based fallback candidates must not postdate it, and null
   * keeps none. Undefined when the legacy rule applies.
   */
  readonly boundaryAt: string | null | undefined;
}

/** The one revert-retention rule the server's projection and every client's store apply. */
export function resolveRevertRetention(input: RevertRetentionInput): RevertRetention {
  const retainedTurnIds = new Set<string>(input.retainedTurnIds);
  const { latestTurn } = input;
  if (latestTurn === undefined) {
    return {
      keepTurnItem: (item) => retainedTurnIds.has(item.turnId),
      boundaryAt: undefined,
    };
  }

  if (latestTurn !== null) retainedTurnIds.add(latestTurn.turnId);
  const dropped = new Set<string>(input.droppedTurnIds ?? []);
  const boundary = latestTurn?.completedAt ?? null;
  return {
    keepTurnItem: (item) =>
      retainedTurnIds.has(item.turnId) ||
      (!dropped.has(item.turnId) && boundary !== null && item.createdAt <= boundary),
    boundaryAt: boundary,
  };
}

interface RevertableMessage {
  readonly id: string;
  readonly role: "user" | "assistant" | "system";
  readonly turnId?: string | null | undefined;
  readonly createdAt: string;
}

function compareByCreatedAtThenId(
  left: { readonly id: string; readonly createdAt: string },
  right: { readonly id: string; readonly createdAt: string },
): number {
  return left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id);
}

/**
 * The messages that survive a revert to `turnCount` checkpoints: system messages, messages of
 * kept turns, and, for each role still short of `turnCount`, the oldest turn-less or kept
 * messages that do not postdate `boundaryAt`.
 */
export function retainThreadMessagesAfterRevert<M extends RevertableMessage>(
  messages: ReadonlyArray<M>,
  keepTurnItem: RevertTurnItemFilter,
  turnCount: number,
  /** Authoritative boundary: fallback candidates must not postdate it. Null keeps none. */
  boundaryAt?: string | null,
): M[] {
  const retainedMessageIds = new Set<string>();
  for (const message of messages) {
    if (message.role === "system") {
      retainedMessageIds.add(message.id);
      continue;
    }
    if (
      message.turnId !== undefined &&
      message.turnId !== null &&
      keepTurnItem({ turnId: message.turnId, createdAt: message.createdAt })
    ) {
      retainedMessageIds.add(message.id);
    }
  }
  const isFallbackCandidate = (message: M) =>
    (message.turnId === undefined ||
      message.turnId === null ||
      keepTurnItem({ turnId: message.turnId, createdAt: message.createdAt })) &&
    (boundaryAt === undefined || (boundaryAt !== null && message.createdAt <= boundaryAt));

  for (const role of ["user", "assistant"] as const) {
    const retainedCount = messages.filter(
      (message) => message.role === role && retainedMessageIds.has(message.id),
    ).length;
    const missingCount = Math.max(0, turnCount - retainedCount);
    if (missingCount === 0) continue;
    const fallbackMessages = messages
      .filter(
        (message) =>
          message.role === role &&
          !retainedMessageIds.has(message.id) &&
          isFallbackCandidate(message),
      )
      .toSorted(compareByCreatedAtThenId)
      .slice(0, missingCount);
    for (const message of fallbackMessages) {
      retainedMessageIds.add(message.id);
    }
  }

  return messages.filter((message) => retainedMessageIds.has(message.id));
}

/**
 * `retainThreadMessagesAfterRevert` for a thread that may be a fork. A fork's inherited history
 * predates every checkpoint the fork owns, so it always stays; it is kept apart from the
 * count-based fallback, which only ever fills in the fork's own messages.
 */
export function retainThreadMessagesAfterForkRevert<M extends RevertableMessage>(
  threadId: string,
  messages: ReadonlyArray<M>,
  keepTurnItem: RevertTurnItemFilter,
  turnCount: number,
  boundaryAt?: string | null,
): M[] {
  const ownMessages = retainThreadMessagesAfterRevert(
    messages.filter((message) => !isForkBaseItemId(threadId, message.id)),
    keepTurnItem,
    turnCount,
    boundaryAt,
  );
  const keptOwnMessageIds = new Set(ownMessages.map((message) => message.id));
  return messages.filter(
    (message) => isForkBaseItemId(threadId, message.id) || keptOwnMessageIds.has(message.id),
  );
}

/** Proposed plans and activities that survive a revert: turn-less, fork base, or kept turns. */
export function retainTurnItemsAfterRevert<
  T extends { readonly id: string; readonly turnId: string | null; readonly createdAt: string },
>(threadId: string, items: ReadonlyArray<T>, keepTurnItem: RevertTurnItemFilter): T[] {
  return items.filter(
    (item) =>
      item.turnId === null ||
      isForkBaseItemId(threadId, item.id) ||
      keepTurnItem({ turnId: item.turnId, createdAt: item.createdAt }),
  );
}

/**
 * The targets (tab or terminal ids) of the user action requests in these activities that still
 * wait: requested, not resolved, not past their expiry, on `surface` when given. Reads only ids,
 * surface, target and the expiry string, so views on the boot path can ask without the payload
 * schemas (`@ryco/shared/userActionRequestState` derives the requests properly for the card). A
 * pending request without a target counts as `""`.
 */
export function pendingUserActionTargets(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "kind" | "payload">>,
  nowMs: number,
  surface?: string,
): ReadonlyArray<string> {
  const resolved = new Set<unknown>();
  for (const activity of activities) {
    if (hasActivityKind(activity, USER_ACTION_RESOLVED_ACTIVITY_KIND)) {
      resolved.add((activity.payload as { requestId?: unknown } | null)?.requestId);
    }
  }
  const targets = new Set<string>();
  for (const activity of activities) {
    if (!hasActivityKind(activity, USER_ACTION_REQUESTED_ACTIVITY_KIND)) continue;
    const payload = activity.payload as {
      requestId?: unknown;
      expiresAt?: unknown;
      surface?: unknown;
      target?: unknown;
    } | null;
    if (typeof payload?.requestId !== "string" || resolved.has(payload.requestId)) continue;
    if (surface !== undefined && payload.surface !== surface) continue;
    const expiresAt = typeof payload.expiresAt === "string" ? Date.parse(payload.expiresAt) : NaN;
    if (!Number.isFinite(expiresAt) || expiresAt <= nowMs) continue;
    targets.add(typeof payload.target === "string" ? payload.target : "");
  }
  return [...targets];
}

/** Whether a user action request (a browser tab or terminal handed to the user) still waits. */
export function hasPendingUserActionRequest(
  activities: ReadonlyArray<Pick<OrchestrationThreadActivity, "kind" | "payload">>,
  nowMs: number,
): boolean {
  return pendingUserActionTargets(activities, nowMs).length > 0;
}
