import { CommandId, EventId, RuntimeSessionId, type ThreadId, TurnId } from "@ryco/contracts";
import type {
  HubAppEventsWaitResult,
  HubAppRequest,
  HubAppWatchAnswer,
} from "@ryco/contracts/hub-app-calls";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import { CODEX, createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

let node: HubAppsHarness;
beforeAll(async () => {
  node = await createHubAppsHarness();
  await node.addProject("ryco", "Ryco");
  await node.addProject("private", "Private", { repository: false });
});
afterAll(() => node.dispose());

let count = 0;
const next = (what: string) => `${what}-${(count += 1)}`;
const working = async (project = "ryco", patch: object = {}) => {
  const thread = await node.addThread(next("thread"), project, { title: "Work", ...patch });
  await node.setSession(thread, "running", "turn-1");
  return thread;
};
const waitAll = async (watches: ReadonlyArray<object>, timeoutSeconds = 0, from: object = {}) =>
  (
    await node.ok<HubAppEventsWaitResult>(
      "events.wait",
      {
        watches: watches.map((watch, index) => ({ watchId: `w${index}`, ...watch })),
        timeoutSeconds,
      },
      from,
    )
  ).watches;
/** Resolves once a wait asked for after this was let in. */
const nextAdmitted = async () => {
  const newest = () =>
    node
      .run(
        node.sql<{ readonly id: number | null }>`
          SELECT MAX(rowid) AS id FROM agent_control_external_audit`,
      )
      .then(([row]) => row?.id ?? 0);
  const before = await newest();
  await vi.waitFor(async () => expect(await newest()).toBeGreaterThan(before));
};
/** One watch's answer, which has to be one. */
const wait = async (watch: object, timeoutSeconds = 0, from: object = {}) =>
  (await waitAll([watch], timeoutSeconds, from))[0] as HubAppWatchAnswer;
const told = ({ events }: HubAppWatchAnswer) =>
  events.map(({ event, thread }) => [event, thread?.threadId]);

describe("watching threads", () => {
  it("wakes when one finishes, and tells it once", async () => {
    const thread = await working();
    const { cursor, events } = await wait({ threadIds: [thread] });
    expect(events).toEqual([]);
    const started = Date.now();
    const admitted = nextAdmitted();
    const waiting = wait({ threadIds: [thread], cursor }, 20);
    await admitted;
    await node.setSession(thread, "ready");
    const answer = await waiting;
    expect(Date.now() - started).toBeLessThan(15_000);
    expect(answer).toMatchObject({
      watchId: "w0",
      truncated: false,
      events: [{ event: "thread.finished", thread: { threadId: thread, title: "Work" } }],
    });
    expect((await wait({ threadIds: [thread], cursor: answer.cursor })).events).toEqual([]);
  });

  it("loses nothing that happened while nobody waited", async () => {
    const thread = await working();
    const { cursor } = await wait({ threadIds: [thread] });
    await node.setSession(thread, "ready");
    const answer = await wait({ threadIds: [thread], cursor });
    expect(told(answer)).toEqual([["thread.finished", thread]]);
    // The same answer lost on its way: asked again, it is the same event.
    expect((await wait({ threadIds: [thread], cursor })).events[0]?.eventId).toBe(
      answer.events[0]?.eventId,
    );
  });

  it("tells at once that a thread named for the first time is done", async () => {
    const thread = await working();
    await node.setSession(thread, "ready");
    expect(told(await wait({ threadIds: [thread] }, 20))).toEqual([["thread.finished", thread]]);
  });

  it("watches a project from now on, threads that start later included", async () => {
    const before = await working();
    await node.setSession(before, "ready");
    const first = await wait({ project: "ryco" });
    expect(first.events).toEqual([]);
    const later = await working();
    const elsewhere = await working("private");
    await node.setSession(elsewhere, "ready");
    await node.setSession(later, "ready");
    expect(told(await wait({ project: "ryco", cursor: first.cursor }))).toEqual([
      ["thread.finished", later],
    ]);
  });

  it("tells only what was asked for, and never what was said", async () => {
    const thread = await working("ryco", { message: "The codeword is heliotrope" });
    await node.say(thread, next("reply"), "heliotrope it is", "turn-1");
    const only = { threadIds: [thread], events: ["thread.needs_you"] };
    const { cursor } = await wait(only);
    const all = await wait({ threadIds: [thread] });
    await node.setSession(thread, "ready");
    expect((await wait({ ...only, cursor })).events).toEqual([]);
    const answer = await wait({ threadIds: [thread], cursor: all.cursor });
    expect(answer.events).toHaveLength(1);
    expect(JSON.stringify(answer)).not.toContain("heliotrope");
  });

  it("tells a second question of the same turn, also when nobody looked in between", async () => {
    const thread = await working();
    // Questions are only taken from a session that says which process asks.
    const now = new Date().toISOString();
    await node.run(
      node.engine.dispatch({
        type: "thread.session.set",
        commandId: CommandId.make(next("session")),
        threadId: thread,
        session: {
          threadId: thread,
          status: "running",
          providerName: "codex",
          providerInstanceId: CODEX.instanceId,
          runtimeMode: "full-access",
          runtimeSessionId: RuntimeSessionId.make("runtime-1"),
          activeTurnId: TurnId.make("turn-1"),
          lastError: null,
          updatedAt: now,
        },
        createdAt: now,
      }),
    );
    const ask = (id: string, kind: "user-input.requested" | "user-input.resolved") =>
      node.run(
        node.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make(next("activity")),
          threadId: thread,
          activity: {
            id: EventId.make(`${thread}-${id}-${kind}`),
            tone: "info",
            kind,
            summary: "Question",
            payload: {
              requestId: id,
              runtimeSessionId: "runtime-1",
              ...(kind === "user-input.requested"
                ? {
                    questions: [
                      {
                        id: "q",
                        header: "Target",
                        question: "Where to?",
                        options: [{ label: "Here", description: "" }],
                      },
                    ],
                  }
                : { answers: { q: "Here" } }),
            },
            turnId: TurnId.make("turn-1"),
            createdAt: new Date().toISOString(),
          },
          createdAt: new Date().toISOString(),
        }),
      );
    const start = await wait({ threadIds: [thread] });
    await ask("first", "user-input.requested");
    const asked = await wait({ threadIds: [thread], cursor: start.cursor });
    expect(told(asked)).toEqual([["thread.needs_you", thread]]);
    expect((await wait({ threadIds: [thread], cursor: asked.cursor })).events).toEqual([]);
    await ask("first", "user-input.resolved");
    await ask("second", "user-input.requested");
    const again = await wait({ threadIds: [thread], cursor: asked.cursor });
    expect(told(again)).toEqual([["thread.needs_you", thread]]);
    expect(again.events[0]?.eventId).not.toBe(asked.events[0]?.eventId);
    // Asked again from the older cursor, it is the same event, whatever changed since.
    await node.ok("threads.update", {
      requestId: next("rename"),
      threadId: thread,
      title: "Renamed",
    });
    expect((await wait({ threadIds: [thread], cursor: asked.cursor })).events[0]?.eventId).toBe(
      again.events[0]?.eventId,
    );
  });

  it("starts over from a cursor it cannot read, and says that something may be missing", async () => {
    const thread = await working();
    expect(await wait({ threadIds: [thread], cursor: "made-up" }, 20)).toMatchObject({
      events: [],
      truncated: true,
    });
  });
});

