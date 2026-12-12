import { assert, describe, it } from "@effect/vitest";
import {
  AgentControlProposalId,
  MessageId,
  OrchestrationDispatchCommandError,
  ProviderInstanceId,
  ThreadId,
  type AgentControlOperation,
  type AgentControlOperationStatus,
  type AgentControlProposal,
  type AgentControlProposalStreamProposalEvent,
  type ClientOrchestrationCommand,
  type FollowUpQueueHold,
  type OrchestrationEvent,
  type OrchestrationReadModel,
  type OrchestrationThreadShell,
  type QueuedFollowUp,
} from "@ryco/contracts";
import { Effect, Fiber, Option, PubSub, Queue, Stream } from "effect";
import { TestClock } from "effect/testing";

import {
  DELEGATION_SLOT_CAUSE_PREFIX,
  cancelledTaskEntryIds,
  delegationSlotCancelCommandId,
  delegationSlotHold,
  heldOnlyForDelegationSlot,
  noUserMessageSent,
  occupiesNodeDelegationSlot,
} from "../orchestration/delegationSlotHold.ts";
import type { CompletionReturnRecord } from "../persistence/Layers/AgentControlCompletionReturns.ts";
import {
  cancelledByDelegatingChat,
  DELEGATED_TASK_CANCEL_DETAIL,
  noLongerAwaited,
} from "./delegatedTaskControl.ts";
import { threadsQueuedAtBoot } from "../orchestration/Layers/ServerQueueDrain.ts";
import { anyLiveTaskWaitsForSlot } from "./Layers/AgentControlDelegationSlots.ts";
import {
  delegationGivenUpCommandId,
  DELEGATION_GIVEN_UP_CAUSE_PREFIX,
  delegationGivenUpHold,
  delegationSlotReleaseCommandId,
  freeSlots,
  isDelegationSlotWakeEvent,
  makeDelegationSlots,
  runDelegationSlots,
  waitingRequestIds,
  type DelegationSlotDeps,
} from "./delegationSlotRuntime.ts";
import { DELEGATION_GIVEN_UP_CAUSE_PREFIX as SHARED_GIVEN_UP_CAUSE_PREFIX } from "@ryco/shared/delegationSlot";

const proposalId = AgentControlProposalId.make("proposal-capped");
const slotKey = `delegation-slot:${proposalId}`;
const givenUpKey = `delegation-given-up:${proposalId}`;
const CODEX = ProviderInstanceId.make("codex");
const at = "2026-10-29T10:00:00.000Z";
const taskId = (index: number) => ThreadId.make(`thread-task-${index}`);
const PARENT = ThreadId.make("thread-parent");

type Resume = Extract<ClientOrchestrationCommand, { type: "thread.queue.resume" }>;
type Remove = Extract<ClientOrchestrationCommand, { type: "thread.queue.remove" }>;
type HoldRecord = Parameters<DelegationSlotDeps["recordHold"]>[0];

const firstMessage = (index: number): QueuedFollowUp => ({
  messageId: MessageId.make(`message-agent-control-op-create-${index}`),
  text: `task ${index}`,
  attachments: [],
  modelSelection: { instanceId: CODEX, model: "gpt-5.6" },
  runtimeMode: "auto",
  interactionMode: "default",
  createdAt: at,
  updatedAt: at,
  revision: 1,
  status: "queued",
  author: "agent",
});

interface Task {
  readonly id: ThreadId;
  deletedAt: string | null;
  archivedAt: string | null;
  /** The session runs, starts, asks, or its start has not bound yet. */
  busy: boolean;
  /** The delegating chat cancelled its return with `ryco_task_cancel`. */
  cancelled: boolean;
  /** Its return's status otherwise (the chat's Stop, archive or delete; its time limit). */
  returnStatus?: CompletionReturnRecord["status"];
  /** What its shell shows besides its id (a goal, its latest turn). */
  shell?: Partial<OrchestrationThreadShell>;
  /** Its first message was sent (it has a user message). */
  sent: boolean;
  queue: { entries: QueuedFollowUp[]; hold: FollowUpQueueHold | null } | undefined;
}

/**
 * A capped request on fakes: the first `cap` tasks started (busy), the rest wait with their first
 * message held for the slot. Resumes act like the engine and the decider: a seen command id
 * replays its receipt, only acknowledged causes are released, the last one ends the hold.
 */
