import {
  type OrchestrationEvent,
  OrchestrationEventType,
  type OrchestrationThread,
} from "@ryco/contracts";
import { GuestStreamItem, GuestThreadView } from "@ryco/contracts/guest-share";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  GUEST_EVENT_POLICY,
  guestEventDisposition,
  projectEventForGuest,
  projectThreadForGuest,
} from "./guestProjection.ts";
import {
  EMPTY_GUEST_REDACTION_CONTEXT,
  makeGuestRedactionContext,
  redactGuestText,
} from "./guestRedaction.ts";

const THREAD_ID = "thread-shared";
/** Planted in every field a guest must never receive. */
const CANARY = "CANARY-7f3a";
const SECRET_FILE = `export const apiKey = "${CANARY}-file-contents";`;
const DIFF = `diff --git a/src/secret.ts b/src/secret.ts\n+${SECRET_FILE}`;
const ENV = `ANTHROPIC_API_KEY=${CANARY}-env`;
const WORKSPACE = "/Users/owner/Code/private-repo";

const isGuestItem = Schema.is(GuestStreamItem);
const isGuestView = Schema.is(GuestThreadView);

/** A payload poisoned in every shape the orchestration events use. */
const poisonedPayload = () => ({
  threadId: THREAD_ID,
  projectId: `project-${CANARY}`,
  messageId: "message-1",
  role: "assistant",
  text: "visible text",
  title: "Visible title",
  streaming: false,
  turnId: "turn-1",
  createdAt: "2026-12-09T10:00:00.000Z",
  updatedAt: "2026-12-09T10:00:00.000Z",
  attachments: [{ id: `attachment-${CANARY}`, name: `${CANARY}.png`, path: `${WORKSPACE}/x.png` }],
  modelSelection: { provider: CANARY, model: CANARY },
  branch: `branch-${CANARY}`,
  worktreePath: `${WORKSPACE}/${CANARY}`,
  workspaceRoot: `${WORKSPACE}/${CANARY}`,
  diff: DIFF,
  patch: DIFF,
  files: [{ path: `${WORKSPACE}/src/secret.ts`, contents: SECRET_FILE }],
  env: { ANTHROPIC_API_KEY: `${CANARY}-env` },
  command: `cat .env # ${CANARY}`,
  output: ENV,
  activity: {
    id: "activity-1",
    tone: "tool",
    kind: "tool.completed",
    summary: `Read ${WORKSPACE}/.env ${CANARY}`,
    payload: { input: { file_path: `${WORKSPACE}/.env` }, output: ENV, diff: DIFF },
    turnId: "turn-1",
    createdAt: "2026-12-09T10:00:01.000Z",
  },
  session: {
    threadId: THREAD_ID,
    status: "running",
    providerName: CANARY,
    activeTurnId: "turn-1",
    lastError: CANARY,
    runtimeMode: "full-access",
    updatedAt: "2026-12-09T10:00:00.000Z",
  },
  proposedPlan: { id: "plan", planMarkdown: CANARY },
  checkpoint: { files: [{ path: CANARY }] },
  entry: { text: CANARY },
  message: { messageId: "m", role: "user", text: CANARY, attachments: [] },
  goal: { objective: CANARY },
});

const eventOf = (type: string, payload: unknown = poisonedPayload()): OrchestrationEvent =>
  ({
    sequence: 10,
    eventId: `event-${type}`,
    aggregateKind: "thread",
    aggregateId: THREAD_ID,
    occurredAt: "2026-12-09T10:00:00.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type,
    payload,
  }) as unknown as OrchestrationEvent;

const redaction = makeGuestRedactionContext({
  workspaceRoot: WORKSPACE,
  worktreePath: null,
  homeDir: "/Users/owner",
});