describe("what an app may watch", () => {
  const ended = (answer: unknown) => (answer as { error: { code: string; message: string } }).error;

  it("ends a watch outside its access like one of nothing, and goes on with the others", async () => {
    const mine = await working();
    const hidden = await working("private");
    const secret = await working("ryco", {
      temporary: { afterMinutes: 60, onClose: false, onSettle: false },
    });
    const from = { access: { projectIds: ["ryco"] } };
    const [ok, outside, temporary, missing, project, none] = await waitAll(
      [
        { threadIds: [mine] },
        { threadIds: [hidden] },
        { threadIds: [secret] },
        { threadIds: ["nowhere"] },
        { project: "Private" },
        {},
      ],
      20,
      from,
    );
    expect(ok).toMatchObject({ events: [], cursor: expect.any(String) });
    for (const answer of [outside, temporary]) expect(ended(answer)).toEqual(ended(missing));
    expect(ended(missing).code).toBe("not-found");
    expect(ended(project).code).toBe("not-found");
    expect(ended(none).code).toBe("invalid");
  });

  it("ends a wait when connected apps are turned off", async () => {
    const thread = await working();
    const { cursor } = await wait({ threadIds: [thread] });
    const admitted = nextAdmitted();
    const waiting = node.call("events.wait", {
      watches: [{ watchId: "w", threadIds: [thread], cursor }],
      timeoutSeconds: 20,
    });
    await admitted;
    await node.run(node.settings.updateSettings({ hubApps: { enabled: false } }));
    expect(await waiting).toMatchObject({ kind: "error", code: "off" });
    await node.run(node.settings.updateSettings({ hubApps: { enabled: true } }));
  });
});

describe("watching requests", () => {
  const device = { access: { approvals: "device" as const } };
  const rename = async (threadId: ThreadId) => {
    const requestId = next("request");
    expect(
      await node.ok<HubAppRequest>("threads.update", { requestId, threadId, title: "New" }, device),
    ).toMatchObject({ state: "waiting" });
    return requestId;
  };
  const answer = async (requestId: string, approve: boolean) => {
    const { proposalId } = (await node.run(node.proposals.getQueue({}))).active.find(
      (proposal) => proposal.requestId === requestId,
    )!;
    const decidedAt = new Date().toISOString();
    await node.run(
      approve
        ? node.proposals.accept({ proposalId, decidedAt })
        : node.proposals.reject({ proposalId, decidedAt }),
    );
  };

  it("tells how each went once its person decided", async () => {
    const thread = await working();
    const yes = await rename(thread);
    const no = await rename(thread);
    const watch = { requestIds: [yes, no] };
    const { cursor, events } = await wait(watch, 0, device);
    expect(events).toEqual([]);
    const waiting = wait({ ...watch, cursor }, 20, device);
    await answer(no, false);
    const first = await waiting;
    expect(first.events).toMatchObject([
      { event: "request.decided", request: { requestId: no, state: "refused" } },
    ]);
    const second = wait({ ...watch, cursor: first.cursor }, 20, device);
    await answer(yes, true);
    expect((await second).events).toMatchObject([
      { request: { requestId: yes, state: "done" }, thread: { title: "New" } },
    ]);
  });

  it("is only for an app that may ask for changes, about its own", async () => {
    const thread = await working();
    const requestId = await rename(thread);
    const [denied] = await waitAll([{ requestIds: [requestId] }], 0, {
      access: { permissions: ["threads:read"] },
    });
    expect(denied).toMatchObject({ error: { code: "refused" } });
    const [other] = await waitAll([{ requestIds: [requestId] }], 0, {
      connectionId: `hac_${"c".repeat(22)}`,
      name: "Cursor",
    });
    expect(other).toMatchObject({ error: { code: "not-found" } });
  });
});
