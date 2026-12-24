/**
 * Delivers delegated-task returns to the chat that delegated them (delegation-returns).
 *
 * One ledger row per `returnToOrigin` child. A row is captured as a result (untrusted child
 * output) or a server-authored notice once the child reaches a terminal state, then joins one
 * batched wake: a queued `thread.turn.start` on the parent that (re)creates or resumes its
 * session. Wakes need the parent to be idle, not usage-limited, not reverting and in the
 * delegation's scope; they survive the parent advancing, a reaped session and a server restart.
 * A revert that dropped the delegating turn ends the return for a manual hand-off instead.
 */
import {
  PROVIDER_SEND_TURN_MAX_ATTACHMENT_TOTAL_BYTES,
  type AgentControlProposal,
  type AgentControlProposalId,
  type ChatAttachment,
  type CommandId,
  type MessageId,
  type OrchestrationThreadShell,
  type ThreadId,
  type TurnId,
} from "@ryco/contracts";
import { QUEUED_TURN_START_GRACE_MS } from "@ryco/shared/threadSettlement";
import { applicableUsageLimit } from "@ryco/shared/usageLimit";
import { Clock, Context, Effect, Exit, Layer, Option, Semaphore } from "effect";
import { isPersistableChatAttachment } from "../../attachmentStore.ts";
import { ServerConfig } from "../../config.ts";
import {
  CompletionReturnRepository,
  DELEGATION_WAKE_MESSAGE_PREFIX,
  MAX_RETURNED_ARTIFACTS,
  type CompletionReturnArtifactRef,
  type CompletionReturnBatch,
  type CompletionReturnCapture,
  type CompletionReturnOutcome,
  type CompletionReturnRecord,
  type CompletionReturnStallKind,
  type CompletionReturnStallNotice,
} from "../../persistence/Layers/AgentControlCompletionReturns.ts";
import { AgentControlProposalRepository } from "../../persistence/Services/AgentControlProposals.ts";
import { OrchestrationCommandReceiptRepository } from "../../persistence/Services/OrchestrationCommandReceipts.ts";
import { ProjectionSnapshotQuery } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { OrchestrationCommandApplication } from "../../orchestration/Services/OrchestrationCommandApplication.ts";
import { ServerWakeFence } from "../../orchestration/Services/ServerWakeFence.ts";
import { serverWakeInScope } from "../../orchestration/serverWake.ts";
import { ServerRuntimeStartup } from "../../serverRuntimeStartup.ts";
import { ProviderService } from "../../provider/Services/ProviderService.ts";
import { AgentControlPolicy } from "../Services/AgentControlPolicy.ts";
import { AgentControlProposalEvents } from "../Services/AgentControlProposalEvents.ts";
import {
  CAPTURE_EXPIRY_MS,
  WAITING_EXPIRY_MS,
  MAX_DELIVERY_ATTEMPTS,
  MAX_REPLAYS,
  MAX_STALL_NOTICES,
  STALL_NEVER_STARTED_MS,
  STALL_WAITING_ON_YOU_MS,
  buildDelegationReturnCommand,
  compareCodeUnits,
  delegationWakeIds,
  deliveryExpiresAtMs,
  isStoredAttachmentWake,
  type DelegationWakeCommand,
  laterInstant,
  renderCompletionNotice,
  renderCompletionReturn,
  selectWakeBatch,
  waitingReturnExpired,
  type CompletionReturnNoticeOutcome,
} from "../completionReturnMessages.ts";
import { publishCompletionReturns } from "../completionReturnPublish.ts";
import { copyArtifactsToThread } from "../artifactHandoff.ts";
import { NodeLinks } from "../../nodeLinks/NodeLinksService.ts";
import { LINKED_CHILD_CHECK_INTERVAL_MS } from "../linkedNodes.ts";

export { renderCompletionReturn } from "../completionReturnMessages.ts";

/** How many of a child's newest artifact messages a capture reads for its own artifacts. */
const RETURNED_ARTIFACT_SCAN_LIMIT = 50;

const FAILED_PROPOSAL_STATUSES: ReadonlySet<AgentControlProposal["status"]> = new Set([
  "failed",
  "cancelled",
  "rejected",
  "expired",
]);

const DETAIL = {
  captured: "Captured. Waiting for the originating chat to become idle.",
  parentGone: "The originating chat was deleted or archived. No result will be returned.",
  parentWorktreeArchived:
    "The originating chat's worktree was archived. No result will be returned.",
  integrity:
    "Saved return authority does not match the original delegated request. Inspect the task manually.",
  childProject: "Child project scope changed. Inspect the initial task manually.",
  nested: "Waiting for this task's own delegated work.",
  disabled: "Agent Control is disabled; delivery resumes when it is re-enabled.",
  scope: "Waiting: the originating chat's permissions or workspace changed since delegation.",
  busy: "Waiting for the originating chat to become idle (queue delivery).",
  usageLimited:
    "Waiting: the originating chat hit its usage limit. Delivery resumes once it is resumed.",
  reverting: "Waiting for the originating chat's checkpoint revert to finish.",
  revertedPastDelegation:
    "The originating chat was reverted to before this task was delegated; this result was not returned automatically. Open the child and send its result manually.",
  userStopped:
    "You stopped the delegating chat; this result was not returned automatically. Open the child.",
  userStoppedBeforeStart:
    "You stopped the delegating chat before this task's turn came: it stays paused and starts only if you resume it, and its result does not return automatically.",
  cold: "Waiting for another chat's session to start.",
  deliveryExpired:
    "Not delivered within 24 hours of its capture or of the originating chat's usage-limit reset (the chat stayed busy, usage-limited or out of scope, or Agent Control was disabled). Open the child.",
  rejectedRetry: "The originating chat rejected the update; retrying with its current state.",
  rejectedRepeatedly:
    "Return was rejected repeatedly. Open the child and send its result manually.",
  uncertain:
    "Dispatch outcome is unknown. Check the parent for the result before sending it manually; automatic retry could duplicate it.",
  temporary: "Temporary storage or delivery check failure; retrying automatically.",
  payloadMissing: "Saved return payload is unavailable. Inspect the child manually.",
} as const;

const dispatchingDetail = (count: number) =>
  `Submitting ${count} task update(s) to the originating chat.`;

const deliveredDetail = (record: CompletionReturnRecord, others: number) =>
  record.capture?.kind === "notice"
    ? `Notice (${record.capture.outcome}) sent to the originating chat.`
    : others > 0
      ? `Result returned to the originating chat (batched with ${others} other task(s)). Provider processing is separate from this dispatch receipt.`
      : "Result returned to the originating chat. Provider processing is separate from this dispatch receipt.";

type CapturedRecord = CompletionReturnRecord & { readonly capture: CompletionReturnCapture };
const isCaptured = (record: CompletionReturnRecord): record is CapturedRecord =>
  record.capture !== undefined && record.capture !== null;

/**
 * Upgrade pre-batching rows in memory. A legacy frozen command's text is exactly one rendered
 * section; a legacy dispatching row becomes a single-child batch with the legacy ids, so its
 * existing receipt settles it. Persisted with the row's next save.
 */
export function normalizeLegacyCompletionReturn(
  record: CompletionReturnRecord,
): CompletionReturnRecord {
  const legacy = record.command?.type === "thread.turn.start" ? record.command : null;
  if (!legacy || (record.status !== "ready" && record.status !== "dispatching")) return record;
  let next = record;
  if (!next.capture)
    next = {
      ...next,
      capture: {
        kind: "result",
        outcome: record.settled?.state === "error" ? "error" : "completed",
        capturedAt: record.updatedAt,
        section: legacy.message.text.slice(0, 60_000),
      },
    };
  if (record.status === "ready" && !record.batch) next = { ...next, command: null };
  if (record.status === "dispatching" && !record.batch)
    next = {
      ...next,
      batch: {
        commandId: legacy.commandId,
        messageId: legacy.message.messageId,
        anchorChildThreadId: record.childThreadId,
        childThreadIds: [record.childThreadId],
        attempt: 0,
        replays: 0,
        dispatchedAt: record.updatedAt,
        cold: false,
      },
    };
  return next;
}

