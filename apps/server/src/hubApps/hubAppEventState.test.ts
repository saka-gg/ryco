import { ThreadId, TurnId, type OrchestrationThreadShell } from "@ryco/contracts";
import {
  HUB_APP_WATCH_CURSOR_MAX_CHARS,
  HUB_APP_WATCH_EVENTS_MAX,
} from "@ryco/contracts/hub-app-calls";
import { describe, expect, it } from "vite-plus/test";

import {
  CURSOR_ENTRIES_MAX,
  decodePosition,
  encodePosition,
  fitsCursor,
  markOf,
  threadChangesSince,
  type WatchPosition,
} from "./hubAppEventState.ts";

const START = Date.parse("2027-01-01T10:00:00.000Z");
const at = (seconds: number) => new Date(START + seconds * 1_000).toISOString();

type Stand = "working" | "idle" | "approval" | "question";
/** A thread whose turn began at 0. `since`: when it came to stand as it does. */
const thread = (
  id: string,
  stand: Stand,
  since = 0,
  patch: Partial<OrchestrationThreadShell> = {},
): OrchestrationThreadShell =>
  ({
    id: ThreadId.make(id),
    updatedAt: at(since),
    archivedAt: null,
    latestUserMessageAt: at(0),
    hasPendingApprovals: stand === "approval",
    hasPendingUserInput: stand === "question",
    hasActionableProposedPlan: false,
    latestTurn: {
      turnId: TurnId.make(`${id}-turn`),
      state: stand === "idle" ? "completed" : "running",
      requestedAt: at(0),
      startedAt: at(0),
      completedAt: stand === "idle" ? at(since) : null,
      assistantMessageId: null,
    },
    session: {
      status: stand === "idle" ? "ready" : "running",
      activeTurnId: stand === "idle" ? null : `${id}-turn`,
      updatedAt: at(since),
    },
    ...patch,
  }) as unknown as OrchestrationThreadShell;

/** The question each thread asked last. */
let questions: ReadonlyMap<string, string> = new Map();
const since = (
  from: WatchPosition | null,
  seconds: number,
  ...threads: ReadonlyArray<OrchestrationThreadShell>
) => {
  const { changes, position, truncated } = threadChangesSince({
    threads,
    questions,
    from,
    tellCurrent: false,
    now: START + seconds * 1_000,
  });
  return {
    told: changes.map(({ event, thread: { id }, finishedAs }) =>
      [id, event, ...(finishedAs === undefined ? [] : [finishedAs])].join(" "),
    ),
    ids: changes.map(({ eventId }) => eventId),
    truncated,
    // As the next wait gets it.
    position: decodePosition(encodePosition(position))!,
  };
};

