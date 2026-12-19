/**
 * Delegated-return transitions on the proposal stream, as issue #1370 measures them: five
 * `createThreads` proposals with ten returning entries each (50 returns), every return moving
 * waiting → ready → dispatching → delivered through the real publisher
 * (`publishCompletionReturns`), the real change feed and the real per-subscriber WS mapping,
 * encoded and decoded with the wire schema, then applied by the shared client reducer.
 *
 * `RYCO_RETURN_RECEIPT_BENCH=1` also prints the measured numbers as JSON.
 */
import {
  AgentControlProposalId,
  AgentControlProposalStreamEventView,
  AgentControlRequestId,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type AgentControlProposal,
  type AgentControlProposalQueue,
  type AgentControlProposalStreamEvent,
  type AgentControlSubscribeProposalsInput,
} from "@ryco/contracts";
import { NodeLinkId } from "@ryco/contracts/node-links";
import {
  EMPTY_AGENT_CONTROL_QUEUE_STATE,
  applyAgentControlStreamEvent,
  type AgentControlQueueState,
} from "@ryco/client-runtime/state/agentControl";
import { Effect, Option, Schema, Stream } from "effect";
import { describe, expect, it } from "vite-plus/test";

import type { CompletionReturnRecord } from "../persistence/Layers/AgentControlCompletionReturns.ts";
import { makeAgentControlProposalEvents } from "./Layers/AgentControlProposalEvents.ts";
import { publishCompletionReturns } from "./completionReturnPublish.ts";
import { completionFixture } from "./completionReturnTestSupport.ts";
import { renderCompletionReturn, renderDelegationWake } from "./completionReturnMessages.ts";
import { makeReturnReceiptProjector } from "./proposalReturnReceipts.ts";
import type {
  AgentControlProposalChangeEvent,
  AgentControlProposalPublishOptions,
  AgentControlProposalQueueStreamEvent,
} from "./Services/AgentControlProposalEvents.ts";
import { proposalStreamForSubscriber } from "../ws/agentControlRpc.ts";

const PROPOSALS = 5;
const ENTRIES = 10;
const STEPS = [
  { status: "ready", detail: "The task finished; its result is captured for the parent." },
  { status: "dispatching", detail: "Waking the parent chat with the result." },
  { status: "delivered", detail: "Delivered to the parent chat." },
] as const;

const parentThreadId = ThreadId.make("parent-thread");
const at = (second: number) => new Date(Date.UTC(2026, 11, 19, 10, 0, second)).toISOString();
/** A realistic delegation brief: the plan carries one per entry, on every whole republish. */
const prompt = (proposal: number, entry: number) =>
  `Task ${proposal}.${entry}: ` +
  "Investigate the failing reconnect path in the client runtime, reproduce it with a focused test, fix the root cause without lowering any readiness or write gate, run the package checks, and report the changed files, the tests you ran with their results, and any remaining risk. "
    .repeat(4)
    .trim();

const childOf = (proposal: number, entry: number) => ThreadId.make(`child-${proposal}-${entry}`);
const proposalIdOf = (proposal: number) => AgentControlProposalId.make(`delegation-${proposal}`);