const world = (input: {
  readonly cap: number | undefined;
  readonly count: number;
  readonly nodeLimit?: number;
  /** Split the tasks into two independently completed proposals. */
  readonly splitAt?: number;
}) => {
  const secondId = AgentControlProposalId.make("proposal-second");
  const proposalOf = (index: number) =>
    index < (input.splitAt ?? input.count) ? proposalId : secondId;
  const budget = { limit: input.nodeLimit ?? null };
  const tasks: Task[] = Array.from({ length: input.count }, (_, index) => {
    const waits = input.nodeLimit !== undefined || (input.cap !== undefined && index >= input.cap);
    return {
      id: taskId(index),
      deletedAt: null,
      archivedAt: null,
      busy: !waits,
      cancelled: false,
      sent: !waits,
      queue: waits
        ? {
            entries: [firstMessage(index)],
            hold: { ...delegationSlotHold(proposalOf(index), input.cap ?? "machine"), heldAt: at },
          }
        : undefined,
    };
  });
  const task = (index: number) => tasks[index]!;
  const dispatched: Resume[] = [];
  const removals: Remove[] = [];
  const receipts = new Map<string, "accepted" | "rejected">();
  /** Resumes of these tasks are refused (in Trash at that moment, say). */
  const refuse = new Set<ThreadId>();
  const operation = { status: "completed" as AgentControlOperationStatus };
  const reads = { proposals: 0, operations: 0 };
  let loseReply = false;
  let loseRemoval = false;
  const known = { proposal: true };
  /** The delegating chat; `stopped`: the person stopped it after the request's approval. */
  const parent = { state: "live" as "live" | "archived" | "gone", stopped: false };
  const holdRecords: HoldRecord[] = [];

  const thread = (entry: Task) => ({
    id: entry.id,
    createdAt: at,
    lineage: { relationship: "delegated", parentThreadId: PARENT, rootThreadId: PARENT },
    session: entry.busy ? { status: "running" } : null,
    deletedAt: entry.deletedAt,
    archivedAt: entry.archivedAt,
    followUpQueue: entry.queue,
    messages: entry.sent ? [{ id: `first-of-${entry.id}`, role: "user" }] : [],
  });

  const deps: DelegationSlotDeps = {
    nodeLimit: Effect.sync(() => budget.limit),
    occupiesNodeSlot: occupiesNodeDelegationSlot,
    readModel: Effect.sync(
      () => ({ threads: tasks.map(thread) }) as unknown as OrchestrationReadModel,
    ),
    findThread: (threads, id) => threads.find((candidate) => candidate.id === id),
    subscribeDomainEvents: Effect.die("not used"),
    getThreadShellById: (id) =>
      Effect.sync(() =>
        id === PARENT
          ? parent.state === "gone"
            ? Option.none()
            : Option.some({
                id,
                archivedAt: parent.state === "archived" ? at : null,
              } as unknown as OrchestrationThreadShell)
          : tasks.some((entry) => entry.id === id)
            ? Option.some({
                id,
                ...tasks.find((entry) => entry.id === id)!.shell,
              } as unknown as OrchestrationThreadShell)
            : Option.none(),
      ),
    // The fence: busy while the session works, or while an unheld queue waits to send.
    holdReason: (shell) =>
      Effect.sync(() => {
        const entry = tasks.find((candidate) => candidate.id === shell.id)!;
        const waiting =
          entry.queue !== undefined && entry.queue.hold === null && entry.queue.entries.length > 0;
        return entry.busy || waiting ? "busy" : null;
      }),
    getProposal: (id) =>
      Effect.sync(() => {
        reads.proposals += 1;
        return known.proposal &&
          (id === proposalId || (input.splitAt !== undefined && id === secondId))
          ? Option.some({
              proposalId: id,
              principal: { kind: "provider-session" },
              plan: {
                kind: "createThreads",
                entries: [],
                ...(input.cap === undefined ? {} : { maxConcurrent: input.cap }),
              },
            } as unknown as AgentControlProposal)
          : Option.none();
      }),
    getOperation: (id) =>
      Effect.sync(() => {
        reads.operations += 1;
        return known.proposal &&
          (id === proposalId || (input.splitAt !== undefined && id === secondId))
          ? Option.some({
              status: operation.status,
              state: {
                completedSteps: input.nodeLimit === undefined ? [] : ["turn-queued:0"],
                resources: {
                  ownedThreadIds: tasks
                    .filter((_, index) => proposalOf(index) === id)
                    .map((entry) => entry.id),
                },
              },
            } as unknown as AgentControlOperation)
          : Option.none();
      }),
    dispatch: (command) =>
      Effect.suspend(() => {
        const entry = tasks.find((candidate) => candidate.id === command.threadId)!;
        if (command.type === "thread.queue.remove") {
          removals.push(command);
          if (loseRemoval) {
            return Effect.fail(new OrchestrationDispatchCommandError({ message: "lost" }));
          }
          if (receipts.has(command.commandId)) return Effect.succeed({ sequence: 1 });
          receipts.set(command.commandId, "accepted");
          const left = (entry.queue?.entries ?? []).filter(
            (queued) => !command.messageIds.includes(queued.messageId),
          );
          // An emptied queue loses its hold too.
          entry.queue = left.length === 0 ? undefined : { ...entry.queue!, entries: left };
          return Effect.succeed({ sequence: 1 });
        }
        dispatched.push(command);
        const receipt = receipts.get(command.commandId);
        if (receipt !== undefined) {
          return receipt === "accepted"
            ? Effect.succeed({ sequence: 1 })
            : Effect.fail(new OrchestrationDispatchCommandError({ message: "refused" }));
        }
        if (refuse.has(entry.id)) {
          receipts.set(command.commandId, "rejected");
          return Effect.fail(new OrchestrationDispatchCommandError({ message: "refused" }));
        }
        receipts.set(command.commandId, "accepted");
        const hold = entry.queue?.hold;
        if (entry.queue !== undefined && hold != null) {
          const left = hold.causeKeys.filter((key) => !command.acknowledgeCauseKeys.includes(key));
          entry.queue.hold = left.length === 0 ? null : { ...hold, causeKeys: left };
        }
        return loseReply
          ? Effect.fail(new OrchestrationDispatchCommandError({ message: "reply lost" }))
          : Effect.succeed({ sequence: 1 });
      }),
    // The decider: the hold takes the replaced causes' place in one event; an empty queue keeps
    // none. A seen command id replays its receipt.
    recordHold: (command) =>
      Effect.sync(() => {
        holdRecords.push(command);
        if (receipts.has(command.commandId)) return { sequence: 1 };
        receipts.set(command.commandId, "accepted");
        const queue = tasks.find((candidate) => candidate.id === command.threadId)!.queue;
        if (queue === undefined || queue.entries.length === 0) return { sequence: 1 };
        const kept = (queue.hold?.causeKeys ?? []).filter(
          (key) => !(command.replacesCauseKeys ?? []).includes(key),
        );
        queue.hold = {
          reason: command.hold.reason,
          detail: command.hold.detail,
          causeKeys: [...kept, ...command.hold.causeKeys],
          heldAt: queue.hold?.heldAt ?? at,
        };
        return { sequence: 1 };
      }),
    causePrefix: DELEGATION_SLOT_CAUSE_PREFIX,
    getCompletionReturn: (id) =>
      Effect.sync(() => {
        const index = tasks.findIndex((entry) => entry.id === id);
        return {
          status: task(index).returnStatus ?? (task(index).cancelled ? "cancelled" : "waiting"),
          detail: task(index).cancelled ? DELEGATED_TASK_CANCEL_DETAIL : "Waiting.",
          initialMessageId: firstMessage(index).messageId,
          parentThreadId: PARENT,
        } as CompletionReturnRecord;
      }),
    noLongerAwaited,
    cancelledByDelegatingChat,
    waitingGivenUp: () => Effect.sync(() => parent.stopped),
    cancelCommandId: delegationSlotCancelCommandId,
    noUserMessageSent,
    cancelledTaskEntryIds,
  };

  /** A released task's drain sent its message: the queue empties and the session works. */
  const started = (index: number) => {
    task(index).queue = undefined;
    task(index).busy = true;
    task(index).sent = true;
  };
  /** Accepted releases, in order. */
  const released = () =>
    dispatched
      .filter((command) => receipts.get(command.commandId) === "accepted")
      .filter(
        (command, index, all) =>
          all.findIndex((other) => other.commandId === command.commandId) === index,
      )
      .map((command) => command.threadId as string);
  return {
    tasks,
    budget,
    task,
    deps,
    dispatched,
    released,
    started,
    reads,
    known,
    removals,
    holdRecords,
    refuse,
    operation,
    parent,
    loseReply: (value: boolean) => (loseReply = value),
    loseRemoval: (value: boolean) => (loseRemoval = value),
  };
};