/** Per-pass memo of the Stop checks: delegating messages, and which requests are capped. */
interface StopCache {
  readonly messages: Map<TurnId, MessageId | null>;
  readonly capped: Map<AgentControlProposalId, boolean>;
}
const stopCache = (): StopCache => ({ messages: new Map(), capped: new Map() });
const isCappedRequest = (proposal: Option.Option<AgentControlProposal>) =>
  Option.isSome(proposal) &&
  proposal.value.plan.kind === "createThreads" &&
  proposal.value.plan.maxConcurrent !== undefined;
/**
 * A remembered Stop check left this long unused belongs to a row that stopped waiting elsewhere
 * (`ryco_task_cancel`): a waiting row is checked every scan, at least once a minute.
 */
const STOP_CHECK_FORGET_MS = 10 * 60 * 1000;

interface ScanContext {
  readonly now: string;
  readonly nowMs: number;
  readonly settledCommands: Set<string>;
  /** Parent → oldest capturedAt among its ready rows seen this scan. */
  readonly candidates: Map<ThreadId, string>;
}

export const makeCompletionReturnDelivery = Effect.gen(function* () {
  const repository = yield* CompletionReturnRepository;
  const proposals = yield* AgentControlProposalRepository;
  const events = yield* AgentControlProposalEvents;
  const receipts = yield* OrchestrationCommandReceiptRepository;
  const projections = yield* ProjectionSnapshotQuery;
  const commands = yield* OrchestrationCommandApplication;
  const config = yield* Effect.serviceOption(ServerConfig);
  const policy = yield* AgentControlPolicy;
  const providers = yield* ProviderService;
  // Tasks on linked nodes are read over their link (`linkedChildReturns.ts`).
  const nodeLinks = yield* Effect.serviceOption(NodeLinks);
  // Idle, usage limit, revert and the cold-start budget: shared with every other server wake.
  const fence = yield* ServerWakeFence;
  const lock = yield* Semaphore.make(1);
  // All mutated only under `lock`.
  /** Child → its own unbound delegation wake, first seen by this process (nested hold). */
  const ownWakeSeen = new Map<ThreadId, { messageId: MessageId; firstSeenMs: number }>();
  /**
   * Wake message ids this process applied → scan time of the apply. The reactor only acts on
   * live events, so this process's reactor owns those starts; a wake an earlier process
   * applied and never started died with it. Pruned after WAITING_EXPIRY_MS plus a day: no
   * waiting row is older than that, and a row only looks at wakes delivered after it was created.
   */
  const wakesAppliedHere = new Map<MessageId, number>();
  /**
   * Waiting rows of unstarted tasks → the parent event sequence their Stop check read through, so
   * the next check reads only newer events, and when. Lost on restart (the next check reads it
   * all once). Dropped when the row's next status is not `waiting`, and after
   * `STOP_CHECK_FORGET_MS` without a check (a row `ryco_task_cancel` ended).
   */
  const waitingStopCheckedThrough = new Map<
    ThreadId,
    { readonly sequence: number; readonly checkedMs: number }
  >();
  /**
   * Child → when this process first saw its initial turn waiting on the person (an approval or a
   * question). Lost on restart, so a wait is timed again from the next scan; the notice itself is
   * recorded on the row and never sent twice.
   */
  const waitingOnYouSince = new Map<
    ThreadId,
    { readonly sinceMs: number; readonly checkedMs: number }
  >();
  /** Stall notices' texts and commands, loaded with the first notice this node sends. */
  const stallMessages = yield* Effect.cached(
    Effect.promise(() => import("../completionReturnStallMessages.ts")),
  );

  const publish = (proposalIds: Iterable<AgentControlProposalId>) =>
    Effect.forEach(
      new Set(proposalIds),
      (proposalId) => publishCompletionReturns({ repository, proposals, events }, proposalId),
      { discard: true },
    );
  const patch = (
    record: CompletionReturnRecord,
    fields: Partial<CompletionReturnRecord>,
    now: string,
    recheckMs = 2000,
  ): CompletionReturnRecord => ({
    ...record,
    ...fields,
    updatedAt: now,
    nextCheckAt: new Date(Date.parse(now) + recheckMs).toISOString(),
  });
  const visibleChange = (previous: CompletionReturnRecord, next: CompletionReturnRecord) =>
    previous.status !== next.status || previous.detail !== next.detail;
  const save = (
    record: CompletionReturnRecord,
    fields: Partial<CompletionReturnRecord>,
    now: string,
    recheckMs?: number,
  ) =>
    Effect.gen(function* () {
      const next = patch(record, fields, now, recheckMs);
      if (next.status !== "waiting") {
        waitingStopCheckedThrough.delete(next.childThreadId);
        waitingOnYouSince.delete(next.childThreadId);
      }
      if (!(yield* repository.save(record, next))) return false;
      if (visibleChange(record, next)) yield* publish([next.proposalId]);
      return true;
    });
  const saveAll = (
    pairs: ReadonlyArray<readonly [CompletionReturnRecord, CompletionReturnRecord]>,
  ) =>
    Effect.gen(function* () {
      if (pairs.length === 0) return true;
      if (!(yield* repository.saveAll(pairs))) return false;
      yield* publish(
        pairs
          .filter(([previous, next]) => visibleChange(previous, next))
          .map(([, n]) => n.proposalId),
      );
      return true;
    });
  const hold = (record: CompletionReturnRecord, now: string, detail?: string) =>
    save(record, detail === undefined ? {} : { detail }, now).pipe(Effect.asVoid);
  const holdAll = (rows: ReadonlyArray<CompletionReturnRecord>, now: string, detail?: string) =>
    Effect.forEach(rows, (row) => hold(row, now, detail), { discard: true });
  const finish = (
    record: CompletionReturnRecord,
    status: CompletionReturnRecord["status"],
    detail: string,
    now: string,
  ) => save(record, { status, detail }, now).pipe(Effect.asVoid);

  const readShell = (threadId: ThreadId) => projections.getThreadShellById(threadId);

  /** Returned artifacts are stored copies, which only the internal path applies. */
  const applyWake = (command: DelegationWakeCommand) =>
    isStoredAttachmentWake(command) ? commands.applyInternal(command) : commands.apply(command);

  /**
   * The child's own artifacts since it was delegated (never ones handed over to it), the
   * newest `MAX_RETURNED_ARTIFACTS` oldest first. Best effort: a result is never held for them.
   */
  const returnableArtifacts = (record: CompletionReturnRecord) =>
    Effect.gen(function* () {
      const read = projections.listThreadArtifactMessages;
      if (!read || Option.isNone(config)) return [];
      const messages = yield* read({
        threadId: record.childThreadId,
        limit: RETURNED_ARTIFACT_SCAN_LIMIT,
      });
      const refs: CompletionReturnArtifactRef[] = [];
      for (const message of messages) {
        if (message.role !== "assistant" || message.createdAt < record.createdAt) continue;
        const own = (message.attachments ?? []).filter(
          (attachment) => isPersistableChatAttachment(attachment) && !attachment.handoff,
        );
        // Newest message first; its attachments keep their order once reversed below.
        for (const attachment of own.toReversed())
          refs.push({ messageId: message.id, attachmentId: attachment.id ?? "" });
      }
      return refs.slice(0, MAX_RETURNED_ARTIFACTS).toReversed();
    }).pipe(Effect.catch(() => Effect.succeed<CompletionReturnArtifactRef[]>([])));

  /**
   * Copies the batch's returned artifacts into the parent, in batch order, up to one message's
   * worth. One that is gone or fails to copy is left out; the result section still names it.
   */
  const copyReturnedArtifacts = (
    parentThreadId: ThreadId,
    members: ReadonlyArray<CapturedRecord>,
  ) =>
    Effect.gen(function* () {
      const attachments: ChatAttachment[] = [];
      let omitted = 0;
      let bytes = 0;
      for (const row of members) {
        for (const ref of row.capture.artifacts ?? []) {
          if (Option.isNone(config) || !projections.getThreadMessageById) {
            omitted += 1;
            continue;
          }
          const message = yield* projections
            .getThreadMessageById({ threadId: row.childThreadId, messageId: ref.messageId })
            .pipe(Effect.catch(() => Effect.succeed(Option.none())));
          const attachment = Option.getOrUndefined(message)?.attachments?.find(
            (candidate) => candidate.id === ref.attachmentId,
          );
          if (
            attachments.length >= MAX_RETURNED_ARTIFACTS ||
            attachment === undefined ||
            !isPersistableChatAttachment(attachment) ||
            bytes + attachment.sizeBytes > PROVIDER_SEND_TURN_MAX_ATTACHMENT_TOTAL_BYTES
          ) {
            omitted += 1;
            continue;
          }
          const copied = yield* copyArtifactsToThread({
            attachmentsDir: config.value.attachmentsDir,
            sourceThreadId: row.childThreadId,
            targetThreadId: parentThreadId,
            artifacts: [{ messageId: ref.messageId, attachment }],
          }).pipe(Effect.catch(() => Effect.succeed<ReadonlyArray<ChatAttachment>>([])));
          if (copied.length === 0) {
            omitted += 1;
            continue;
          }
          attachments.push(...copied);
          bytes += attachment.sizeBytes;
        }
      }
      return { attachments, omitted };
    });
  /** Parent-side terminal cancel reasons (no wake). */
  const parentCancelDetail = (parent: Option.Option<OrchestrationThreadShell>) =>
    Effect.gen(function* () {
      if (Option.isNone(parent) || parent.value.archivedAt !== null) return DETAIL.parentGone;
      const worktreeId = parent.value.worktreeId;
      if (worktreeId && (yield* repository.worktreeArchived(worktreeId)))
        return DETAIL.parentWorktreeArchived;
      return null;
    });
  const isWakeMessage = (messageId: string | null | undefined) =>
    messageId?.startsWith(DELEGATION_WAKE_MESSAGE_PREFIX) ?? false;
  const isWakeTurn = (threadId: ThreadId, turnId: TurnId) =>
    repository
      .turnInfo(threadId, turnId)
      .pipe(Effect.map((turn) => isWakeMessage(turn?.pendingMessageId)));
  /** A live provider session in this process. A failed read counts as live: never release on uncertainty. */
  const sessionLive = (threadId: ThreadId) =>
    providers.getSession(threadId).pipe(
      Effect.map(Option.isSome),
      Effect.catch(() => Effect.succeed(true)),
    );
  const inScope = (record: CompletionReturnRecord, parent: OrchestrationThreadShell) =>
    serverWakeInScope(
      { runtimeMode: record.parentRuntimeMode, worktreePath: record.parentWorktreePath },
      parent,
    );

  /** The delegating message of a row's parent turn, cached per delivery pass. */
  const delegatingMessage = (cache: StopCache, record: CompletionReturnRecord) =>
    Effect.gen(function* () {
      const known = cache.messages.get(record.parentTurnId);
      if (known !== undefined) return known;
      const messageId = yield* repository.turnMessageId(record.parentThreadId, record.parentTurnId);
      cache.messages.set(record.parentTurnId, messageId);
      return messageId;
    });
  /** Whether a row's request is capped (`maxConcurrent`), cached per delivery pass. */
  const cappedRequest = (cache: StopCache, proposalId: AgentControlProposalId) =>
    Effect.gen(function* () {
      const known = cache.capped.get(proposalId);
      if (known !== undefined) return known;
      const capped = isCappedRequest(yield* proposals.getById({ proposalId }));
      cache.capped.set(proposalId, capped);
      return capped;
    });
  /**
   * Fill `sinceSequence` lazily with the delegating turn's own start, so a Stop pressed before
   * the child existed (an approval-gated request, say) still counts. Without a known start,
   * only wakes after the row's creation can be cohort turns, so the child's first event bounds
   * the scan just as well. Persisted with the row's next save.
   */
  const withStopBound = <R extends CompletionReturnRecord>(record: R, cache: StopCache) =>
    Effect.gen(function* () {
      if (record.sinceSequence !== undefined && record.sinceSequence !== null) return record;
      const delegating = yield* delegatingMessage(cache, record);
      const start =
        delegating === null
          ? null
          : yield* repository.turnStartSequence(record.parentThreadId, delegating);
      const sinceSequence =
        start ?? (yield* repository.firstEventSequence(record.childThreadId)) ?? 0;
      return { ...record, sinceSequence };
    });
  /**
   * §3.1 user stop of one row after `afterSequence`, decided in SQL (no shared limit can hide a
   * matching stop). A capped request's waiting tasks start after a Stop pressed before its
   * approval, so for its rows only later Stops count (`userStoppedAfterApproval`), whether the
   * task still waits for its slot or its result is due.
   */
  const userStopped = (row: CompletionReturnRecord, afterSequence: number, cache: StopCache) =>
    Effect.gen(function* () {
      if (row.nodeBudgeted || (yield* cappedRequest(cache, row.proposalId)))
        return yield* repository.userStoppedAfterApproval(row, afterSequence);
      return yield* repository.cohortUserStop({
        threadId: row.parentThreadId,
        sinceSequence: afterSequence,
        delegatingMessageId: yield* delegatingMessage(cache, row),
        wakesSince: row.createdAt,
      });
    });
  const userStoppedRows = (rows: ReadonlyArray<CompletionReturnRecord>, cache: StopCache) =>
    Effect.gen(function* () {
      const stopped = new Set<ThreadId>();
      for (const row of rows)
        if (yield* userStopped(row, row.sinceSequence ?? 0, cache)) stopped.add(row.childThreadId);
      return stopped;
    });

  /**
   * Why the parent cannot take a wake now, or null (`ServerWakeFence.holdReason`). Every
   * reason is a wait (save and retry), never a cancel and never a delivery attempt: the
   * decider would reject the wake for the same reason, and the reason ends on its own.
   * - A usage limit (usage-limits §5.2): an accepted turn start clears the limit, which only
   *   the user's resume or the auto-resume after the reset may do. The decider fences it too.
   * - Busy: the shared queued-turn idle predicate plus a pending start this process saw less
   *   than QUEUED_TURN_START_GRACE_MS ago (§3.1 parent idle).
   * A pending checkpoint revert is the third such wait, checked by `parentReverting` last,
   * right before a claim, because it reads the journal.
   */
  const parentHoldDetail = (parent: OrchestrationThreadShell, ctx: ScanContext) =>
    fence
      .holdReason(parent, ctx.nowMs)
      .pipe(
        Effect.map((hold) =>
          hold === "usage-limited" ? DETAIL.usageLimited : hold === "busy" ? DETAIL.busy : null,
        ),
      );

  /**
   * usage-limits §5.2: the newest known reset of a limit holding the parent, remembered on the
   * row so the delivery window still opens at the reset after the resume cleared the limit.
   */
  const limitResetFields = (
    record: CompletionReturnRecord,
    parent: OrchestrationThreadShell,
  ): Partial<CompletionReturnRecord> => {
    const resetAt = laterInstant(record.limitResetAt, applicableUsageLimit(parent)?.resetAt);
    return resetAt === undefined || resetAt === record.limitResetAt
      ? {}
      : { limitResetAt: resetAt };
  };

  /**
   * rollback-correctness's revert journal for this parent only, judged by the decider's own
   * pending rule: the decider rejects every turn start until the revert ends.
   */
  const parentReverting = (parentThreadId: ThreadId, ctx: ScanContext) =>
    fence.reverting(parentThreadId, ctx.nowMs);

  /**
   * §3.4: takes the cold slot of a wake that will start its parent's session, and hands it to
   * `onTaken` in the same uninterruptible step, so the caller's finalizer gives back every
   * slot it took. False when the shared budget is full.
   */
  const reserveColdSlot = (
    parentThreadId: ThreadId,
    messageId: MessageId,
    ctx: ScanContext,
    onTaken: () => void,
  ) =>
    Effect.uninterruptible(
      fence.reserveColdSlot(parentThreadId, messageId, ctx.nowMs).pipe(
        Effect.tap((taken) =>
          Effect.sync(() => {
            if (taken) onTaken();
          }),
        ),
      ),
    );

  /**
   * rollback-correctness §6.3: a revert that dropped the delegating turn rolled the request
   * back, so its return never wakes the parent; the row ends `blocked` and the user returns
   * it manually. A revert that kept the delegating turn only delays delivery (the
   * `parentReverting` hold). Decided per row: a batch may span delegating turns.
   */
  const withoutRevertedDelegations = <R extends CompletionReturnRecord>(
    parentThreadId: ThreadId,
    rows: ReadonlyArray<R>,
    now: string,
  ) =>
    Effect.gen(function* () {
      const kept: R[] = [];
      for (const row of rows) {
        const dropped = yield* repository.turnDroppedByRevert({
          threadId: parentThreadId,
          turnId: row.parentTurnId,
          sinceSequence: row.sinceSequence ?? 0,
        });
        if (dropped) yield* finish(row, "blocked", DETAIL.revertedPastDelegation, now);
        else kept.push(row);
      }
      return kept;
    });

  const capture = (
    record: CompletionReturnRecord,
    kind: CompletionReturnCapture["kind"],
    outcome: CompletionReturnOutcome,
    section: string,
    ctx: ScanContext,
    artifacts: ReadonlyArray<CompletionReturnArtifactRef> = [],
  ) =>
    Effect.gen(function* () {
      const saved = yield* save(
        record,
        {
          status: "ready",
          capture: {
            kind,
            outcome,
            capturedAt: ctx.now,
            section: section.slice(0, 60_000),
            ...(artifacts.length > 0 ? { artifacts } : {}),
          },
          command: null,
          detail: DETAIL.captured,
        },
        ctx.now,
      );
      if (saved) noteCandidate(ctx, record.parentThreadId, ctx.now);
    });
  const notice = (
    record: CompletionReturnRecord,
    outcome: CompletionReturnNoticeOutcome,
    ctx: ScanContext,
  ) => capture(record, "notice", outcome, renderCompletionNotice(record, outcome), ctx);
  const noteCandidate = (ctx: ScanContext, parentThreadId: ThreadId, capturedAt: string) => {
    const known = ctx.candidates.get(parentThreadId);
    if (known === undefined || capturedAt < known) ctx.candidates.set(parentThreadId, capturedAt);
  };

  // ── dispatch settlement ────────────────────────────────────────────────
  const settleBatch = (
    commandId: CommandId,
    ctx: ScanContext,
    options: {
      readonly replay: boolean;
      /** The batch command was applied during this scan, so an accepted wake starts now. */
      readonly applied: boolean;
      readonly trigger?: CompletionReturnRecord;
    },
  ) => {
    // The cold slot a replay of this call reserved; given back unless its wake was accepted.
    let reserved: { readonly threadId: ThreadId; readonly messageId: MessageId } | null = null;
    return Effect.gen(function* () {
      const now = ctx.now;
      let replay = options.replay;
      let applied = options.applied;
      let trigger = options.trigger;
      while (true) {
        const listed = (yield* repository.listBatch(commandId)).map(
          normalizeLegacyCompletionReturn,
        );
        const extra = trigger;
        const members =
          extra && !listed.some((row) => row.childThreadId === extra.childThreadId)
            ? [...listed, extra]
            : listed;
        const rows = members.filter(
          (row) => row.status === "dispatching" && row.batch?.commandId === commandId,
        );
        const batch = rows[0]?.batch;
        if (!batch) return;
        const receipt = yield* receipts.getByCommandId({ commandId });
        if (Option.isSome(receipt)) {
          if (receipt.value.status === "accepted") {
            const others = batch.childThreadIds.length - 1;
            // The frozen command only serves replays, which end here: drop it so delivered
            // rows stay small.
            const saved = yield* saveAll(
              rows.map(
                (row) =>
                  [
                    row,
                    patch(
                      row,
                      { status: "delivered", detail: deliveredDetail(row, others), command: null },
                      now,
                    ),
                  ] as const,
              ),
            );
            // The cold slot's grace runs from the apply that started the wake: a replay or
            // a late settle must not inherit the original claim time.
            if (saved && batch.cold)
              yield* fence.noteColdWake(
                rows[0]!.parentThreadId,
                batch.messageId,
                applied ? ctx.nowMs : Date.parse(batch.dispatchedAt),
              );
            return;
          }
          // Every member moves past the batch attempt, so any later batch with this anchor has
          // a fresh id. Blocking counts only the rejections a row itself took part in.
          const attempts = batch.attempt + 1;
          yield* saveAll(
            rows.map((row) => {
              const rejections = (row.rejections ?? 0) + 1;
              return [
                row,
                patch(
                  row,
                  {
                    ...(rejections >= MAX_DELIVERY_ATTEMPTS
                      ? { status: "blocked" as const, detail: DETAIL.rejectedRepeatedly }
                      : { status: "ready" as const, detail: DETAIL.rejectedRetry }),
                    batch: null,
                    command: null,
                    deliveryAttempts: attempts,
                    rejections,
                  },
                  now,
                ),
              ] as const;
            }),
          );
          return;
        }
        // No receipt: the command was not applied (its receipt commits with its events), so
        // replaying the frozen command with the same ids is safe.
        const anchor = rows.find((row) => row.childThreadId === batch.anchorChildThreadId);
        const frozen = anchor?.command?.type === "thread.turn.start" ? anchor.command : null;
        if (!frozen || batch.replays >= MAX_REPLAYS) {
          yield* saveAll(
            rows.map(
              (row) =>
                [row, patch(row, { status: "uncertain", detail: DETAIL.uncertain }, now)] as const,
            ),
          );
          return;
        }
        if (!replay) return yield* holdAll(rows, now);
        const parent = yield* readShell(rows[0]!.parentThreadId);
        const cancel = yield* parentCancelDetail(parent);
        if (cancel || Option.isNone(parent)) {
          yield* saveAll(
            rows.map(
              (row) =>
                [
                  row,
                  patch(row, { status: "cancelled", detail: cancel ?? DETAIL.parentGone }, now),
                ] as const,
            ),
          );
          return;
        }
        if (!(yield* policy.isEnabled)) return yield* holdAll(rows, now);
        // The parent's state changes before it can take the wake (a resume adds a user
        // message, a revert drops some), so the frozen command's guard would go stale and
        // spend a rejection. It was never applied (no receipt): wait as ready and rebuild.
        const releaseToReady = (members: ReadonlyArray<CompletionReturnRecord>, detail: string) =>
          saveAll(
            members.map(
              (row) =>
                [
                  row,
                  patch(
                    row,
                    {
                      status: "ready",
                      detail,
                      batch: null,
                      command: null,
                      ...limitResetFields(row, parent.value),
                    },
                    now,
                  ),
                ] as const,
            ),
          ).pipe(Effect.asVoid);
        const held = yield* parentHoldDetail(parent.value, ctx);
        if (held === DETAIL.busy) return yield* holdAll(rows, now);
        if (held !== null) return yield* releaseToReady(rows, held);
        // A replay re-joins the wake, so it passes the same user-stop and scope checks as a
        // new batch. The frozen command was never applied (no receipt), so releasing the
        // rows to `ready` cannot duplicate it: user-stopped rows end, the rest re-batch.
        const cache = stopCache();
        const bounded: CompletionReturnRecord[] = [];
        for (const row of rows) bounded.push(yield* withStopBound(row, cache));
        const stopped = yield* userStoppedRows(bounded, cache);
        if (stopped.size > 0 || bounded.some((row) => !inScope(row, parent.value))) {
          yield* saveAll(
            bounded.map(
              (row) =>
                [
                  row,
                  patch(
                    row,
                    {
                      ...(stopped.has(row.childThreadId)
                        ? { status: "cancelled" as const, detail: DETAIL.userStopped }
                        : { status: "ready" as const, detail: DETAIL.captured }),
                      batch: null,
                      command: null,
                    },
                    now,
                  ),
                ] as const,
            ),
          );
          return;
        }
        // §3.4: a replay that cold-starts the parent counts against the same budget.
        const { cold, budgetFull } = yield* fence.coldStart(parent.value.id, ctx.nowMs);
        if (cold && budgetFull) return yield* holdAll(bounded, now, DETAIL.cold);
        if (yield* parentReverting(parent.value.id, ctx))
          return yield* releaseToReady(bounded, DETAIL.reverting);
        // Taken before the apply: another server wake may take the last slot meanwhile.
        const parentId = parent.value.id;
        const messageId = frozen.message.messageId;
        if (
          cold &&
          !(yield* reserveColdSlot(parentId, messageId, ctx, () => {
            reserved = { threadId: parentId, messageId };
          }))
        )
          return yield* holdAll(bounded, now, DETAIL.cold);
        const replayed: CompletionReturnBatch = { ...batch, replays: batch.replays + 1, cold };
        if (
          !(yield* saveAll(
            bounded.map((row) => [row, patch(row, { batch: replayed }, now)] as const),
          ))
        )
          return;
        wakesAppliedHere.set(frozen.message.messageId, ctx.nowMs);
        yield* applyWake(frozen).pipe(Effect.catch(() => Effect.void));
        replay = false;
        applied = true;
        trigger = undefined;
      }
    }).pipe(
      Effect.ensuring(
        Effect.suspend(() =>
          reserved === null
            ? Effect.void
            : fence.releaseColdSlot(reserved.threadId, reserved.messageId),
        ),
      ),
    );
  };

  // ── capture ────────────────────────────────────────────────────────────
  const integrityMatches = (proposal: AgentControlProposal, record: CompletionReturnRecord) => {
    const origin = proposal.principal;
    return (
      proposal.plan.kind === "createThreads" &&
      proposal.plan.entries.some((entry) => entry.returnToOrigin) &&
      origin.kind === "provider-session" &&
      origin.threadId === record.parentThreadId &&
      origin.turnId === record.parentTurnId &&
      origin.runtimeSessionId === record.parentRuntimeSessionId &&
      origin.providerInstanceId === record.parentProviderInstanceId
    );
  };

  const advanceUnsettled = (
    record: CompletionReturnRecord,
    child: OrchestrationThreadShell,
    ctx: ScanContext,
  ) =>
    Effect.gen(function* () {
      if (yield* repository.startFailed(record.childThreadId, record.initialMessageId))
        return yield* notice(record, "start-failed", ctx);
      const initial = yield* repository.initialTurnId(record);
      const latestTurnId = child.latestTurn?.turnId ?? null;
      if (
        initial &&
        latestTurnId &&
        latestTurnId !== initial &&
        !(yield* isWakeTurn(child.id, latestTurnId))
      )
        return yield* notice(record, "advanced", ctx);
      const childBusy = child.session?.status === "running" || child.session?.status === "starting";
      if (!childBusy) {
        const sessionEnded =
          child.session?.status === "error" || child.session?.status === "stopped";
        const initialState = initial
          ? ((yield* repository.turnInfo(child.id, initial))?.state ?? null)
          : null;
        // Includes children interrupted by startup reconciliation; they are not resumed.
        if (sessionEnded || initialState === "interrupted" || initialState === "error")
          return yield* notice(record, "stopped", ctx);
      }
      // Never infer completion from a message/checkpoint; wait for ingestion's ack. A task that
      // stalls meanwhile tells its delegating chat once (`watchStall`).
      return yield* watchStall(record, yield* currentStall(record, child, initial, ctx), ctx);
    });

  /**
   * Why a task's initial run needs attention now, or null (Synara's worker health, adapted):
   * its first message went out and no turn took it, its turn waits on the person, or its
   * provider went quiet on it. Ryco never nudges, re-sends, interrupts or answers for it.
   */
  const currentStall = (
    record: CompletionReturnRecord,
    child: OrchestrationThreadShell,
    initial: TurnId | null,
    ctx: ScanContext,
  ) =>
    Effect.gen(function* () {
      const stall = (kind: CompletionReturnStallKind, sinceMs: number) => ({
        kind,
        since: new Date(sinceMs).toISOString(),
        forMs: ctx.nowMs - sinceMs,
      });
      if (initial === null) {
        waitingOnYouSince.delete(child.id);
        const sentMs = record.startedAt ? Date.parse(record.startedAt) : Number.NaN;
        return Number.isFinite(sentMs) && ctx.nowMs - sentMs >= STALL_NEVER_STARTED_MS
          ? stall("never-started", sentMs)
          : null;
      }
      if (child.session?.activeTurnId !== initial) {
        waitingOnYouSince.delete(child.id);
        return null;
      }
      if (child.hasPendingApprovals || child.hasPendingUserInput) {
        const sinceMs = waitingOnYouSince.get(child.id)?.sinceMs ?? ctx.nowMs;
        waitingOnYouSince.set(child.id, { sinceMs, checkedMs: ctx.nowMs });
        return ctx.nowMs - sinceMs >= STALL_WAITING_ON_YOU_MS
          ? stall("waiting-on-you", sinceMs)
          : null;
      }
      waitingOnYouSince.delete(child.id);
      const quietSince = yield* repository.silentTurnSince(child.id, initial);
      const quietMs = quietSince === null ? Number.NaN : Date.parse(quietSince);
      return Number.isFinite(quietMs) ? stall("silent", quietMs) : null;
    });

  /**
   * Records a stall episode on the row (at most `MAX_STALL_NOTICES` per task, one per episode),
   * offers its notice to the delegating chat, and clears the episode once the task moves again.
   * The row stays `waiting` throughout: a notice is never the task's result.
   */
  const watchStall = (
    record: CompletionReturnRecord,
    stall: {
      readonly kind: CompletionReturnStallKind;
      readonly since: string;
      readonly forMs: number;
    } | null,
    ctx: ScanContext,
  ) =>
    Effect.gen(function* () {
      const previous: CompletionReturnStallNotice = record.stallNotice ?? {
        count: 0,
        current: null,
      };
      let next = previous;
      if (stall === null) {
        if (previous.current !== null) next = { ...previous, current: null };
      } else if (previous.current?.kind !== stall.kind) {
        next =
          previous.count >= MAX_STALL_NOTICES
            ? { ...previous, current: { kind: stall.kind, since: stall.since, state: "dropped" } }
            : {
                count: previous.count + 1,
                current: { kind: stall.kind, since: stall.since, state: "pending" },
              };
      }
      if (stall !== null && next.current?.state === "pending") {
        const outcome = yield* sendStallNotice(record, next.count, stall, ctx);
        if (outcome !== "held") next = { ...next, current: { ...next.current, state: outcome } };
      }
      return yield* next === previous
        ? hold(record, ctx.now)
        : save(record, { stallNotice: next }, ctx.now).pipe(Effect.asVoid);
    });

  /**
   * One stall notice as its own wake, behind the same fence as results: the delegating chat must
   * be idle, in scope and not reverting, the delegating turn must not have been reverted away,
   * and its person must not have stopped it. A chat whose session ended takes a cold slot from the
   * shared budget, as a result does (a delegating chat is usually reaped long before a task has
   * waited on the person for five minutes). `held` retries on the next scan; `dropped` never
   * sends. Its ids are fixed per notice, so a retry after a restart or a lost receipt cannot send
   * it twice.
   */
  const sendStallNotice = (
    record: CompletionReturnRecord,
    notice: number,
    stall: { readonly kind: CompletionReturnStallKind; readonly forMs: number },
    ctx: ScanContext,
  ) => {
    let reserved: MessageId | null = null;
    return Effect.gen(function* () {
      const parent = yield* readShell(record.parentThreadId);
      if (Option.isNone(parent)) return "dropped" as const;
      if (!(yield* policy.isEnabled)) return "held" as const;
      if (!inScope(record, parent.value)) return "dropped" as const;
      if ((yield* parentHoldDetail(parent.value, ctx)) !== null) return "held" as const;
      const { cold, budgetFull } = yield* fence.coldStart(record.parentThreadId, ctx.nowMs);
      if (cold && budgetFull) return "held" as const;
      const cache = stopCache();
      const bounded = yield* withStopBound(record, cache);
      if (yield* userStopped(bounded, bounded.sinceSequence ?? 0, cache)) return "dropped" as const;
      if (
        yield* repository.turnDroppedByRevert({
          threadId: record.parentThreadId,
          turnId: record.parentTurnId,
          sinceSequence: bounded.sinceSequence ?? 0,
        })
      )
        return "dropped" as const;
      if (yield* parentReverting(record.parentThreadId, ctx)) return "held" as const;
      const { buildStallNoticeCommand, renderStallNotice } = yield* stallMessages;
      const command = buildStallNoticeCommand({
        parent: parent.value,
        latestUserMessageId: yield* fence.latestUserMessageId(record.parentThreadId),
        childThreadId: record.childThreadId,
        notice,
        section: renderStallNotice(record, stall.kind, stall.forMs),
        now: ctx.now,
      });
      const messageId = command.message.messageId;
      if (
        cold &&
        !(yield* reserveColdSlot(record.parentThreadId, messageId, ctx, () => {
          reserved = messageId;
        }))
      )
        return "held" as const;
      wakesAppliedHere.set(messageId, ctx.nowMs);
      const applied = yield* Effect.exit(commands.apply(command));
      if (Exit.isSuccess(applied)) {
        if (cold) yield* fence.noteColdWake(record.parentThreadId, messageId, ctx.nowMs);
        return "sent" as const;
      }
      // A rejection is final; a failure that left no receipt (a storage error) is retried with
      // the same ids on the next scan.
      const receipt = yield* receipts
        .getByCommandId({ commandId: command.commandId })
        .pipe(Effect.catch(() => Effect.succeed(Option.none())));
      if (Option.isSome(receipt) && receipt.value.status === "accepted") {
        if (cold) yield* fence.noteColdWake(record.parentThreadId, messageId, ctx.nowMs);
        return "sent" as const;
      }
      return Option.isSome(receipt) ? ("dropped" as const) : ("held" as const);
    }).pipe(
      // An accepted wake's slot was noted; any other outcome gives it back.
      Effect.ensuring(
        Effect.suspend(() =>
          reserved === null ? Effect.void : fence.releaseColdSlot(record.parentThreadId, reserved),
        ),
      ),
    );
  };

  /**
   * The child's own newest delegation wake (delivered after `record` began), when `settled`
   * does not reflect it yet:
   * - `pending`: delivered but not bound yet, and its start can still happen;
   * - `stopped`: it failed to start, or it is orphaned. The child will not process those
   *   results, so waiting is pointless;
   * - `none`: no such wake, or it bound (the turn checks cover it).
   *
   * A wake this process applied stays `pending` until it binds or fails: its start may sit
   * behind a slow reactor, worktree restore or provider start, and capture expiry bounds the
   * wait. Only a wake an earlier process applied can be orphaned (its reactor work died with
   * that process): once it stayed unbound for the queued-start grace of this process's scan
   * time while the child has no live or starting session.
   */
  const ownWakeState = (
    record: CompletionReturnRecord,
    child: OrchestrationThreadShell,
    ctx: ScanContext,
  ) =>
    Effect.gen(function* () {
      const messageId = yield* repository.latestDeliveredWake(child.id, record.createdAt);
      const state =
        messageId === null ? "absent" : yield* repository.wakeStartState(child.id, messageId);
      if (messageId === null || state === "bound" || state === "failed") {
        ownWakeSeen.delete(child.id);
        return state === "failed" ? ("stopped" as const) : ("none" as const);
      }
      if (wakesAppliedHere.has(messageId)) return "pending" as const;
      const seen = ownWakeSeen.get(child.id);
      const firstSeenMs = seen?.messageId === messageId ? seen.firstSeenMs : ctx.nowMs;
      if (seen?.messageId !== messageId) ownWakeSeen.set(child.id, { messageId, firstSeenMs });
      const childStarting =
        child.session?.status === "running" || child.session?.status === "starting";
      if (
        ctx.nowMs - firstSeenMs < QUEUED_TURN_START_GRACE_MS ||
        childStarting ||
        (yield* sessionLive(child.id))
      )
        return "pending" as const;
      ownWakeSeen.delete(child.id);
      return "stopped" as const;
    });

  const advanceSettled = (
    record: CompletionReturnRecord & {
      readonly settled: NonNullable<CompletionReturnRecord["settled"]>;
    },
    child: OrchestrationThreadShell,
    ctx: ScanContext,
  ) =>
    Effect.gen(function* () {
      const settled = record.settled;
      if (settled.state === "interrupted") return yield* notice(record, "interrupted", ctx);
      const latestTurnId = child.latestTurn?.turnId ?? null;
      if (latestTurnId !== null && latestTurnId !== settled.turnId) {
        const latest = yield* repository.turnInfo(child.id, latestTurnId);
        // Someone else's follow-up is not returned (§7), even when a later wake of the
        // child's own hides it.
        if (
          !isWakeMessage(latest?.pendingMessageId) ||
          (yield* repository.nonWakeTurnBetween(child.id, settled.turnId, null))
        )
          return yield* notice(record, "advanced", ctx);
        // Nested delegation: the child is working through its own delegated results, and
        // ingestion moves `settled` to the wake turn when it ends. A wake that ended without
        // that observation (startup reconciliation interrupted it, or its provider died)
        // never gets one once no provider session is left. That ends the child's work only
        // when nothing can wake it again: none of its own returns is outstanding and no newer
        // own wake is still pending.
        if (
          (latest?.state === "interrupted" || latest?.state === "error") &&
          !(yield* sessionLive(child.id)) &&
          !(yield* repository.hasOutstandingDelegations(child.id)) &&
          (yield* ownWakeState(record, child, ctx)) !== "pending"
        )
          return yield* notice(record, "stopped", ctx);
        return yield* hold(record, ctx.now, DETAIL.nested);
      }
      // Nested delegation: return the child's output after its own wakes, not "I delegated".
      if (yield* repository.hasOutstandingDelegations(child.id))
        return yield* hold(record, ctx.now, DETAIL.nested);
      const childBusy = child.session?.status === "running" || child.session?.status === "starting";
      const backgroundBusy =
        settled.backgroundPending || Boolean(child.backgroundLiveness) || childBusy;
      // Background work cannot outlive the provider session (this covers a restart).
      if (backgroundBusy && (yield* sessionLive(child.id))) return yield* hold(record, ctx.now);
      const output = yield* repository.output(child.id, settled.turnId);
      if (output.streaming > 0) return yield* hold(record, ctx.now);
      // Checked last, right before capture: a row held for background work or streaming
      // output does not re-read the delivered ledger every scan.
      const ownWake = yield* ownWakeState(record, child, ctx);
      if (ownWake === "stopped") return yield* notice(record, "stopped", ctx);
      if (ownWake === "pending") return yield* hold(record, ctx.now, DETAIL.nested);
      return yield* capture(
        record,
        "result",
        settled.state,
        renderCompletionReturn(record, output.text, {
          backgroundEnded: backgroundBusy,
          replyId: output.messageId,
        }),
        ctx,
        yield* returnableArtifacts(record),
      );
    });

  /**
   * A task on a linked node: read over its link, judged like a local task, captured with the
   * same result or notice. Unreachable, it is read again later; the time limit still applies.
   */
  const advanceLinked = (
    record: CompletionReturnRecord,
    linked: NonNullable<CompletionReturnRecord["linkedNode"]>,
    ctx: ScanContext,
  ) =>
    Effect.gen(function* () {
      const later = (fields: Partial<CompletionReturnRecord>) =>
        save(record, fields, ctx.now, LINKED_CHILD_CHECK_INTERVAL_MS).pipe(Effect.asVoid);
      if (Option.isNone(nodeLinks)) {
        return yield* later({ detail: "Linked nodes are unavailable on this node." });
      }
      const link = yield* nodeLinks.value.outboundFor(linked.environmentId);
      // The link was removed or replaced: nothing can follow the task any more.
      if (link === null || link.linkId !== linked.linkId)
        return yield* notice(record, "stopped", ctx);
      // Loaded with the first task delegated to a linked node, not at boot.
      const [{ observeLinkedChild }, { describeLinkedNodeFailure }] = yield* Effect.promise(() =>
        Promise.all([import("../linkedChildReturns.ts"), import("../linkedNodeReads.ts")]),
      );
      const observed = yield* Effect.result(
        nodeLinks.value.withPeer(linked.linkId, (client) => observeLinkedChild(client, record)),
      );
      if (observed._tag === "Failure") {
        return yield* later({
          detail:
            `${linked.label} could not be read (${describeLinkedNodeFailure(observed.failure)}); trying again.`.slice(
              0,
              500,
            ),
        });
      }
      const value = observed.success;
      switch (value.kind) {
        case "pending":
          return yield* later({
            detail: `Waiting for the task on ${linked.label} to finish.`.slice(0, 500),
            ...(value.turnId !== null && record.childTurnId === null
              ? { childTurnId: value.turnId }
              : {}),
          });
        case "archived":
        case "advanced":
        case "start-failed":
          return yield* notice(record, value.kind, ctx);
        case "interrupted":
          return yield* notice({ ...record, childTurnId: value.turnId }, "interrupted", ctx);
        case "settled": {
          const bound = { ...record, childTurnId: value.turnId };
          return yield* capture(
            bound,
            "result",
            value.state,
            renderCompletionReturn(bound, value.text, {
              linkedTurn: { state: value.state, turnId: value.turnId },
              replyId: value.replyId,
              partial: value.partial === true,
            }),
            ctx,
          );
        }
      }
    });

  const advanceWaiting = (waiting: CompletionReturnRecord, ctx: ScanContext) =>
    Effect.gen(function* () {
      const now = ctx.now;
      const cancel = yield* parentCancelDetail(yield* readShell(waiting.parentThreadId));
      if (cancel) return yield* finish(waiting, "cancelled", cancel, now);
      const proposal = yield* proposals.getById({ proposalId: waiting.proposalId });
      // Integrity first: never wake a chat a mismatched row merely claims to belong to.
      if (Option.isSome(proposal) && !integrityMatches(proposal.value, waiting))
        return yield* finish(waiting, "blocked", DETAIL.integrity, now);
      // The time limit runs from the task's first message, sent at once or when a capped
      // request's slot freed; remembered with the row's next save.
      const startedAt = waiting.startedAt ?? (yield* repository.initialMessageSentAt(waiting));
      let record =
        startedAt !== null && waiting.startedAt === undefined ? { ...waiting, startedAt } : waiting;
      if (waitingReturnExpired({ createdAt: record.createdAt, startedAt, nowMs: ctx.nowMs }))
        return yield* notice(record, "expired", ctx);
      if (Option.isNone(proposal) || FAILED_PROPOSAL_STATUSES.has(proposal.value.status))
        return yield* notice(record, "request-failed", ctx);
      if (proposal.value.status !== "completed") return yield* hold(record, now);
      if (record.linkedNode !== undefined)
        return yield* advanceLinked(record, record.linkedNode, ctx);
      // A task still waiting for its slot never starts once the person stopped the delegating
      // chat after approving the request (`userStopped`, as for its result). Each check reads
      // only the parent's events since the last one: waiting rows are looked at every few
      // seconds, a parent's history is long.
      if (startedAt === null) {
        const cache = stopCache();
        cache.capped.set(record.proposalId, isCappedRequest(proposal));
        record = yield* withStopBound(record, cache);
        const checked = waitingStopCheckedThrough.get(record.childThreadId);
        const latest = yield* repository.lastEventSequence(record.parentThreadId);
        const afterSequence = Math.max(record.sinceSequence ?? 0, checked?.sequence ?? 0);
        if (yield* userStopped(record, afterSequence, cache))
          return yield* finish(record, "cancelled", DETAIL.userStoppedBeforeStart, now);
        if (latest !== null)
          waitingStopCheckedThrough.set(record.childThreadId, {
            sequence: latest,
            checkedMs: ctx.nowMs,
          });
      } else {
        waitingStopCheckedThrough.delete(record.childThreadId);
      }
      const child = yield* readShell(record.childThreadId);
      if (Option.isNone(child) || child.value.archivedAt !== null)
        return yield* notice(record, "archived", ctx);
      if (child.value.projectId !== record.projectId)
        return yield* finish(record, "blocked", DETAIL.childProject, now);
      const settled = record.settled;
      return settled
        ? yield* advanceSettled({ ...record, settled }, child.value, ctx)
        : yield* advanceUnsettled(record, child.value, ctx);
    });

  const checkReady = (record: CompletionReturnRecord, ctx: ScanContext) =>
    Effect.gen(function* () {
      const parent = yield* readShell(record.parentThreadId);
      const cancel = yield* parentCancelDetail(parent);
      if (cancel) return yield* finish(record, "cancelled", cancel, ctx.now);
      if (!isCaptured(record))
        return yield* finish(record, "failed", DETAIL.payloadMissing, ctx.now);
      // A reset not yet remembered (the row was never held, say after a restart) counts too.
      const limitResetAt = laterInstant(
        record.limitResetAt,
        Option.isSome(parent) ? applicableUsageLimit(parent.value)?.resetAt : null,
      );
      if (ctx.nowMs > deliveryExpiresAtMs(record.capture.capturedAt, limitResetAt))
        return yield* finish(record, "failed", DETAIL.deliveryExpired, ctx.now);
      noteCandidate(ctx, record.parentThreadId, record.capture.capturedAt);
    });

  const processDue = (raw: CompletionReturnRecord, ctx: ScanContext) =>
    Effect.gen(function* () {
      const record = normalizeLegacyCompletionReturn(raw);
      if (record.status === "dispatching") {
        if (!record.batch) return yield* finish(record, "uncertain", DETAIL.uncertain, ctx.now);
        if (ctx.settledCommands.has(record.batch.commandId)) return;
        ctx.settledCommands.add(record.batch.commandId);
        return yield* settleBatch(record.batch.commandId, ctx, {
          replay: true,
          applied: false,
          trigger: record,
        });
      }
      if (record.status === "waiting") return yield* advanceWaiting(record, ctx);
      if (record.status === "ready") return yield* checkReady(record, ctx);
    });

  // ── delivery ───────────────────────────────────────────────────────────
  const deliverParent = (parentThreadId: ThreadId, ctx: ScanContext) => {
    // The cold slot this delivery reserved; given back unless its wake was accepted.
    let reserved: MessageId | null = null;
    return Effect.gen(function* () {
      const now = ctx.now;
      const rows = (yield* repository.listReadyForParent(parentThreadId))
        .map(normalizeLegacyCompletionReturn)
        .filter(isCaptured);
      if (rows.length === 0) return;
      const parent = yield* readShell(parentThreadId);
      const cancel = yield* parentCancelDetail(parent);
      if (cancel || Option.isNone(parent)) {
        for (const row of rows) yield* finish(row, "cancelled", cancel ?? DETAIL.parentGone, now);
        return;
      }
      // Every hold below remembers a limit's reset, whichever reason it shows.
      const holdRows = (held: ReadonlyArray<CompletionReturnRecord>, detail: string) =>
        Effect.forEach(
          held,
          (row) => save(row, { detail, ...limitResetFields(row, parent.value) }, now),
          { discard: true },
        );
      if (!(yield* policy.isEnabled)) return yield* holdRows(rows, DETAIL.disabled);
      const scoped = rows.filter((row) => inScope(row, parent.value));
      yield* holdRows(
        rows.filter((row) => !inScope(row, parent.value)),
        DETAIL.scope,
      );
      if (scoped.length === 0) return;
      const held = yield* parentHoldDetail(parent.value, ctx);
      if (held !== null) return yield* holdRows(scoped, held);

      // The user-stop decision is persisted as a terminal status, so later event retention
      // cannot undo it. sinceSequence only bounds the scan and is persisted lazily.
      const cache = stopCache();
      const bounded: CapturedRecord[] = [];
      for (const row of scoped) bounded.push(yield* withStopBound(row, cache));
      const stopped = yield* userStoppedRows(bounded, cache);
      for (const row of bounded)
        if (stopped.has(row.childThreadId))
          yield* finish(row, "cancelled", DETAIL.userStopped, now);
      const remaining = bounded.filter((row) => !stopped.has(row.childThreadId));
      if (remaining.length === 0) return;

      const { cold, budgetFull } = yield* fence.coldStart(parentThreadId, ctx.nowMs);
      if (cold && budgetFull) return yield* holdAll(remaining, now, DETAIL.cold);
      // Last before the claim: a journal read per wake, never per held scan.
      if (yield* parentReverting(parentThreadId, ctx))
        return yield* holdAll(remaining, now, DETAIL.reverting);
      const kept = yield* withoutRevertedDelegations(parentThreadId, remaining, now);
      if (kept.length === 0) return;

      const members = selectWakeBatch(kept);
      const anchor = members
        .map((row) => row.childThreadId)
        .reduce((min, id) => (compareCodeUnits(id, min) < 0 ? id : min));
      const attempt = Math.max(...members.map((row) => row.deliveryAttempts ?? 0));
      const wakeMessageId = delegationWakeIds(anchor, attempt).messageId;
      // Taken before the claim: another server wake may take the last slot meanwhile.
      if (
        cold &&
        !(yield* reserveColdSlot(parentThreadId, wakeMessageId, ctx, () => {
          reserved = wakeMessageId;
        }))
      )
        return yield* holdAll(kept, now, DETAIL.cold);
      // Copied under the parent's own ids before the claim; a retry links the same copies.
      const returned = yield* copyReturnedArtifacts(parentThreadId, members);
      const command = buildDelegationReturnCommand({
        parent: parent.value,
        latestUserMessageId: yield* fence.latestUserMessageId(parentThreadId),
        sections: members.map((row) => row.capture.section),
        anchorChildThreadId: anchor,
        attempt,
        now,
        attachments: returned.attachments,
        omittedArtifacts: returned.omitted,
      });
      const batch: CompletionReturnBatch = {
        commandId: command.commandId,
        messageId: command.message.messageId,
        anchorChildThreadId: anchor,
        childThreadIds: members.map((row) => row.childThreadId),
        attempt,
        replays: 0,
        dispatchedAt: now,
        cold,
      };
      const claimed = yield* repository.claimBatch(
        members.map(
          (row) =>
            [
              row,
              patch(
                row,
                {
                  status: "dispatching",
                  batch,
                  command: row.childThreadId === anchor ? command : null,
                  detail: dispatchingDetail(members.length),
                },
                now,
              ),
            ] as const,
        ),
      );
      // A concurrent acknowledgement or cancel won; the next scan re-reads.
      if (!claimed) return;
      yield* publish(members.map((row) => row.proposalId));
      wakesAppliedHere.set(command.message.messageId, ctx.nowMs);
      yield* applyWake(command).pipe(Effect.catch(() => Effect.void));
      yield* settleBatch(command.commandId, ctx, { replay: false, applied: true });
    }).pipe(
      // An accepted wake's slot was noted while settling; any other outcome gives it back.
      Effect.ensuring(
        Effect.suspend(() =>
          reserved === null ? Effect.void : fence.releaseColdSlot(parentThreadId, reserved),
        ),
      ),
    );
  };

  const scan = (now = new Date().toISOString()) =>
    lock.withPermit(
      Effect.gen(function* () {
        const ctx: ScanContext = {
          now,
          nowMs: Date.parse(now),
          settledCommands: new Set(),
          candidates: new Map(),
        };
        yield* fence.releaseColdSlots(ctx.nowMs);
        for (const [messageId, appliedMs] of wakesAppliedHere)
          if (ctx.nowMs - appliedMs > WAITING_EXPIRY_MS + CAPTURE_EXPIRY_MS)
            wakesAppliedHere.delete(messageId);
        for (const [childThreadId, checked] of waitingStopCheckedThrough)
          if (ctx.nowMs - checked.checkedMs > STOP_CHECK_FORGET_MS)
            waitingStopCheckedThrough.delete(childThreadId);
        // A row that ended elsewhere (`ryco_task_cancel`) while its task waited on the person.
        for (const [childThreadId, waiting] of waitingOnYouSince)
          if (ctx.nowMs - waiting.checkedMs > STOP_CHECK_FORGET_MS)
            waitingOnYouSince.delete(childThreadId);
        for (const record of yield* repository.listDue(now)) {
          yield* processDue(record, ctx).pipe(
            Effect.catch(() =>
              // Retry storage/projection failures without exposing raw causes or
              // overwriting a newer acknowledgement / dispatch claim.
              save(record, { detail: DETAIL.temporary }, now).pipe(
                Effect.asVoid,
                Effect.catch(() => Effect.void),
              ),
            ),
          );
        }
        const parents = [...ctx.candidates].toSorted(
          ([leftId, left], [rightId, right]) =>
            compareCodeUnits(left, right) || compareCodeUnits(leftId, rightId),
        );
        for (const [parentThreadId] of parents) {
          // One parent's failure never starves the others.
          yield* deliverParent(parentThreadId, ctx).pipe(
            Effect.catch(() =>
              repository.listReadyForParent(parentThreadId).pipe(
                Effect.flatMap((rows) => holdAll(rows, now, DETAIL.temporary)),
                Effect.catch(() => Effect.void),
              ),
            ),
          );
        }
      }),
    );
  return {
    scan,
    /** For tests: the unstarted rows whose Stop check is remembered. */
    stopChecksRemembered: () => waitingStopCheckedThrough.size,
  };
});
/** The shortest pause between scans, and the scan cadence while a pending row is held. */
const SCAN_MIN_DELAY_MS = 2_000;
/** The longest pause: an idle ledger is rescanned this often as a safety net. */
const SCAN_MAX_DELAY_MS = 60_000;

