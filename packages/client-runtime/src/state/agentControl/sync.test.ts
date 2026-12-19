import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  AgentControlProposalId,
  AgentControlRequestId,
  EnvironmentId,
  MessageId,
  ProviderInstanceId,
  ThreadId,
  TurnId,
  type AgentControlGetProposalResultView,
  type AgentControlProposalStreamEventView,
  type AgentControlProposalView,
} from "@ryco/contracts";

import {
  EMPTY_AGENT_CONTROL_QUEUE_STATE,
  applyAgentControlStreamEvent,
  type AgentControlQueueState,
} from "./logic.ts";
import { AGENT_CONTROL_RECONCILE_RETRY_DELAYS_MS, startAgentControlProposalSync } from "./sync.ts";

const environmentId = EnvironmentId.make("env-1");

const snapshot: AgentControlProposalStreamEventView = {
  version: 1,
  type: "snapshot",
  queue: { revision: 1, active: [], recent: [] },
};

function makeHarness() {
  const applied: Array<{ environmentId: string; event: AgentControlProposalStreamEventView }> = [];
  const cleared: string[] = [];
  let listener: ((event: AgentControlProposalStreamEventView) => void) | null = null;
  let errorListener: (() => void) | null = null;
  let unsubscribed = 0;

  return {
    applied,
    cleared,
    emit: (event: AgentControlProposalStreamEventView) => listener?.(event),
    fail: () => errorListener?.(),
    unsubscribedCount: () => unsubscribed,
    source: {
      subscribeProposals: (
        callback: (event: AgentControlProposalStreamEventView) => void,
        options?: { onError?: () => void },
      ) => {
        listener = callback;
        errorListener = options?.onError ?? null;
        return () => {
          unsubscribed += 1;
          listener = null;
        };
      },
    },
    sink: {
      applyStreamEvent: (id: EnvironmentId, event: AgentControlProposalStreamEventView) => {
        applied.push({ environmentId: id, event });
      },
      clearEnvironment: (id: EnvironmentId) => {
        cleared.push(id);
      },
    },
  };
}

describe("startAgentControlProposalSync", () => {
  it("routes stream events into the sink for its environment", () => {
    const harness = makeHarness();
    startAgentControlProposalSync({
      environmentId,
      source: harness.source,
      sink: harness.sink,
    });

    harness.emit(snapshot);
    expect(harness.applied).toHaveLength(1);
    expect(harness.applied[0]?.environmentId).toBe(environmentId);
    expect(harness.applied[0]?.event.type).toBe("snapshot");
  });

  it("stops delivering and unsubscribes without wiping shared state", () => {
    const harness = makeHarness();
    const stop = startAgentControlProposalSync({
      environmentId,
      source: harness.source,
      sink: harness.sink,
    });

    stop();
    stop();
    harness.emit(snapshot);

    expect(harness.applied).toHaveLength(0);
    expect(harness.unsubscribedCount()).toBe(1);
    // Another sync for the same environment may still be rendering this
    // queue; only an authoritative server refusal clears it.
    expect(harness.cleared).toEqual([]);
  });

  it("keeps proposals of plan kinds this build cannot read, as unsupported", () => {
    const harness = makeHarness();
    startAgentControlProposalSync({
      environmentId,
      source: harness.source,
      sink: harness.sink,
    });
    const proposal = (proposalId: string, plan: AgentControlProposalView["plan"]) =>
      ({ proposalId, plan }) as unknown as AgentControlProposalView;
    const known = proposal("known", { kind: "interruptThread", threadId: "thread-1" } as never);
    const unknown = proposal("unknown", { kind: "unsupported", originalKind: "mirrorRepository" });
    const snapshotWithUnknown: AgentControlProposalStreamEventView = {
      version: 1,
      type: "snapshot",
      queue: { revision: 2, active: [unknown, known], recent: [unknown] },
    };

    harness.emit(snapshotWithUnknown);
    harness.emit({ version: 1, type: "proposal", revision: 3, proposal: unknown });

    // The store renders them as "Update Ryco" cards; nothing clears the queue.
    expect(harness.applied.map(({ event }) => event)).toEqual([
      snapshotWithUnknown,
      { version: 1, type: "proposal", revision: 3, proposal: unknown },
    ]);
    expect(harness.cleared).toEqual([]);
  });

  it("clears the environment when the server refuses the subscription", () => {
    const harness = makeHarness();
    let errored = 0;
    startAgentControlProposalSync({
      environmentId,
      source: harness.source,
      sink: harness.sink,
      onError: () => {
        errored += 1;
      },
    });

    harness.fail();
    expect(harness.cleared).toEqual([environmentId]);
    expect(errored).toBe(1);
  });
});