/** A person's goal the server pursues, on a task whose turn ended cleanly at second 1. */
const goalShell = {
  goal: {
    status: "active",
    synchronization: { state: "unsupported" },
    updatedAt: "1970-01-01T00:00:00.000Z",
  },
  archivedAt: null,
  lineage: null,
  interactionMode: "default",
  hasActionableProposedPlan: false,
  latestTurn: {
    turnId: "turn-1",
    state: "completed",
    completedAt: "1970-01-01T00:00:01.000Z",
  },
} as unknown as Partial<OrchestrationThreadShell>;

describe("delegation slots", () => {
  it.effect("shares the node budget across batches and recovers pending starts after restart", () =>
    Effect.gen(function* () {
      const w = world({ cap: undefined, count: 4, nodeLimit: 2, splitAt: 1 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.operation.status = "running";
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      w.operation.status = "completed";
      w.loseReply(true);
      yield* slots.pass;
      w.loseReply(false);
      assert.deepEqual(w.released(), [taskId(0), taskId(1)]);
      // The first task has no waiting siblings. It still occupies a slot while draining,
      // and then once bound, even though its request has left the waiting set.
      const restarted = yield* makeDelegationSlots(w.deps);
      yield* restarted.pass;
      w.started(0);
      w.started(1);
      yield* restarted.pass;
      assert.deepEqual(w.released(), [taskId(0), taskId(1)]);
      w.task(0).busy = false;
      yield* restarted.pass;
      assert.deepEqual(w.released(), [taskId(0), taskId(1), taskId(2)]);
      w.budget.limit = 1;
      w.task(1).busy = false;
      yield* restarted.pass;
      assert.deepEqual(w.released(), [taskId(0), taskId(1), taskId(2)]);
      w.budget.limit = null;
      yield* restarted.pass;
      assert.deepEqual(w.released(), [taskId(0), taskId(1), taskId(2), taskId(3)]);
    }),
  );

  it.effect("keeps the request limit and cancellation when the machine has free slots", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 4, nodeLimit: 3, splitAt: 2 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(2).cancelled = true;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(0), taskId(3)]);
      assert.deepEqual(
        w.removals.map((entry) => entry.threadId),
        [taskId(2)],
      );
      w.started(0);
      w.parent.stopped = true;
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.task(1).queue?.hold?.causeKeys, [givenUpKey]);
      assert.deepEqual(w.released(), [taskId(0), taskId(3)]);
    }),
  );

  it.effect("counts the provider-binding gap but excludes roots, forks and archived chats", () =>
    Effect.gen(function* () {
      const w = world({ cap: undefined, count: 1, nodeLimit: 1 });
      w.started(0);
      const thread = (yield* w.deps.readModel).threads[0]!;
      const now = Date.parse(at);
      const sent = {
        ...thread,
        session: null,
        messages: [{ ...thread.messages[0]!, createdAt: at }],
      };
      assert.isTrue(occupiesNodeDelegationSlot(sent, now));
      assert.isFalse(occupiesNodeDelegationSlot(sent, now + 5 * 60_000));
      assert.isFalse(occupiesNodeDelegationSlot({ ...thread, lineage: null }, now));
      assert.isFalse(
        occupiesNodeDelegationSlot(
          { ...thread, lineage: { ...thread.lineage!, relationship: "forked" } },
          now,
        ),
      );
      assert.isFalse(occupiesNodeDelegationSlot({ ...thread, archivedAt: at }, now));
    }),
  );

  it.effect("a task that stops working releases exactly the next waiting one", () =>
    Effect.gen(function* () {
      const w = world({ cap: 2, count: 4 });
      const slots = yield* makeDelegationSlots(w.deps);
      yield* slots.pass;
      // Both slots are taken: nothing is released.
      assert.deepEqual(w.released(), []);
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(2)]);
      assert.deepEqual(w.dispatched[0], {
        type: "thread.queue.resume",
        commandId: w.dispatched[0]!.commandId,
        threadId: taskId(2),
        // Only the slot's own cause.
        acknowledgeCauseKeys: [slotKey],
        createdAt: w.dispatched[0]!.createdAt,
      });
      assert.match(
        w.dispatched[0]!.commandId,
        /^delegation-slot-release:proposal-capped:thread-task-2:[0-9a-f]{8}:1$/u,
      );
      // Released and not sent yet, then sent: it holds the slot either way.
      yield* slots.pass;
      w.started(2);
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(2)]);
      w.task(1).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(2), taskId(3)]);
    }),
  );

  it.effect("never runs more than the cap: each free slot releases one task, in entry order", () =>
    Effect.gen(function* () {
      const w = world({ cap: 2, count: 6 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(0).busy = false;
      w.task(1).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(2), taskId(3)]);
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(2), taskId(3)]);
      const working = w.tasks.filter(
        (entry) => entry.busy || (entry.queue !== undefined && entry.queue.hold === null),
      );
      assert.lengthOf(working, 2);
    }),
  );

  it.effect(
    "an archived, trashed or deleted task frees its slot; a gone waiting one never starts",
    () =>
      Effect.gen(function* () {
        const w = world({ cap: 2, count: 5 });
        const slots = yield* makeDelegationSlots(w.deps);
        // Archived while it still ran.
        w.task(0).archivedAt = at;
        // The next waiting task went to Trash (deleted, kept): it is skipped.
        w.task(2).deletedAt = at;
        yield* slots.pass;
        assert.deepEqual(w.released(), [taskId(3)]);
        w.started(3);
        w.task(1).deletedAt = at;
        yield* slots.pass;
        assert.deepEqual(w.released(), [taskId(3), taskId(4)]);
      }),
  );

  it.effect("a person's own Resume takes a slot", () =>
    Effect.gen(function* () {
      const w = world({ cap: 2, count: 4 });
      const slots = yield* makeDelegationSlots(w.deps);
      // The person resumed task 2 by hand (every cause it showed), and it runs.
      w.task(2).queue!.hold = null;
      w.started(2);
      w.task(0).busy = false;
      yield* slots.pass;
      // Tasks 1 and 2 work: task 3 keeps waiting.
      assert.deepEqual(w.released(), []);
      w.task(1).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(3)]);
    }),
  );

  it.effect(
    "only the slot's cause is released: another hold stays, and that task does not count",
    () =>
      Effect.gen(function* () {
        const w = world({ cap: 1, count: 3 });
        const slots = yield* makeDelegationSlots(w.deps);
        w.task(1).queue!.hold = {
          ...w.task(1).queue!.hold!,
          causeKeys: [slotKey, `paused:${at}`],
        };
        w.task(0).busy = false;
        yield* slots.pass;
        assert.deepEqual(w.released(), [taskId(1)]);
        assert.deepEqual(w.task(1).queue?.hold?.causeKeys, [`paused:${at}`]);
        // Paused by the person, it does not run: the next pass gives the slot to task 2.
        yield* slots.pass;
        assert.deepEqual(w.released(), [taskId(1), taskId(2)]);
      }),
  );

  it.effect("a restart rebuilds the request, its tasks and its cap from persisted state", () =>
    Effect.gen(function* () {
      const w = world({ cap: 2, count: 4 });
      const before = yield* makeDelegationSlots(w.deps);
      yield* before.pass;
      assert.strictEqual(w.reads.proposals, 1);
      // A new process: nothing in memory, the same queues, operation and plan.
      w.task(0).busy = false;
      const after = yield* makeDelegationSlots(w.deps);
      yield* after.pass;
      assert.strictEqual(w.reads.proposals, 2);
      assert.deepEqual(w.released(), [taskId(2)]);
      assert.deepEqual(
        waitingRequestIds((yield* w.deps.readModel).threads, DELEGATION_SLOT_CAUSE_PREFIX),
        [proposalId],
      );
    }),
  );

  it.effect("a replay never releases twice", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(0).busy = false;
      // The release went through but its reply was lost.
      w.loseReply(true);
      yield* slots.pass;
      w.loseReply(false);
      assert.deepEqual(w.released(), [taskId(1)]);
      // The next pass, and a restarted process, see task 1 released: nothing is sent again.
      yield* slots.pass;
      yield* (yield* makeDelegationSlots(w.deps)).pass;
      assert.deepEqual(w.released(), [taskId(1)]);
      // Another attempt, under its own id, acknowledges a cause that is gone: nothing changes.
      w.task(1).queue!.hold = {
        reason: "paused",
        detail: null,
        causeKeys: ["paused:x"],
        heldAt: at,
      };
      yield* w.deps.dispatch({
        type: "thread.queue.resume",
        commandId: delegationSlotReleaseCommandId(proposalId, taskId(1), "later:1"),
        threadId: taskId(1),
        acknowledgeCauseKeys: [slotKey],
        createdAt: at,
      });
      assert.deepEqual(w.task(1).queue?.hold?.causeKeys, ["paused:x"]);
    }),
  );

  it.effect("a task cancelled while it waits never starts and frees nothing", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const slots = yield* makeDelegationSlots(w.deps);
      // ryco_task_cancel took task 1's first message out of its queue.
      w.task(1).cancelled = true;
      yield* w.deps.dispatch({
        type: "thread.queue.remove",
        commandId: delegationSlotCancelCommandId(proposalId, taskId(1)),
        threadId: taskId(1),
        messageIds: [firstMessage(1).messageId],
        createdAt: at,
      });
      assert.isUndefined(w.task(1).queue);
      // Task 0 still works: the cancelled task freed no slot.
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(2)]);
      w.started(2);
      w.task(2).busy = false;
      yield* slots.pass;
      yield* (yield* makeDelegationSlots(w.deps)).pass;
      assert.deepEqual(w.released(), [taskId(2)]);
      assert.isUndefined(w.task(1).queue);
    }),
  );

  it.effect(
    "a waiting task its chat stopped, archived or deleted, or that ran out of time, never starts",
    () =>
      Effect.gen(function* () {
        const w = world({ cap: 1, count: 4 });
        const slots = yield* makeDelegationSlots(w.deps);
        // The person stopped the delegating chat (or archived or deleted it): its return was
        // cancelled. Task 2's return expired after 7 days of waiting.
        w.task(1).returnStatus = "cancelled";
        w.task(2).returnStatus = "ready";
        w.task(0).busy = false;
        yield* slots.pass;
        // Neither starts; the slot goes to task 3. Their messages stay queued, held for the
        // person's Resume instead of a slot.
        assert.deepEqual(w.released(), [taskId(3)]);
        assert.deepEqual(w.removals, []);
        for (const index of [1, 2]) {
          assert.lengthOf(w.task(index).queue?.entries ?? [], 1);
          assert.deepEqual(w.task(index).queue?.hold, {
            ...delegationGivenUpHold(proposalId),
            heldAt: at,
          });
        }
      }),
  );

  it.effect("a given-up task waits for a person's Resume, and no pass looks at it again", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(1).returnStatus = "cancelled";
      yield* slots.pass;
      // Its slot's cause became a hold of its own, in one command: nothing waits for a slot any
      // more, so a restart does not load the runtime. Nor does it add its own hold: the queue
      // already waits for the person, and its banner keeps saying why.
      assert.deepEqual(
        w.holdRecords.map((command) => [command.commandId, command.replacesCauseKeys]),
        [[delegationGivenUpCommandId(proposalId, taskId(1)), [slotKey]]],
      );
      assert.deepEqual(w.task(1).queue?.hold?.causeKeys, [givenUpKey]);
      const { threads } = yield* w.deps.readModel;
      assert.deepEqual(waitingRequestIds(threads, DELEGATION_SLOT_CAUSE_PREFIX), []);
      assert.isFalse(anyLiveTaskWaitsForSlot(threads));
      assert.isFalse(heldOnlyForDelegationSlot(w.task(1).queue?.hold));
      assert.deepEqual(threadsQueuedAtBoot(threads), []);
      assert.include(
        delegationGivenUpHold(proposalId).detail ?? "",
        "Its chat stopped waiting for it",
      );
      // The person resumes it by hand: the drain sends it, and no pass holds it again.
      yield* w.deps.dispatch({
        type: "thread.queue.resume",
        commandId: delegationSlotReleaseCommandId(proposalId, taskId(1), "person"),
        threadId: taskId(1),
        acknowledgeCauseKeys: [givenUpKey],
        createdAt: at,
      });
      yield* slots.passRequest((yield* w.deps.readModel).threads, proposalId, 0);
      yield* (yield* makeDelegationSlots(w.deps)).passRequest(
        (yield* w.deps.readModel).threads,
        proposalId,
        0,
      );
      assert.isNull(w.task(1).queue?.hold);
    }),
  );

  it.effect("a Stop after approval gives waiting tasks up before a freed slot starts one", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const slots = yield* makeDelegationSlots(w.deps);
      // The person stopped the delegating chat; the delivery has not marked the returns yet when
      // the running task ends.
      w.parent.stopped = true;
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      for (const index of [1, 2])
        assert.deepEqual(w.task(index).queue?.hold?.causeKeys, [givenUpKey]);
    }),
  );

  it.effect("a released task not sent yet is held again once the chat is stopped", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
      // The drain has not sent it (the cold-start budget is full, say) when the person stops the
      // chat: it is held again before the drain can, and the next task is given up too.
      assert.isNull(w.task(1).queue?.hold);
      w.parent.stopped = true;
      yield* slots.pass;
      assert.deepEqual(w.task(1).queue?.hold?.causeKeys, [givenUpKey]);
      assert.deepEqual(w.task(2).queue?.hold?.causeKeys, [givenUpKey]);
      assert.deepEqual(w.released(), [taskId(1)]);
    }),
  );

  it.effect("holds the last released task too, when no other task of the request waits", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
      // Nothing of the request waits for a slot any more, but task 1 is not sent yet when the
      // person stops the chat: its return says it stays paused, so it must not start on its own.
      assert.isNull(w.task(1).queue?.hold);
      w.parent.stopped = true;
      yield* slots.pass;
      assert.deepEqual(w.task(1).queue?.hold?.causeKeys, [givenUpKey]);
      assert.deepEqual(w.released(), [taskId(1)]);
    }),
  );

  it.effect("releases no slot once the delegating chat was archived or deleted", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(0).busy = false;
      // Archived moments ago: its returns are not marked yet, and no waiting task starts.
      w.parent.state = "archived";
      yield* slots.pass;
      w.parent.state = "gone";
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      // Restored: the slot is free again.
      w.parent.state = "live";
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
    }),
  );

  it.effect("a task whose goal continues keeps its slot through the goal's grace", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      // A person's goal on a task an integration created (not a delegated child), whose provider
      // does not pursue goals: its turn just ended cleanly, and the goal starts the next one
      // after its grace.
      w.task(0).busy = false;
      w.task(0).shell = goalShell;
      const slots = yield* makeDelegationSlots(w.deps);
      yield* TestClock.adjust("10 seconds");
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      // No next turn came (its provider has no Agent Control tools, say): the slot frees.
      yield* TestClock.adjust("1 minute");
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
    }),
  );

  it.effect("a goal's grace counts from when its task is first idle, not from its turn's end", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      w.task(0).shell = goalShell;
      const slots = yield* makeDelegationSlots(w.deps);
      // Background work keeps the task busy for two minutes after its turn ended.
      yield* TestClock.adjust("2 minutes");
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      // Now idle: the goal's grace starts only now, and its next turn follows within it.
      w.task(0).busy = false;
      yield* slots.pass;
      yield* TestClock.adjust("50 seconds");
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      // Busy again (the goal's turn was held), then idle: a fresh grace.
      w.task(0).busy = true;
      yield* slots.pass;
      w.task(0).busy = false;
      yield* TestClock.adjust("20 seconds");
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      yield* TestClock.adjust("1 minute");
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
    }),
  );

  it.effect("a cancel whose removal was lost is finished by a pass, also after a restart", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      // The return was cancelled, but the removal never landed (a restart in between).
      w.task(1).cancelled = true;
      w.loseRemoval(true);
      w.task(0).busy = false;
      yield* (yield* makeDelegationSlots(w.deps)).pass;
      // Skipped: the slot goes to task 2, and the pass tried the cancel's own removal.
      assert.deepEqual(w.released(), [taskId(2)]);
      assert.deepEqual(
        w.removals.map((command) => command.commandId),
        [delegationSlotCancelCommandId(proposalId, taskId(1))],
      );
      assert.include(w.task(1).queue?.hold?.causeKeys ?? [], slotKey);
      // Restarted: still never started, and this time the removal lands.
      w.loseRemoval(false);
      w.started(2);
      w.task(2).busy = false;
      yield* (yield* makeDelegationSlots(w.deps)).pass;
      assert.deepEqual(w.released(), [taskId(2)]);
      assert.isUndefined(w.task(1).queue);
      assert.deepEqual(
        w.removals.map((command) => command.messageIds),
        [[firstMessage(1).messageId], [firstMessage(1).messageId]],
      );
    }),
  );

  it.effect(
    "releases nothing until the request's operation completed, and never after it failed",
    () =>
      Effect.gen(function* () {
        const w = world({ cap: 1, count: 3 });
        const slots = yield* makeDelegationSlots(w.deps);
        w.task(0).busy = false;
        // Still creating its tasks, or rolled back after a restart cut it off.
        for (const status of ["running", "compensating"] as const) {
          w.operation.status = status;
          yield* slots.pass;
        }
        assert.deepEqual(w.released(), []);
        w.operation.status = "failed";
        yield* slots.pass;
        const reads = w.reads.operations;
        yield* slots.pass;
        // A failed request is settled for good: no more reads, no release.
        assert.strictEqual(w.reads.operations, reads);
        assert.deepEqual(w.released(), []);
        // A completed one releases (a new process reads it afresh).
        w.operation.status = "completed";
        yield* (yield* makeDelegationSlots(w.deps)).pass;
        assert.deepEqual(w.released(), [taskId(1)]);
      }),
  );

  it.effect("a refused release does not block later attempts", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const slots = yield* makeDelegationSlots(w.deps);
      w.task(0).busy = false;
      // Refused once (the task was in Trash at that moment); the engine keeps the receipt.
      w.refuse.add(taskId(1));
      yield* slots.pass;
      assert.deepEqual(w.released(), []);
      w.refuse.delete(taskId(1));
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
      assert.notStrictEqual(w.dispatched[0]!.commandId, w.dispatched[1]!.commandId);
    }),
  );

  it.effect("a cancelled task with other queued entries never starts; the agent's go too", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const agentFollowUp = { ...firstMessage(1), messageId: MessageId.make("agent-follow-up") };
      const personEntry = {
        ...firstMessage(1),
        messageId: MessageId.make("person-entry"),
        author: "user" as const,
      };
      w.task(1).queue!.entries.push(agentFollowUp, personEntry);
      w.task(1).cancelled = true;
      // The cancel took only the first message out (as before this fix).
      w.task(1).queue!.entries.shift();
      w.task(0).busy = false;
      const slots = yield* makeDelegationSlots(w.deps);
      yield* slots.pass;
      // Never released: the slot goes to task 2, and the agent's follow-up leaves too.
      assert.deepEqual(w.released(), [taskId(2)]);
      assert.deepEqual(
        w.removals.map((command) => command.messageIds.map(String)),
        [["agent-follow-up"]],
      );
      assert.deepEqual(
        w.task(1).queue?.entries.map((entry) => String(entry.messageId)),
        ["person-entry"],
      );
      // The person's entry waits for their Resume, no longer for a slot.
      assert.deepEqual(w.task(1).queue?.hold?.causeKeys, [givenUpKey]);
      w.started(2);
      w.task(2).busy = false;
      yield* slots.pass;
      yield* (yield* makeDelegationSlots(w.deps)).pass;
      assert.deepEqual(w.released(), [taskId(2)]);
    }),
  );

  it.effect("an archived waiting task does not keep its request polled", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      w.task(1).archivedAt = at;
      const slots = yield* makeDelegationSlots(w.deps);
      yield* slots.pass;
      assert.strictEqual(w.reads.operations, 0);
      assert.deepEqual(
        waitingRequestIds((yield* w.deps.readModel).threads, DELEGATION_SLOT_CAUSE_PREFIX),
        [],
      );
      // Back from the archive, it waits again.
      w.task(1).archivedAt = null;
      w.task(0).busy = false;
      yield* slots.pass;
      assert.deepEqual(w.released(), [taskId(1)]);
    }),
  );

  it.effect("leaves holds alone when the request is unknown or not capped", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      w.known.proposal = false;
      w.task(0).busy = false;
      yield* (yield* makeDelegationSlots(w.deps)).pass;
      assert.deepEqual(w.released(), []);
    }),
  );

  it.effect("passes when a capped request's creation completes", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 2 });
      w.operation.status = "running";
      w.task(0).busy = false;
      const domain = yield* PubSub.unbounded<OrchestrationEvent>();
      const proposals = yield* Queue.unbounded<AgentControlProposalStreamProposalEvent>();
      const fiber = yield* runDelegationSlots({
        ...w.deps,
        subscribeDomainEvents: Effect.map(PubSub.subscribe(domain), Stream.fromSubscription),
        proposalChanges: Stream.fromQueue(proposals),
      }).pipe(Effect.forkChild);
      const settle = Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* settle;
      assert.deepEqual(w.released(), []);
      w.operation.status = "completed";
      yield* Queue.offer(proposals, {
        version: 1,
        type: "proposal",
        revision: 1,
        proposal: {
          status: "completed",
          plan: { kind: "createThreads", entries: [], maxConcurrent: 1 },
        },
      } as unknown as AgentControlProposalStreamProposalEvent);
      yield* settle;
      assert.deepEqual(w.released(), [taskId(1)]);
      yield* Fiber.interrupt(fiber);
    }),
  );

  it.effect("passes once at start and again after a task's session event", () =>
    Effect.gen(function* () {
      const w = world({ cap: 1, count: 3 });
      const pubsub = yield* PubSub.unbounded<OrchestrationEvent>();
      const fiber = yield* runDelegationSlots({
        ...w.deps,
        subscribeDomainEvents: Effect.map(PubSub.subscribe(pubsub), Stream.fromSubscription),
      }).pipe(Effect.forkChild);
      const settle = Effect.repeat(Effect.yieldNow, { times: 50 });
      yield* settle;
      assert.deepEqual(w.released(), []);
      w.task(0).busy = false;
      yield* PubSub.publish(pubsub, {
        type: "thread.session-set",
        aggregateKind: "thread",
        aggregateId: taskId(0),
        payload: {},
      } as unknown as OrchestrationEvent);
      yield* settle;
      assert.deepEqual(w.released(), [taskId(1)]);
      yield* Fiber.interrupt(fiber);
    }),
  );
});