/**
 * How long to wait after a scan: until the earliest pending row is due, kept within
 * `[SCAN_MIN_DELAY_MS, SCAN_MAX_DELAY_MS]`. An unreadable ledger is retried at the short pause.
 */
const nextScanDelayMs = (repository: ScanLoopRepository) =>
  Effect.gen(function* () {
    const earliest = yield* repository.earliestPendingCheckAt();
    if (earliest === null) return SCAN_MAX_DELAY_MS;
    const untilDueMs = Date.parse(earliest) - (yield* Clock.currentTimeMillis);
    return Number.isFinite(untilDueMs)
      ? Math.min(SCAN_MAX_DELAY_MS, Math.max(SCAN_MIN_DELAY_MS, untilDueMs))
      : SCAN_MIN_DELAY_MS;
  }).pipe(Effect.catch(() => Effect.succeed(SCAN_MIN_DELAY_MS)));

type ScanLoopRepository = Pick<
  CompletionReturnRepository["Service"],
  "earliestPendingCheckAt" | "subscribeChanges"
>;

/**
 * Scans, then sleeps until the earliest pending row is due or the ledger changes, so an idle
 * node does not poll. A failed scan is logged and retried after the short pause. Changes made
 * while a scan runs are its own (holds, claims) and are not a reason to scan again: the pause
 * is computed from the ledger as the scan left it.
 */
