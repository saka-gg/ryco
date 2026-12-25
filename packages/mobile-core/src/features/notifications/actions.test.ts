import { ThreadId } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createFakeNotifications } from "../../../test/support/fakeNotifications.ts";
import {
  activity,
  at,
  ENVIRONMENT,
  message,
  session,
  startThreadHost,
  THREAD,
  turn,
} from "../../../test/support/threadHost.ts";
import type { NotificationThreadAction } from "./model/notificationActions.ts";
import {
  NOTIFICATION_ACTION_TTL_MS,
  NOTIFICATION_REPLY_GRACE_MS,
} from "./model/notificationActions.ts";
import { notificationService } from "./service.ts";

const REF = { environmentId: ENVIRONMENT, threadId: ThreadId.make(THREAD) };
const NOW = Date.parse(at(60));

/** The machine is reached through the Hub, whose session has this role; null for a direct pairing. */
const hub = vi.hoisted(() => ({ role: null as "viewer" | null }));
vi.mock("../../connection/nodeMethodCapability.ts", () => ({
  readNodeMethodCapability: () =>
    hub.role === null
      ? { hub: false, allowed: true, reason: null, kind: "ready" }
      : { hub: true, allowed: false, reason: "Viewers may only read.", kind: "role" },
}));

const excerpts = new Map<string, string>();
const removed: string[] = [];
let host: ReturnType<typeof startThreadHost>;
let stopService = () => {};
let responses = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = startThreadHost(
    createFakeNotifications({
      pushKey: {
        isAvailable: () => true,
        ensureKey: async () => ({ publicKey: "", enrollmentId: null }),
        readKey: async () => null,
        setRegistration: async () => undefined,
        deleteKey: async () => undefined,
        readAlertExcerpt: async (_environmentId, threadId) => excerpts.get(threadId) ?? null,
        removeAlertExcerpt: async (_environmentId, threadId) => {
          removed.push(threadId);
          excerpts.delete(threadId);
        },
      },
    }),
  );
  // This phone is paired, which opens the workspace.
  vi.spyOn(host.core.registry.catalog, "readBearerToken").mockResolvedValue("token");
  host.core.preferences.hydratePreferences();
  stopService = notificationService(host.core).start();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  stopService();
  host.dispose();
  hub.role = null;
  excerpts.clear();
  removed.length = 0;
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const waiting = (...activities: object[]) => ({
  latestTurn: turn("running"),
  session: session("running"),
  messages: [message("user-1", "user", "Go")],
  activities,
});
const approval = (requestId: string, fields: object = {}) =>
  activity(`event-${requestId}`, "approval.requested", {
    requestId,
    requestKind: "command",
    detail: "rm -rf dist",
    ...fields,
  });
const SHOWN = { title: "Needs approval", body: "Run command: rm -rf dist", previewsAlways: true };

/** The person tapped an action of an alert about this chat. */
const tap = async (action: NotificationThreadAction) => {
  responses += 1;
  notificationService(host.core).respond({ ref: REF, action, responseKey: String(responses) });
  await host.settle();
};
const approve = (shown = SHOWN, requestId = "r1") =>
  tap({ kind: "approve", turnId: null, requestId, shown });
const deny = () => tap({ kind: "deny", turnId: null, requestId: "r1" });
const reply = (text: string) => tap({ kind: "reply", text });
/** What the chat says went wrong. */
const said = () => host.core.composer.chat(REF).read().session.error;
/** The runner looks at the time again by itself. */
const later = (ms: number) => vi.setSystemTime(Date.now() + ms);
const WAIT = 10_000;
const queued = () => host.core.composer.services.outbox.listThreadOutboxMessages();

describe("answering an approval from its alert", () => {
  it("approves the request the alert showed in full", async () => {
    host.sync(waiting(approval("r1")));
    await approve();
    expect(host.commands()).toMatchObject([
      { type: "thread.approval.respond", requestId: "r1", decision: "accept" },
    ]);
    expect(said()).toBeNull();
  });

  it.each([
    ["the alert was cut short", { ...SHOWN, body: "Run command: rm" }, {}],
    ["iOS may have hidden its text", { ...SHOWN, previewsAlways: false }, {}],
    ["the machine gave a reason it left out", SHOWN, { reason: "Outside the project" }],
    [
      "the machine itself sent only the start",
      { ...SHOWN, body: `Run command: ${"a".repeat(177)}...` },
      { detail: `${"a".repeat(177)}...` },
    ],
  ])("approves nothing when %s", async (_name, shown, fields) => {
    host.sync(waiting(approval("r1", fields)));
    await approve(shown);
    expect(host.commands()).toEqual([]);
    expect(said()).toBe(
      "Not approved: the notification did not show all of this request. Decide here.",
    );
  });

  it("denies what it names, whatever stood there", async () => {
    host.sync(waiting(approval("r1")));
    await deny();
    expect(host.commands()).toMatchObject([{ requestId: "r1", decision: "decline" }]);
  });

  it("leaves a newer request alone", async () => {
    host.sync(
      waiting(
        approval("r1"),
        activity("done", "approval.resolved", { requestId: "r1", decision: "decline" }),
        approval("r2"),
      ),
    );
    await approve();
    expect(host.commands()).toEqual([]);
    expect(said()).toBe("That approval was already answered. Another one waits here.");
  });

  it("waits for the machine, and never trusts a saved copy", async () => {
    host.sync(waiting(approval("r1")));
    host.goOffline();
    await approve();
    expect(host.commands()).toEqual([]);
    host.setConnected(true);
    host.sync();
    await vi.waitFor(() => expect(host.commands()).toHaveLength(1), WAIT);
  });

  it("waits for a request the open chat has not heard of yet", async () => {
    host.sync(waiting());
    await approve();
    expect(said()).toBeNull();
    host.sync(waiting(approval("r1")));
    await vi.waitFor(() => expect(host.commands()).toHaveLength(1), WAIT);
  });

  it("gives up after its time, and says so", async () => {
    host.sync(waiting(approval("r1")));
    host.goOffline();
    await approve();
    later(NOTIFICATION_ACTION_TTL_MS);
    await vi.waitFor(
      () => expect(said()).toContain("could not reach this machine in time to approve"),
      WAIT,
    );
    host.setConnected(true);
    host.sync();
    await host.settle();
    expect(host.commands()).toEqual([]);
  });

  it("answers nothing while this phone may only read", async () => {
    host.setConnected(true, "client");
    host.sync(waiting(approval("r1")));
    await approve();
    await deny();
    expect(host.commands()).toEqual([]);
  });

  it("takes one response once", async () => {
    host.sync(waiting(approval("r1")));
    const route = {
      ref: REF,
      action: { kind: "deny", turnId: null, requestId: "r1" },
      responseKey: "same",
    } as const;
    const service = notificationService(host.core);
    expect(service.respond(route)).toBe(`threads/${ENVIRONMENT}/${THREAD}`);
    expect(service.respond(route)).toBeNull();
    await host.settle();
    expect(host.commands()).toHaveLength(1);
  });
});