describe("what happened since a cursor", () => {
  it("tells a finish once, however much later the next look is", () => {
    const first = since(null, 1, thread("a", "working"));
    expect(first.told).toEqual([]);
    const second = since(first.position, 3_600, thread("a", "idle", 60));
    expect(second.told).toEqual(["a thread.finished completed"]);
    expect(since(second.position, 3_601, thread("a", "idle", 60)).told).toEqual([]);
    // Something else about it changes: still the same finish.
    expect(
      since(second.position, 9_000, thread("a", "idle", 60, { updatedAt: at(8_999) })).told,
    ).toEqual([]);
    // Telling it again, from the older cursor, is the same event.
    expect(since(first.position, 7_200, thread("a", "idle", 60)).ids).toEqual(second.ids);
  });

  it("tells a thread that began and finished between two looks, not one that was done before", () => {
    const { position } = since(null, 100, thread("old", "idle", 10));
    expect(
      since(position, 200, thread("old", "idle", 10), thread("new", "idle", 150)).told,
    ).toEqual(["new thread.finished completed"]);
  });

  it("tells a finish just before the cursor that its look did not see, and no other twice", () => {
    const { position } = since(null, 100, thread("seen", "idle", 98));
    expect(
      since(position, 101, thread("seen", "idle", 98), thread("late", "idle", 99)).told,
    ).toEqual(["late thread.finished completed"]);
  });

  it("tells each reason to wait once, and the end after it", () => {
    const approval = (id: string, seconds: number) =>
      thread("a", "approval", seconds, { pendingApprovalRequestId: id as never });
    let step = since(null, 1, thread("a", "working"));
    step = since(step.position, 2, approval("one", 2));
    expect(step.told).toEqual(["a thread.needs_you"]);
    const [one] = step.ids;
    step = since(step.position, 30, approval("one", 29));
    expect(step.told).toEqual([]);
    step = since(step.position, 31, approval("two", 31));
    expect(step.told).toEqual(["a thread.needs_you"]);
    expect(step.ids[0]).not.toBe(one);
    step = since(step.position, 32, thread("a", "working", 32));
    step = since(step.position, 40, thread("a", "idle", 40));
    expect(step.told).toEqual(["a thread.finished completed"]);
  });

  it("tells a second question of the same turn, also when it did not look in between", () => {
    const first = since(null, 1, thread("a", "working"));
    questions = new Map([["a", "question-1"]]);
    const asked = since(first.position, 2, thread("a", "question", 2));
    questions = new Map([["a", "question-2"]]);
    const again = since(asked.position, 4, thread("a", "question", 4));
    expect(again.told).toEqual(["a thread.needs_you"]);
    expect(again.ids).not.toEqual(asked.ids);
    // The same question, whatever else changed since.
    expect(since(asked.position, 90, thread("a", "question", 80)).ids).toEqual(again.ids);
    questions = new Map();
  });

  it("tells a queue that is held again in the same turn", () => {
    const held = (seconds: number) =>
      thread("a", "idle", 1, {
        followUpQueueSummary: {
          count: 1,
          hold: { reason: "paused", detail: null, causeKeys: ["paused"], heldAt: at(seconds) },
          headStatus: "queued",
          headPreview: "Next",
        },
      });
    const first = since(null, 1, thread("a", "working"));
    const once = since(first.position, 5, held(4));
    expect(once.told).toEqual(["a thread.needs_you"]);
    expect(since(once.position, 6, held(4)).told).toEqual([]);
    expect(since(once.position, 9, held(8)).told).toEqual(["a thread.needs_you"]);
  });

  it("says how a turn ended", () => {
    const { position } = since(null, 1, thread("a", "working"), thread("b", "working"));
    const ended = (id: string, state: string, status: string) => {
      const base = thread(id, "idle", 5);
      return {
        ...base,
        latestTurn: { ...base.latestTurn!, state },
        session: { ...base.session!, status },
      } as OrchestrationThreadShell;
    };
    expect(
      since(position, 10, ended("a", "error", "error"), ended("b", "interrupted", "ready")).told,
    ).toEqual(["a thread.finished failed", "b thread.finished stopped"]);
  });

  it("tells how things stand at first only when asked", () => {
    const threads = [thread("a", "idle", 10), thread("b", "question", 5), thread("c", "working")];
    const now = START + 9_000_000;
    const told = (tellCurrent: boolean) =>
      threadChangesSince({ threads, questions, from: null, tellCurrent, now }).changes.map(
        ({ thread: { id } }) => id,
      );
    expect(told(false)).toEqual([]);
    expect(told(true)).toEqual(["b", "a"]);
  });

  it("keeps the newest when too much happened at once, and says so", () => {
    const count = HUB_APP_WATCH_EVENTS_MAX + 5;
    const threads = Array.from({ length: count }, (_, index) => `t${index}`);
    const { position } = since(null, 0, ...threads.map((id) => thread(id, "working")));
    const all = since(position, 500, ...threads.map((id, index) => thread(id, "idle", index + 1)));
    expect(all.told).toHaveLength(HUB_APP_WATCH_EVENTS_MAX);
    expect(all.told.at(-1)).toContain(`t${count - 1} `);
    expect(all.truncated).toBe(true);
  });
});

describe("a wanted event", () => {
  it("is not crowded out by others, which count as seen", () => {
    const ids = Array.from({ length: HUB_APP_WATCH_EVENTS_MAX + 5 }, (_, index) => `t${index}`);
    const { position } = since(null, 0, ...[...ids, "q"].map((id) => thread(id, "working")));
    const result = threadChangesSince({
      threads: [thread("q", "question", 1), ...ids.map((id) => thread(id, "idle", 50))],
      questions,
      from: position,
      tellCurrent: false,
      wanted: (event) => event === "thread.needs_you",
      now: START + 60_000,
    });
    expect(result.changes.map(({ thread: { id } }) => id)).toEqual(["q"]);
    expect(result.truncated).toBe(false);
  });
});

describe("a cursor", () => {
  it("fits into a request at its fullest", () => {
    const marks = (count: number) =>
      new Set(Array.from({ length: count }, (_, index) => markOf(String(index))));
    const full = {
      at: 1_798_797_600_000,
      working: marks(CURSOR_ENTRIES_MAX),
      waiting: new Set<string>(),
      finished: new Set<string>(),
    };
    expect(fitsCursor(full)).toBe(true);
    expect(encodePosition(full).length).toBeLessThanOrEqual(HUB_APP_WATCH_CURSOR_MAX_CHARS);
    expect(fitsCursor({ ...full, waiting: marks(1) })).toBe(false);
  });

  it("is not made up", () => {
    for (const cursor of ["", "nope", "e30", Buffer.from("[2,1,[],[],[]]").toString("base64url")]) {
      expect(decodePosition(cursor)).toBeNull();
    }
  });
});