describe("guest event policy", () => {
  it("decides every orchestration event type, and denies unknown types", () => {
    expect(Object.keys(GUEST_EVENT_POLICY).toSorted()).toEqual(
      [...OrchestrationEventType.literals].toSorted(),
    );
    expect(guestEventDisposition("thread.some-future-event")).toBe("deny");
    expect(guestEventDisposition("__proto__")).toBe("deny");
  });

  it("projects only messages, titles, status and activity categories", () => {
    const projected = Object.entries(GUEST_EVENT_POLICY)
      .filter(([, disposition]) => disposition === "project")
      .map(([type]) => type)
      .toSorted();
    expect(projected).toEqual([
      "thread.activity-appended",
      "thread.message-sent",
      "thread.meta-updated",
      "thread.session-set",
      "thread.turn-start-requested",
    ]);
  });

  it.each(OrchestrationEventType.literals)(
    "never passes planted file data, diffs, secrets or paths through %s",
    (type) => {
      const result = projectEventForGuest(eventOf(type), THREAD_ID, redaction);
      const serialized = JSON.stringify(result);
      expect(serialized).not.toContain(CANARY);
      expect(serialized).not.toContain(WORKSPACE);
      if (result.kind === "items") {
        for (const item of result.items) expect(isGuestItem(item)).toBe(true);
      }
      if (GUEST_EVENT_POLICY[type] === "deny") expect(result).toEqual({ kind: "items", items: [] });
      if (GUEST_EVENT_POLICY[type] === "end") {
        expect(result).toEqual({ kind: "end", reason: "thread-unavailable" });
      }
    },
  );

  it("ignores events of every other thread and aggregate", () => {
    for (const type of OrchestrationEventType.literals) {
      const other = { ...eventOf(type), aggregateId: "thread-other" } as OrchestrationEvent;
      expect(projectEventForGuest(other, THREAD_ID, redaction)).toEqual({
        kind: "items",
        items: [],
      });
      const project = { ...eventOf(type), aggregateKind: "project" } as OrchestrationEvent;
      expect(projectEventForGuest(project, THREAD_ID, redaction)).toEqual({
        kind: "items",
        items: [],
      });
    }
  });

  it("gives an activity only its category and time", () => {
    const result = projectEventForGuest(eventOf("thread.activity-appended"), THREAD_ID, redaction);
    expect(result).toEqual({
      kind: "items",
      items: [
        {
          kind: "activity",
          activity: { id: "activity-1", category: "tool", createdAt: "2026-12-09T10:00:01.000Z" },
        },
      ],
    });
    for (const kind of ["tool.started", "task.progress", "runtime.warning", "file.diff", "x"]) {
      const payload = { ...poisonedPayload(), activity: { ...poisonedPayload().activity, kind } };
      expect(
        projectEventForGuest(eventOf("thread.activity-appended", payload), THREAD_ID, redaction),
      ).toEqual({ kind: "items", items: [] });
    }
  });

  it("sends streamed text as deltas and completed text whole, never a system message", () => {
    const streaming = { ...poisonedPayload(), streaming: true, text: "partial" };
    expect(
      projectEventForGuest(eventOf("thread.message-sent", streaming), THREAD_ID, redaction),
    ).toMatchObject({ items: [{ kind: "message-delta", id: "message-1", delta: "partial" }] });
    expect(
      projectEventForGuest(eventOf("thread.message-sent"), THREAD_ID, redaction),
    ).toMatchObject({
      items: [{ kind: "message", message: { text: "visible text", attachmentCount: 1 } }],
    });
    const system = { ...poisonedPayload(), role: "system" };
    expect(
      projectEventForGuest(eventOf("thread.message-sent", system), THREAD_ID, redaction),
    ).toEqual({ kind: "items", items: [] });
  });

  it("reports only whether the agent is working", () => {
    expect(projectEventForGuest(eventOf("thread.session-set"), THREAD_ID, redaction)).toEqual({
      kind: "items",
      items: [{ kind: "status", status: "working" }],
    });
  });
});

describe("guest thread snapshot", () => {
  const thread = {
    id: THREAD_ID,
    projectId: `project-${CANARY}`,
    title: `Fix ${WORKSPACE}/src`,
    modelSelection: { provider: CANARY },
    branch: CANARY,
    worktreePath: `${WORKSPACE}/${CANARY}`,
    latestTurn: null,
    session: null,
    messages: [
      {
        id: "m1",
        role: "user",
        text: `Look at this\n<file_context>\n${SECRET_FILE}\n</file_context>\nand this\n<terminal_context>\n${ENV}\n</terminal_context>`,
        attachments: [{ id: CANARY }],
        turnId: null,
        streaming: false,
        createdAt: "2026-12-09T10:00:00.000Z",
        updatedAt: "2026-12-09T10:00:00.000Z",
      },
      {
        id: "m2",
        role: "assistant",
        text: `Done. The token was sk-ant-${CANARY}abcdefgh in ${WORKSPACE}/src/app.ts`,
        turnId: "t1",
        streaming: false,
        createdAt: "2026-12-09T10:00:02.000Z",
        updatedAt: "2026-12-09T10:00:02.000Z",
      },
      {
        id: "m3",
        role: "system",
        text: CANARY,
        turnId: null,
        streaming: false,
        createdAt: "2026-12-09T10:00:03.000Z",
        updatedAt: "2026-12-09T10:00:03.000Z",
      },
    ],
    activities: [poisonedPayload().activity],
    checkpoints: [{ files: [{ path: CANARY, diff: DIFF }] }],
    proposedPlans: [{ planMarkdown: CANARY }],
    followUpQueue: { entries: [{ text: CANARY }] },
  } as unknown as OrchestrationThread;

  it("carries only the narrow guest view", () => {
    const view = projectThreadForGuest(thread, redaction, {
      name: "Ada",
      expiresAt: "2026-12-10T10:00:00.000Z",
      proposals: [],
    });
    expect(isGuestView(view)).toBe(true);
    expect(Object.keys(view).toSorted()).toEqual(
      [
        "activities",
        "expiresAt",
        "guestName",
        "messages",
        "proposals",
        "status",
        "title",
      ].toSorted(),
    );
    const serialized = JSON.stringify(view);
    expect(serialized).not.toContain(CANARY);
    expect(serialized).not.toContain(WORKSPACE);
    expect(view.title).toBe("Fix <workspace>/src");
    expect(view.messages.map((message) => message.id)).toEqual(["m1", "m2"]);
    expect(view.messages[0]!.text).toContain("[file context hidden from guests]");
    expect(view.messages[0]!.text).toContain("[terminal output hidden from guests]");
    expect(view.messages[0]!.attachmentCount).toBe(1);
    expect(view.messages[1]!.text).toContain("<workspace>/src/app.ts");
  });
});

describe("guest text redaction", () => {
  it("hides context blocks, even unterminated ones", () => {
    expect(
      redactGuestText("before <browser_context>\npage body", EMPTY_GUEST_REDACTION_CONTEXT),
    ).toBe("before [browser context hidden from guests]");
  });

  it("masks credentials and local paths", () => {
    const text = redactGuestText(
      `token=${CANARY}supersecretvalue at /Users/owner/notes and ${WORKSPACE}/a.ts`,
      redaction,
    );
    expect(text).not.toContain(CANARY);
    expect(text).toContain("~/notes");
    expect(text).toContain("<workspace>/a.ts");
  });
});