export const runCompletionReturnScans = <E>(input: {
  readonly scan: Effect.Effect<unknown, E>;
  readonly repository: ScanLoopRepository;
}) =>
  Effect.gen(function* () {
    let changed = false;
    let wake: (() => void) | undefined;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        input.repository.subscribeChanges(() => {
          changed = true;
          wake?.();
        }),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
    const untilChanged = Effect.callback<void>((resume) => {
      wake = () => resume(Effect.void);
      if (changed) wake();
      return Effect.sync(() => {
        wake = undefined;
      });
    });
    return yield* Effect.forever(
      Effect.gen(function* () {
        const failed = yield* input.scan.pipe(
          Effect.as(false),
          Effect.catch(() =>
            Effect.logWarning("Completion return recovery will retry.").pipe(Effect.as(true)),
          ),
        );
        changed = false;
        const delayMs = failed ? SCAN_MIN_DELAY_MS : yield* nextScanDelayMs(input.repository);
        yield* Effect.race(Effect.sleep(delayMs), untilChanged);
      }),
    );
  }).pipe(Effect.scoped);

export class CompletionReturnDelivery extends Context.Service<
  CompletionReturnDelivery,
  Effect.Success<typeof makeCompletionReturnDelivery>
>()("ryco/agentControl/CompletionReturnDelivery") {}
export const CompletionReturnDeliveryLive = Layer.effect(
  CompletionReturnDelivery,
  Effect.gen(function* () {
    const delivery = yield* makeCompletionReturnDelivery;
    const repository = yield* CompletionReturnRepository;
    const startup = yield* ServerRuntimeStartup;
    yield* Effect.forkScoped(
      startup.awaitCommandReady.pipe(
        Effect.andThen(
          runCompletionReturnScans({
            scan: Effect.suspend(() => delivery.scan()),
            repository,
          }),
        ),
      ),
    );
    return delivery;
  }),
);