const makeProposal = (proposal: number): AgentControlProposal => ({
  proposalId: proposalIdOf(proposal),
  requestId: AgentControlRequestId.make(`request-${proposal}`),
  principal: {
    kind: "provider-session",
    threadId: parentThreadId,
    providerInstanceId: ProviderInstanceId.make("claudeAgent"),
  },
  planVersion: 1,
  plan: {
    kind: "createThreads",
    entries: Array.from({ length: ENTRIES }, (_, entry) => ({
      returnToOrigin: true,
      projectId: ProjectId.make("project-1"),
      title: `Delegated task ${proposal}.${entry}`,
      prompt: prompt(proposal, entry),
      modelSelection: { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-opus" },
      runtimeMode: "full-access" as const,
      envMode: "worktree" as const,
    })),
    node: {
      environmentId: EnvironmentId.make("env-mac-mini"),
      linkId: NodeLinkId.make("link-0123456789abcdef"),
      label: "Mac mini",
      agentWrites: "auto",
    },
  },
  planDigest: `${proposal}`.repeat(64).slice(0, 64),
  riskTags: [],
  promptSummary: `Create ${ENTRIES} delegated threads`,
  status: "completed",
  createdAt: at(0),
  updatedAt: at(1),
  expiresAt: at(3000),
  decidedAt: at(1),
  result: {
    outcome: "completed",
    createdThreadIds: Array.from({ length: ENTRIES }, (_, entry) => childOf(proposal, entry)),
    completedAt: at(1),
  },
});

const initialRecord = (proposal: number, entry: number): CompletionReturnRecord =>
  completionFixture({
    proposalId: proposalIdOf(proposal),
    childThreadId: childOf(proposal, entry),
    initialMessageId: MessageId.make(`initial-${proposal}-${entry}`),
    parentThreadId,
    parentTurnId: TurnId.make(`parent-turn-${proposal}`),
    updatedAt: at(1),
  });

/** The node's ledger and proposal rows, with one transition applied at a time. */
const makeNode = () => {
  const proposals = new Map(
    Array.from({ length: PROPOSALS }, (_, proposal) => [
      proposalIdOf(proposal),
      makeProposal(proposal),
    ]),
  );
  const records = new Map(
    Array.from({ length: PROPOSALS }, (_, proposal) => [
      proposalIdOf(proposal),
      Array.from({ length: ENTRIES }, (_, entry) => initialRecord(proposal, entry)),
    ]),
  );
  const feed = Effect.runSync(makeAgentControlProposalEvents);
  const published: AgentControlProposalChangeEvent[] = [];
  const events = {
    publish: (proposal: AgentControlProposal, options?: AgentControlProposalPublishOptions) =>
      feed
        .publish(proposal, options)
        .pipe(Effect.tap((event) => Effect.sync(() => published.push(event)))),
  };
  const deps = {
    repository: {
      listForProposal: (id: AgentControlProposalId) => Effect.succeed(records.get(id) ?? []),
    },
    proposals: {
      getById: ({ proposalId }: { readonly proposalId: AgentControlProposalId }) =>
        Effect.succeed(Option.fromNullishOr(proposals.get(proposalId))),
    },
    events,
  };
  let clock = 10;
  return {
    published,
    /** The queue a fresh subscription opens with, as `getQueue` reads it. */
    snapshot: (revision: number): AgentControlProposalQueueStreamEvent => {
      const active = Array.from(proposals.values(), (proposal) => {
        const returns = records.get(proposal.proposalId)!;
        return {
          ...proposal,
          updatedAt: returns.reduce(
            (latest, record) => (record.updatedAt > latest ? record.updatedAt : latest),
            proposal.updatedAt,
          ),
          completionReturns: returns.map((record) => ({
            revision: record.revision,
            childThreadId: record.childThreadId,
            initialMessageId: record.initialMessageId,
            parentThreadId: record.parentThreadId,
            parentTurnId: record.parentTurnId,
            childTurnId: record.childTurnId,
            status: record.status,
            detail: record.detail,
            updatedAt: record.updatedAt,
          })),
        };
      });
      return {
        version: 1,
        type: "snapshot",
        queue: { revision, active, recent: [] } satisfies AgentControlProposalQueue,
      };
    },
    /** One visible return transition, saved then published like the delivery worker does. */
    transition: (proposal: number, entry: number, step: number) => {
      const id = proposalIdOf(proposal);
      const rows = records.get(id)!;
      clock += 1;
      rows[entry] = {
        ...rows[entry]!,
        status: STEPS[step]!.status,
        detail: STEPS[step]!.detail,
        childTurnId: TurnId.make(`child-turn-${proposal}-${entry}`),
        revision: rows[entry]!.revision + 1,
        updatedAt: at(clock),
      };
      Effect.runSync(publishCompletionReturns(deps, id));
    },
    /** A republish with nothing new (a task-tool read, a retried delivery). */
    republish: (proposal: number) =>
      Effect.runSync(publishCompletionReturns(deps, proposalIdOf(proposal))),
    setStatus: (proposal: number, status: AgentControlProposal["status"]) => {
      const id = proposalIdOf(proposal);
      proposals.set(id, { ...proposals.get(id)!, status });
    },
  };
};

/** Every return's three transitions, interleaved across proposals the way many children finish. */
const allTransitions = () => {
  const order: Array<readonly [number, number, number]> = [];
  for (let step = 0; step < STEPS.length; step += 1)
    for (let entry = 0; entry < ENTRIES; entry += 1)
      for (let proposal = 0; proposal < PROPOSALS; proposal += 1)
        order.push([proposal, entry, step]);
  return order;
};

const encodeEvent = Schema.encodeSync(AgentControlProposalStreamEventView);
const decodeEvent = Schema.decodeUnknownSync(AgentControlProposalStreamEventView);

/** What a subscriber with `input` receives for `events`: the JSON frames on the wire. */
const wireFrames = (
  events: ReadonlyArray<AgentControlProposalQueueStreamEvent>,
  input: AgentControlSubscribeProposalsInput,
): string[] =>
  Array.from(
    Effect.runSync(
      Stream.runCollect(proposalStreamForSubscriber(Stream.fromIterable(events), input)),
    ),
  ).map((event) => JSON.stringify(encodeEvent(event as AgentControlProposalStreamEvent)));

const applyFrames = (frames: ReadonlyArray<string>, state = EMPTY_AGENT_CONTROL_QUEUE_STATE) =>
  frames.reduce(
    (current, frame) => applyAgentControlStreamEvent(current, decodeEvent(JSON.parse(frame))),
    state,
  );

/** Client state with each proposal's returns in child order, so delivery order cannot matter. */
const normalized = (state: AgentControlQueueState) =>
  Object.fromEntries(
    Object.entries(state.proposalsById).map(([id, proposal]) => [
      id,
      {
        ...proposal,
        completionReturns: proposal.completionReturns?.toSorted((left, right) =>
          left.childThreadId.localeCompare(right.childThreadId),
        ),
      },
    ]),
  );

const bytes = (frames: ReadonlyArray<string>) =>
  frames.reduce((total, frame) => total + Buffer.byteLength(frame), 0);

const LEGACY: AgentControlSubscribeProposalsInput = { planView: "tolerant" };
const RECEIPT: AgentControlSubscribeProposalsInput = {
  planView: "tolerant",
  returnUpdates: "receipt",
};

const runScenario = () => {
  const node = makeNode();
  const snapshot = node.snapshot(0);
  for (const [proposal, entry, step] of allTransitions()) node.transition(proposal, entry, step);
  return { node, events: [snapshot, ...node.published] };
};

describe("delegated-return receipts on the proposal stream (#1370)", () => {
  it("sends one small receipt per return transition instead of the whole proposal", () => {
    const { events } = runScenario();
    const transitions = PROPOSALS * ENTRIES * STEPS.length;
    expect(events).toHaveLength(transitions + 1);

    const legacy = wireFrames(events, LEGACY);
    const receipt = wireFrames(events, RECEIPT);
    const legacyLive = legacy.slice(1);
    const receiptLive = receipt.slice(1);
    // Same opening snapshot, same number of messages: one per transition.
    expect(receipt[0]).toBe(legacy[0]);
    expect(legacyLive).toHaveLength(transitions);
    expect(receiptLive).toHaveLength(transitions);
    expect(receiptLive.every((frame) => JSON.parse(frame).type === "completionReturns")).toBe(true);
    // A receipt never carries the plan, the digest or the prompts.
    expect(receiptLive.some((frame) => /plan|Digest|prompt|Investigate/.test(frame))).toBe(false);
    const perLegacy = bytes(legacyLive) / transitions;
    const perReceipt = bytes(receiptLive) / transitions;
    expect(perReceipt).toBeLessThan(600);
    expect(perReceipt * 20).toBeLessThan(perLegacy);

    // Final receipt equivalence: both clients end in the same state, every return delivered,
    // the approval contents untouched.
    const legacyState = applyFrames(legacy);
    const receiptState = applyFrames(receipt);
    expect(receiptState).toEqual(legacyState);
    for (const proposal of Object.values(receiptState.proposalsById)) {
      const original = makeProposal(Number(proposal.proposalId.split("-")[1]));
      expect(proposal.plan).toEqual(original.plan);
      expect(proposal.planDigest).toBe(original.planDigest);
      expect(proposal.status).toBe(original.status);
      expect(proposal.completionReturns?.map((result) => result.status)).toEqual(
        Array(ENTRIES).fill("delivered"),
      );
    }

    if (process.env.RYCO_RETURN_RECEIPT_BENCH === "1") {
      const timeApply = (frames: ReadonlyArray<string>) => {
        const base = applyFrames(frames.slice(0, 1));
        let best = Number.POSITIVE_INFINITY;
        for (let round = 0; round < 15; round += 1) {
          const started = performance.now();
          applyFrames(frames.slice(1), base);
          best = Math.min(best, performance.now() - started);
        }
        return best;
      };
      // Folded parent returns travel as the parent's wake message, not on this stream; this
      // change leaves them alone. One section per return, with a 2,000-character child result.
      const wake = renderDelegationWake([
        renderCompletionReturn(initialRecord(0, 0), "Result text. ".repeat(154)),
      ]);
      console.log(
        JSON.stringify(
          {
            returns: PROPOSALS * ENTRIES,
            transitions,
            snapshotBytes: Buffer.byteLength(legacy[0]!),
            legacy: {
              messages: legacyLive.length,
              bytes: bytes(legacyLive),
              perTransition: Math.round(perLegacy),
            },
            receipt: {
              messages: receiptLive.length,
              bytes: bytes(receiptLive),
              perTransition: Math.round(perReceipt),
            },
            decodeAndApplyMs: { legacy: timeApply(legacy), receipt: timeApply(receipt) },
            foldedParentWakeBytesPerReturn: Buffer.byteLength(wake),
          },
          null,
          2,
        ),
      );
    }
  });

  it("sends nothing for a republish in which no return moved; a legacy subscriber still gets it whole", () => {
    const node = makeNode();
    const snapshot = node.snapshot(0);
    node.transition(0, 0, 0);
    node.republish(0);
    node.republish(1);
    const events = [snapshot, ...node.published];
    expect(
      wireFrames(events, RECEIPT)
        .slice(1)
        .map((frame) => JSON.parse(frame).type),
    ).toEqual(["completionReturns"]);
    const legacy = wireFrames(events, LEGACY).slice(1);
    expect(legacy.map((frame) => JSON.parse(frame).type)).toEqual([
      "proposal",
      "proposal",
      "proposal",
    ]);
    // The in-process flag never reaches the wire.
    expect(legacy.some((frame) => frame.includes("completionReturnsOnly"))).toBe(false);
    expect(applyFrames(wireFrames(events, RECEIPT))).toEqual(
      applyFrames(wireFrames(events, LEGACY)),
    );
  });

  it("matches a legacy client byte for byte when the subscriber does not ask for receipts", () => {
    const { events } = runScenario();
    const legacy = wireFrames(events, LEGACY);
    const expected = events.map((event) =>
      JSON.stringify(
        encodeEvent(
          event.type === "proposal"
            ? { version: 1, type: "proposal", revision: event.revision, proposal: event.proposal }
            : event,
        ),
      ),
    );
    expect(legacy).toEqual(expected);
    // A client built before `planView` gets createThreads proposals the same way.
    expect(wireFrames(events, {})).toEqual(expected);
  });

  it("reconnecting mid-transition opens with a fresh baseline and ends in the same state", () => {
    const node = makeNode();
    const first = node.snapshot(0);
    const transitions = allTransitions();
    const cut = 73;
    for (const [proposal, entry, step] of transitions.slice(0, cut))
      node.transition(proposal, entry, step);
    const beforeDrop = [first, ...node.published];
    // The connection drops after the first 60 frames: the rest of that subscription is lost.
    const lostTail = wireFrames(beforeDrop, RECEIPT).slice(0, 61);
    const resumeAt = node.published.length;
    const reopened = node.snapshot(node.published.at(-1)!.revision);
    for (const [proposal, entry, step] of transitions.slice(cut))
      node.transition(proposal, entry, step);
    const afterReconnect = wireFrames([reopened, ...node.published.slice(resumeAt)], RECEIPT);

    const receiptState = applyFrames(afterReconnect, applyFrames(lostTail));
    const { events } = runScenario();
    expect(normalized(receiptState)).toEqual(normalized(applyFrames(wireFrames(events, LEGACY))));
  });

  it("absorbs out-of-order and retried receipts without losing a terminal return", () => {
    const { events } = runScenario();
    const receipt = wireFrames(events, RECEIPT);
    const [opening, ...live] = receipt;
    // Deterministic shuffle with every fifth frame delivered twice.
    let seed = 1370;
    const random = () => {
      seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
      return seed / 2_147_483_648;
    };
    const shuffled = [...live, ...live.filter((_, index) => index % 5 === 0)]
      .map((frame) => ({ frame, key: random() }))
      .toSorted((left, right) => left.key - right.key)
      .map(({ frame }) => frame);
    const state = applyFrames([opening!, ...shuffled]);
    const inOrder = applyFrames(receipt);
    expect(normalized(state)).toEqual(normalized(inOrder));
    expect(
      Object.values(state.proposalsById).flatMap(
        (proposal) => proposal.completionReturns?.map((result) => result.status) ?? [],
      ),
    ).toEqual(Array(PROPOSALS * ENTRIES).fill("delivered"));
  });

  it("sends the whole proposal when the subscriber has no baseline for it or its status moved", () => {
    const node = makeNode();
    const snapshot = node.snapshot(0);
    // Proposal 1 is not in this subscriber's snapshot (e.g. past the queue's limit).
    const partial: AgentControlProposalQueueStreamEvent =
      snapshot.type === "snapshot"
        ? {
            ...snapshot,
            queue: {
              ...snapshot.queue,
              active: snapshot.queue.active.filter(
                (proposal) => proposal.proposalId !== proposalIdOf(1),
              ),
            },
          }
        : snapshot;
    node.transition(1, 0, 0);
    node.transition(1, 1, 0);
    // The publisher re-read proposal 0 after a status change whose own event has not arrived.
    node.setStatus(0, "failed");
    node.transition(0, 0, 0);
    node.transition(0, 1, 0);
    const types = wireFrames([partial, ...node.published], RECEIPT)
      .slice(1)
      .map((frame) => JSON.parse(frame).type);
    expect(types).toEqual(["proposal", "completionReturns", "proposal", "completionReturns"]);
  });

  it("forgets the least recently changed proposals past its limit and sends them whole again", () => {
    const node = makeNode();
    const snapshot = node.snapshot(0);
    node.transition(0, 0, 0);
    node.transition(1, 0, 0);
    node.transition(2, 0, 0);
    node.transition(0, 1, 0);
    node.transition(3, 0, 0);
    const project = makeReturnReceiptProjector(3);
    const types = [snapshot, ...node.published].flatMap((event) =>
      project(event).map((sent) => sent.type),
    );
    // The snapshot leaves proposals 2, 3 and 4 remembered; 0, 1 and 2 (pushed out by them)
    // come whole, then 0 is remembered, so its next change is a receipt; 3 was pushed out.
    expect(types).toEqual([
      "snapshot",
      "proposal",
      "proposal",
      "proposal",
      "completionReturns",
      "proposal",
    ]);
  });
});
