import type { EnvironmentId, ScopedThreadRef, ThreadId, TurnId } from "@ryco/contracts";
import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";
import { scopeThreadRef, scopedThreadKey } from "../../scoped.ts";
import { deriveThreadActivityStatus } from "./threadActivityStatus.ts";
import {
  isArchivedThreadStub,
  type SidebarThreadOrStub,
  type SidebarThreadSummary,
} from "./types.ts";

export type ThreadNotificationKind =
  | "approval"
  | "input"
  | "plan-ready"
  | "completed"
  | "failed"
  | "stopped";

export interface ThreadNotificationEvent {
  readonly id: string;
  readonly groupKey: string;
  readonly ref: ScopedThreadRef;
  readonly kind: ThreadNotificationKind;
  readonly title: string;
  readonly turnId: TurnId | null;
  /**
   * An approval alert's approval (the newest waiting, `pendingApprovalRequestId`): an action
   * tapped on the alert answers this one only. Null for other kinds and from older nodes.
   */
  readonly approvalRequestId: string | null;
  readonly sequence: number;
  /** Opaque lifecycle token; revalidate with isCurrent immediately before delivery. */
  readonly generation: object;
}

type ThreadState = {
  readonly fingerprint: string;
  readonly terminalSeen: string | null;
  readonly notificationId: string | null;
};
type EnvironmentState = {
  readonly generation: object;
  sequence: number;
  readonly baselineSequence: number;
  readonly seenAtSequence: Set<ThreadId>;
  readonly threads: Map<ThreadId, ThreadState>;
};

export interface ThreadNotificationProjectorInput {
  readonly readGeneration: (environmentId: EnvironmentId) => object | null;
  /**
   * The Inbox's snooze rule, `isThreadSnoozed` from `@ryco/shared/threadSnooze`.
   * Passed in rather than imported, so a client that loads its alerts lazily
   * shares the copy its shell already loaded.
   */
  readonly isSnoozed: (thread: SidebarThreadSummary, nowMs: number) => boolean;
  /**
   * The title an alert shows for the thread, read when the alert is made; the thread's own title
   * when absent. Sharing mode names a private thread "Private thread" (`threadTitleWhileSharing`).
   */
  readonly presentTitle?: ((thread: SidebarThreadSummary) => string) | undefined;
}

function describe(
  thread: SidebarThreadSummary,
  nowMs: number,
  isSnoozed: ThreadNotificationProjectorInput["isSnoozed"],
) {
  const activity = deriveThreadActivityStatus(thread);
  const terminal = thread.latestTurn?.state;
  const terminalKey =
    terminal === "completed" || terminal === "error" || terminal === "interrupted"
      ? JSON.stringify([thread.latestTurn!.turnId, terminal])
      : null;
  const suppressed = thread.archivedAt !== null || isSnoozed(thread, nowMs);
  // A hidden thread, and one settled while it worked, finish quietly (T3 Code #21105, #18606);
  // their requests and failures still alert.
  const quietCompletion =
    thread.hiddenAt != null ||
    thread.settleWhenIdleAt != null ||
    thread.settledOverride === "settled";
  let kind: ThreadNotificationKind | null = null;
  // A completion that finished quietly is seen: it never alerts later, when the thread comes back.
  let quiet = false;
  if (!suppressed) {
    if (activity === "approval" || activity === "input" || activity === "plan-ready")
      kind = activity;
    else if (activity === "idle" && thread.latestTurn?.completedAt) {
      if (terminal === "completed") {
        if (quietCompletion) quiet = true;
        else kind = "completed";
      }
      if (terminal === "error") kind = "failed";
      // Ended before it finished: the provider exited or aborted it, or someone
      // pressed Stop. The shell does not say which; the alert policy decides.
      if (terminal === "interrupted") kind = "stopped";
    }
  }
  // An approval alert is about one approval: a newer one waiting in the same turn alerts on its
  // own, even when the earlier one still waits or was answered within the same update.
  const approvalRequestId = kind === "approval" ? (thread.pendingApprovalRequestId ?? null) : null;
  return {
    kind,
    terminalKey,
    suppressed,
    quiet,
    approvalRequestId,
    fingerprint: JSON.stringify([kind, thread.latestTurn?.turnId ?? null, approvalRequestId]),
  };
}

/**
 * Pure projection of accepted shell transitions, with no OS or network delivery.
 * The connection lifecycle supplies a token only for a current synchronized shell.
 * Every connection attempt/resnapshot must baseline silently before observing live
 * thread updates. A resumed stream must baseline its already accepted local shell
 * before replaying updates; stale or absent baselines never produce notifications.
 */