describe("receipt-only return updates for a proposal the client does not hold", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const parent = ThreadId.make("parent");
  const childReturn = (child: string, revision: number, status: "waiting" | "delivered") => ({
    revision,
    childThreadId: ThreadId.make(child),
    initialMessageId: MessageId.make(`initial-${child}`),
    parentThreadId: parent,
    parentTurnId: TurnId.make("origin"),
    childTurnId: null,
    status,
    detail: status,
    updatedAt: `2026-12-19T00:00:0${revision}.000Z`,
  });
  const proposal = (
    id: string,
    returns: ReturnType<typeof childReturn>[],
  ): AgentControlProposalView => ({
    proposalId: AgentControlProposalId.make(id),
    requestId: AgentControlRequestId.make(`request-${id}`),
    principal: {
      kind: "provider-session",
      threadId: parent,
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    planVersion: 1,
    plan: { kind: "interruptThread", threadId: ThreadId.make("target") },
    planDigest: "b".repeat(64),
    riskTags: [],
    promptSummary: null,
    status: "completed",
    createdAt: "2026-12-19T00:00:00.000Z",
    updatedAt: "2026-12-19T00:00:00.000Z",
    expiresAt: "2026-12-19T01:00:00.000Z",
    decidedAt: "2026-12-19T00:00:00.000Z",
    result: null,
    completionReturns: returns,
  });
  const receipts = (
    id: string,
    revision: number,
    completionReturns: ReturnType<typeof childReturn>[],
  ): AgentControlProposalStreamEventView => ({
    version: 1,
    type: "completionReturns",
    revision,
    proposalId: AgentControlProposalId.make(id),
    updatedAt: completionReturns.at(-1)!.updatedAt,
    completionReturns,
  });
  const snapshotOf = (
    ...active: AgentControlProposalView[]
  ): AgentControlProposalStreamEventView => ({
    version: 1,
    type: "snapshot",
    queue: { revision: 1, active, recent: [] },
  });

  /** A real queue reducer behind the sink, and a scripted `getProposal`. */
  function makeReconcileHarness() {
    let state: AgentControlQueueState = EMPTY_AGENT_CONTROL_QUEUE_STATE;
    let listener: ((event: AgentControlProposalStreamEventView) => void) | null = null;
    const reads: Array<{
      proposalId: string;
      resolve: (result: AgentControlGetProposalResultView) => void;
      reject: (error: unknown) => void;
    }> = [];
    const stop = startAgentControlProposalSync({
      environmentId,
      source: {
        subscribeProposals: (callback) => {
          listener = callback;
          return () => {
            listener = null;
          };
        },
        getProposal: ({ proposalId }) =>
          new Promise((resolve, reject) => reads.push({ proposalId, resolve, reject })),
      },
      sink: {
        applyStreamEvent: (_id, event) => {
          state = applyAgentControlStreamEvent(state, event);
        },
        clearEnvironment: () => {
          state = EMPTY_AGENT_CONTROL_QUEUE_STATE;
        },
        readQueue: () => state,
      },
    });
    return {
      emit: (event: AgentControlProposalStreamEventView) => listener?.(event),
      reads,
      stop,
      returnsOf: (id: string) =>
        state.proposalsById[id]?.completionReturns?.map((result) => [
          result.childThreadId,
          result.revision,
          result.status,
        ]),
    };
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

  it("reads the proposal once, then applies every receipt kept meanwhile", async () => {
    const harness = makeReconcileHarness();
    harness.emit(snapshotOf());
    harness.emit(receipts("p1", 2, [childReturn("a", 1, "waiting")]));
    // Published after the read ran on the server: it must not be lost to the read.
    harness.emit(receipts("p1", 3, [childReturn("a", 2, "delivered")]));
    harness.emit(receipts("p1", 4, [childReturn("b", 1, "delivered")]));
    expect(harness.reads.map((read) => read.proposalId)).toEqual(["p1"]);
    harness.reads[0]!.resolve({
      proposal: proposal("p1", [childReturn("a", 1, "waiting"), childReturn("b", 0, "waiting")]),
    });
    await settle();
    expect(harness.returnsOf("p1")).toEqual([
      ["a", 2, "delivered"],
      ["b", 1, "delivered"],
    ]);
    // Held now: later receipts apply without another read.
    harness.emit(receipts("p1", 5, [childReturn("b", 2, "delivered")]));
    expect(harness.reads).toHaveLength(1);
    expect(harness.returnsOf("p1")?.[1]).toEqual(["b", 2, "delivered"]);
  });

  it("retries a failed read, and keeps the receipts for the next snapshot after the last retry", async () => {
    vi.useFakeTimers();
    const harness = makeReconcileHarness();
    harness.emit(snapshotOf());
    harness.emit(receipts("p1", 2, [childReturn("a", 3, "delivered")]));
    for (const delay of AGENT_CONTROL_RECONCILE_RETRY_DELAYS_MS) {
      harness.reads.at(-1)!.reject(new Error("offline"));
      await vi.advanceTimersByTimeAsync(delay);
    }
    harness.reads.at(-1)!.reject(new Error("offline"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(harness.reads).toHaveLength(AGENT_CONTROL_RECONCILE_RETRY_DELAYS_MS.length + 1);
    expect(harness.returnsOf("p1")).toBeUndefined();
    // A reconnect's snapshot brings the proposal at an older return: the kept terminal one wins.
    harness.emit(snapshotOf(proposal("p1", [childReturn("a", 1, "waiting")])));
    expect(harness.returnsOf("p1")).toEqual([["a", 3, "delivered"]]);
    expect(harness.reads).toHaveLength(AGENT_CONTROL_RECONCILE_RETRY_DELAYS_MS.length + 1);
  });

  it("drops the kept receipts when the server no longer shows the proposal, and stops cleanly", async () => {
    const harness = makeReconcileHarness();
    harness.emit(snapshotOf());
    harness.emit(receipts("gone", 2, [childReturn("a", 1, "delivered")]));
    harness.reads[0]!.resolve({ proposal: null });
    await settle();
    expect(harness.returnsOf("gone")).toBeUndefined();
    harness.emit(receipts("late", 3, [childReturn("b", 1, "delivered")]));
    harness.stop();
    harness.reads[1]!.resolve({ proposal: proposal("late", [childReturn("b", 0, "waiting")]) });
    await settle();
    expect(harness.returnsOf("late")).toBeUndefined();
  });

  it("applies kept receipts as soon as the stream brings the proposal whole", () => {
    vi.useFakeTimers();
    const harness = makeReconcileHarness();
    harness.emit(snapshotOf());
    harness.emit(receipts("p1", 2, [childReturn("a", 2, "delivered")]));
    harness.reads[0]!.reject(new Error("offline"));
    return vi.advanceTimersByTimeAsync(0).then(() => {
      harness.emit({
        version: 1,
        type: "proposal",
        revision: 3,
        proposal: proposal("p1", [childReturn("a", 1, "waiting")]),
      });
      expect(harness.returnsOf("p1")).toEqual([["a", 2, "delivered"]]);
    });
  });
});