describe("replying from an alert", () => {
  const question = (...options: string[]) =>
    activity("ask-event", "user-input.requested", {
      requestId: "ask-1",
      questions: [
        {
          id: "name",
          header: "Name",
          question: "Which name?",
          options: options.map((label) => ({ label, description: label })),
        },
      ],
    });

  it("sends a message of its own and leaves the draft alone", async () => {
    host.sync({ latestTurn: turn("completed"), session: session("ready") });
    const { sessions } = host.core.composer.services;
    sessions.update(REF, { error: "An earlier problem." });
    await reply("Ship it");
    await vi.waitFor(
      () =>
        expect(host.commands()).toMatchObject([
          { type: "thread.turn.start", message: { text: "Ship it" } },
        ]),
      WAIT,
    );
    expect(said()).toBeNull();
  });

  it("queues it when the machine stays away", async () => {
    host.sync({ latestTurn: turn("completed"), session: session("ready") });
    host.goOffline();
    await reply("Later");
    expect(queued()).toEqual([]);
    later(NOTIFICATION_REPLY_GRACE_MS);
    await vi.waitFor(
      () => expect(queued()).toMatchObject([{ threadId: THREAD, text: "Later" }]),
      WAIT,
    );
    expect(host.commands()).toEqual([]);
  });

  it("does not answer a question that needs a choice", async () => {
    host.sync(waiting(question("One", "Two")));
    await reply("One");
    expect(host.commands()).toEqual([]);
    expect(said()).toContain("needs a choice");
  });
});

describe("a chat opened from its alert", () => {
  const leave = (fields: object = {}) =>
    excerpts.set(
      THREAD,
      JSON.stringify({
        v: 1,
        e: ENVIRONMENT,
        th: THREAD,
        k: "approval",
        rq: "r1",
        at: NOW - 1_000,
        x: { a: { k: "command", d: "rm -rf dist" } },
        ...fields,
      }),
    );

  it("shows what the alert asked until the machine answers, without a button that works", async () => {
    host.sync();
    host.goOffline();
    leave();
    const requests = host.open("requests");
    await host.settle();
    expect(requests.read()).toMatchObject({
      state: { attention: "approval" },
      lists: { approvals: [{ id: "r1", detail: "rm -rf dist", canAnswer: false }] },
    });
    expect(
      (await host.run("answerApproval", { requestId: "r1", allow: true })).error,
    ).toBeDefined();
    expect(host.commands()).toEqual([]);

    // The machine says it was answered meanwhile.
    host.setConnected(true);
    host.sync(waiting());
    await host.settle();
    expect(requests.read().lists.approvals).toEqual([]);
    expect(removed).toEqual([THREAD]);
  });

  it("gives way to the live chat on a phone that may only read", async () => {
    hub.role = "viewer";
    host.sync(waiting(approval("r2")));
    leave();
    const requests = host.open("requests");
    await vi.waitFor(() => expect(removed).toEqual([THREAD]), WAIT);
    await host.settle();
    expect(requests.read().lists.approvals).toMatchObject([{ id: "r2", canAnswer: false }]);
  });

  it("shows a request once when the saved copy has it too", async () => {
    host.sync(waiting(approval("r1")));
    host.goOffline();
    leave();
    const requests = host.open("requests");
    await host.settle();
    expect(requests.read().lists.approvals).toHaveLength(1);
  });

  it("leaves one of another machine or an old one out", async () => {
    host.goOffline();
    leave({ e: "environment-2" });
    const requests = host.open("requests");
    await host.settle();
    expect(requests.read().lists.approvals).toEqual([]);
    requests.close();
    leave({ at: NOW - 3 * 60 * 60_000 });
    const again = host.open("requests");
    await host.settle();
    expect(again.read().lists.approvals).toEqual([]);
  });

  it("shows a question, closed for answers", async () => {
    host.goOffline();
    leave({
      k: "input",
      rq: undefined,
      x: { u: { rq: "ask-1", qs: [{ id: "q", q: "Which one?", o: ["One", "Two"] }] } },
    });
    const requests = host.open("requests");
    await host.settle();
    expect(requests.read().lists.questions).toMatchObject([
      { id: "ask-1", editable: false, canSubmit: false, canDismiss: false },
    ]);
  });
});