export function createThreadNotificationProjector(input: ThreadNotificationProjectorInput) {
  const environments = new Map<EnvironmentId, EnvironmentState>();
  const validSequence = (sequence: number) => Number.isSafeInteger(sequence) && sequence >= 0;
  const current = (environmentId: EnvironmentId, generation: object) => {
    const state = environments.get(environmentId);
    return input.readGeneration(environmentId) === generation && state?.generation === generation
      ? state
      : null;
  };
  // One accepted shell envelope can update multiple normalized thread rows.
  // Fence old envelopes globally and duplicate rows within the current envelope.
  const advance = (state: EnvironmentState, sequence: number, threadId: ThreadId): boolean => {
    if (!validSequence(sequence) || sequence <= state.baselineSequence || sequence < state.sequence)
      return false;
    if (sequence > state.sequence) {
      state.sequence = sequence;
      state.seenAtSequence.clear();
    }
    if (state.seenAtSequence.has(threadId)) return false;
    state.seenAtSequence.add(threadId);
    return true;
  };
  return {
    baseline(inputBaseline: {
      readonly environmentId: EnvironmentId;
      readonly generation: object;
      readonly sequence: number;
      /**
       * An archived stub gets no baseline: whatever it shows once a full shell
       * replaces it (unarchive, open) is its first observation, which never notifies.
       */
      readonly threads: ReadonlyArray<SidebarThreadOrStub>;
      readonly nowMs: number;
    }): void {
      const { environmentId, generation, sequence, threads, nowMs } = inputBaseline;
      if (input.readGeneration(environmentId) !== generation || !validSequence(sequence)) return;
      const previous = environments.get(environmentId);
      if (previous?.generation === generation && previous.sequence > sequence) return;
      const baseline = new Map<ThreadId, ThreadState>();
      for (const thread of threads) {
        if (thread.environmentId !== environmentId || isArchivedThreadStub(thread)) continue;
        const state = describe(thread, nowMs, input.isSnoozed);
        baseline.set(thread.id, {
          fingerprint: state.fingerprint,
          terminalSeen: state.terminalKey,
          notificationId: null,
        });
      }
      environments.set(environmentId, {
        generation,
        sequence,
        baselineSequence: sequence,
        seenAtSequence: new Set(),
        threads: baseline,
      });
    },
    observe(update: {
      readonly generation: object;
      readonly sequence: number;
      readonly thread: SidebarThreadSummary;
      readonly nowMs: number;
    }): ThreadNotificationEvent | null {
      const { generation, sequence, thread, nowMs } = update;
      const state = current(thread.environmentId, generation);
      if (!state || !advance(state, sequence, thread.id)) return null;
      const previous = state.threads.get(thread.id);
      const next = describe(thread, nowMs, input.isSnoozed);
      const terminalNotification =
        next.kind === "completed" || next.kind === "failed" || next.kind === "stopped";
      const shouldNotify =
        previous !== undefined &&
        next.kind !== null &&
        next.fingerprint !== previous.fingerprint &&
        (!terminalNotification || next.terminalKey !== previous.terminalSeen);
      const notificationId = shouldNotify
        ? JSON.stringify([thread.environmentId, thread.id, sequence, next.kind])
        : next.fingerprint === previous?.fingerprint
          ? previous.notificationId
          : null;
      state.threads.set(thread.id, {
        fingerprint: next.fingerprint,
        terminalSeen:
          !previous ||
          next.suppressed ||
          next.quiet ||
          terminalNotification ||
          next.kind === "plan-ready"
            ? next.terminalKey
            : previous.terminalSeen,
        notificationId,
      });
      if (!shouldNotify || next.kind === null) return null;
      const ref = Object.freeze(scopeThreadRef(thread.environmentId, thread.id));
      return Object.freeze({
        id: notificationId!,
        groupKey: scopedThreadKey(ref),
        ref,
        kind: next.kind,
        // A notice outlives the chat it is about: it never says what a temporary one is called.
        title: thread.temporary
          ? TEMPORARY_THREAD_TITLE
          : (input.presentTitle?.(thread) ?? thread.title),
        turnId: thread.latestTurn?.turnId ?? null,
        approvalRequestId: next.approvalRequestId,
        sequence,
        generation,
      });
    },
    /** Fence already queued events when reconnects or resolved requests overtake delivery. */
    isCurrent(event: ThreadNotificationEvent): boolean {
      const state = current(event.ref.environmentId, event.generation);
      return state?.threads.get(event.ref.threadId)?.notificationId === event.id;
    },
    remove(inputRemove: {
      readonly environmentId: EnvironmentId;
      readonly generation: object;
      readonly sequence: number;
      readonly threadId: ThreadId;
    }): void {
      const state = current(inputRemove.environmentId, inputRemove.generation);
      if (!state || !advance(state, inputRemove.sequence, inputRemove.threadId)) return;
      state.threads.delete(inputRemove.threadId);
    },
    clear: (environmentId: EnvironmentId) => {
      environments.delete(environmentId);
    },
    reset: () => {
      environments.clear();
    },
  };
}