describe("delegation slot rules", () => {
  it("frees a slot for each task fewer than the cap that works", () => {
    const tasks = [
      { state: "working" as const },
      { state: "idle" as const },
      { state: "waiting" as const },
      { state: "gone" as const },
      { state: "cancelled" as const },
      { state: "waiting" as const },
    ];
    assert.strictEqual(freeSlots(tasks, 3), 2);
    assert.strictEqual(freeSlots(tasks, 1), 0);
  });

  it("wakes on what can end a task's work, not on its progress", () => {
    const event = (type: string, payload: unknown = {}) =>
      ({ type, aggregateKind: "thread", aggregateId: taskId(0), payload }) as OrchestrationEvent;
    assert.isTrue(isDelegationSlotWakeEvent(event("thread.session-set")));
    assert.isTrue(isDelegationSlotWakeEvent(event("thread.archived")));
    assert.isTrue(isDelegationSlotWakeEvent(event("thread.queue-released")));
    assert.isTrue(
      isDelegationSlotWakeEvent(
        event("thread.activity-appended", { activity: { kind: "provider.turn.start.failed" } }),
      ),
    );
    assert.isFalse(
      isDelegationSlotWakeEvent(event("thread.activity-appended", { activity: { kind: "tool" } })),
    );
    assert.isFalse(isDelegationSlotWakeEvent(event("thread.message-sent")));
  });

  it("a restart holds every left queue but one that waits for a slot or was given up", () => {
    const thread = (id: string, causeKeys: ReadonlyArray<string> | null) => ({
      id: ThreadId.make(id),
      followUpQueue: {
        entries: [firstMessage(0)],
        hold: causeKeys === null ? null : { reason: "paused", detail: null, causeKeys, heldAt: at },
      },
    });
    const threads = [
      thread("unheld", null),
      thread("slot", [slotKey]),
      thread("slot-and-paused", [slotKey, "paused:x"]),
      thread("paused", ["paused:x"]),
      // Already paused until the person resumes it: a restart hold would only relabel its
      // banner "Paused after Ryco restarted".
      thread("given-up", [givenUpKey]),
      thread("given-up-and-paused", [givenUpKey, "paused:x"]),
    ] as unknown as OrchestrationReadModel["threads"];
    assert.deepEqual(threadsQueuedAtBoot(threads), [
      "unheld",
      "slot-and-paused",
      "paused",
      "given-up-and-paused",
    ]);
    // The lazily loaded runtime keeps its own copy of the shared prefix.
    assert.strictEqual(DELEGATION_GIVEN_UP_CAUSE_PREFIX, SHARED_GIVEN_UP_CAUSE_PREFIX);
    assert.isTrue(heldOnlyForDelegationSlot({ causeKeys: [slotKey] }));
    assert.isFalse(heldOnlyForDelegationSlot({ causeKeys: [] }));
    assert.isFalse(heldOnlyForDelegationSlot(null));
  });

  it("loads the runtime for a live waiting task only", () => {
    const thread = (archivedAt: string | null, deletedAt: string | null) => ({
      archivedAt,
      deletedAt,
      followUpQueue: {
        entries: [firstMessage(1)],
        hold: { reason: "paused", detail: null, causeKeys: [slotKey], heldAt: at },
      },
    });
    const threads = (...list: ReadonlyArray<ReturnType<typeof thread>>) =>
      list as unknown as OrchestrationReadModel["threads"];
    assert.isTrue(anyLiveTaskWaitsForSlot(threads(thread(null, null))));
    assert.isFalse(anyLiveTaskWaitsForSlot(threads(thread(at, null), thread(null, at))));
  });

  it("names the slot in the hold the person sees", () => {
    assert.deepEqual(delegationSlotHold(proposalId, 2), {
      reason: "paused",
      detail: "Waiting for a free slot: this request runs at most 2 tasks at once.",
      causeKeys: [slotKey],
    });
    assert.include(delegationSlotHold(proposalId, 1).detail, "at most 1 task at once");
  });
});
