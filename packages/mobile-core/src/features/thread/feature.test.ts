import type { AgentControlClientExecutionPreviewState } from "@ryco/client-runtime/projectCopy/agentControlExecutor";
import { applyShellEvent, useStore } from "@ryco/client-runtime/state/threads";
import {
  AgentControlProposalId,
  AgentControlRequestId,
  DeviceUdid,
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  THREAD_FILES_ARRIVING_ACTIVITY_KIND,
  ThreadId,
  TurnId,
  type AgentControlProposalView,
  type OrchestrationEvent,
  type DeviceAvailability,
} from "@ryco/contracts";
import { useDeviceStateStore } from "@ryco/client-runtime/state/device";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import {
  activity,
  at,
  HERE,
  message,
  session,
  startThreadHost,
  THREAD,
  turn,
} from "../../../test/support/threadHost.ts";

type Host = ReturnType<typeof startThreadHost>;
let host: Host;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"], now: Date.parse(at(60)) });
  host = startThreadHost();
});
afterEach(() => {
  expect(host.logged).toEqual([]);
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

const COMMAND = {
  itemType: "command_execution",
  title: "Ran command",
  detail: "bun run test",
  data: {
    item: {
      type: "commandExecution",
      command: "bun run test",
      aggregatedOutput: "2 failed",
      exitCode: 1,
    },
  },
};
const PLAN = "# Speed up the build\n\n1. Cache it\n2. Measure it";
const plan = (fields: object = {}) => ({
  id: "plan-1",
  turnId: "turn-1",
  planMarkdown: PLAN,
  createdAt: at(4),
  updatedAt: at(4),
  ...fields,
});

describe("the conversation", () => {
  it("keeps the chat streaming for as long as it is on screen", async () => {
    const timeline = host.open("timeline");
    expect(host.supervised.retain).toHaveBeenCalledWith(HERE.environmentId, THREAD, { view: true });
    expect(host.supervised.focus).toHaveBeenCalledOnce();
    timeline.close();
    expect(host.supervised.release).toHaveBeenCalledOnce();
    expect(host.supervised.blur).toHaveBeenCalledOnce();
  });

  it("says that an empty chat is empty", () => {
    expect(host.open("timeline").read()).toMatchObject({
      state: {
        phase: "ready",
        emptyState: {
          title: "Fix the build",
          detail: "No messages yet. Send one to get started.",
        },
        live: {
          working: false,
          turnId: null,
          runningSince: null,
          arriving: false,
          lastSentRowId: null,
        },
      },
      lists: { rows: [], steps: [] },
    });
  });

  it("says why a chat that was never read stays empty while its machine is away", async () => {
    // Known from the saved list alone, as after a start without its machine.
    useStore.setState((state) => ({
      environmentStateById: Object.fromEntries(
        Object.entries(state.environmentStateById).map(([id, environment]) => [
          id,
          { ...environment, threadHistoryByThreadId: {}, messageIdsByThreadId: {} },
        ]),
      ),
    }));
    const timeline = host.open("timeline");
    expect(timeline.read().state).toMatchObject({ phase: "loading", emptyState: null });
    host.setConnected(false);
    const connectionState = (state: "connecting" | "error") =>
      host.core.registry.catalog.runtimeStore
        .getState()
        .patch(HERE.environmentId, { connectionState: state });
    connectionState("connecting");
    await host.settle();
    expect(timeline.read().state).toMatchObject({ phase: "loading", emptyState: null });
    connectionState("error");
    await vi.waitFor(() =>
      expect(timeline.read().state).toMatchObject({
        phase: "loading",
        emptyState: { title: "Fix the build", detail: expect.stringContaining("Studio") },
      }),
    );
  });

  it("shows a chat the machine no longer has as missing", () => {
    expect(host.open("timeline", { threadId: "gone" }).read().state.phase).not.toBe("ready");
  });

  it("shows sent messages with their files and replies as markdown", () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [
        message("user-1", "user", "Look at this", {
          attachments: [
            { type: "image", id: "shot", name: "shot.png", mimeType: "image/png", sizeBytes: 2048 },
            {
              type: "file",
              id: "log",
              name: "build.log",
              mimeType: "text/plain",
              sizeBytes: 12_000,
            },
          ],
        }),
        message("user-2", "user", "And this", { dispatchMode: "steer", createdAt: at(2) }),
        message("reply-1", "assistant", "**Done**", { createdAt: at(3) }),
        message("system-1", "system", "Note", { createdAt: at(4) }),
      ],
    });
    const { state, lists } = host.open("timeline").read();
    expect(lists.rows.map(({ kind, text }) => [kind, text])).toEqual([
      ["user", "Look at this"],
      ["user", "And this"],
      ["assistant", "**Done**"],
      ["system", "Note"],
    ]);
    const [first, steered, reply] = lists.rows;
    expect(first?.message?.attachments).toMatchObject([
      { id: "shot", kind: "image", name: "shot.png", autoLoad: true, sizeBytes: 2048 },
      { id: "log", kind: "file", name: "build.log", autoLoad: false },
    ]);
    expect(first?.message).toMatchObject({ messageId: "user-1", steered: false, canCopy: true });
    expect(steered?.message?.steered).toBe(true);
    expect(reply?.message?.attachments).toEqual([]);
    expect(state.live.lastSentRowId).toBe(steered?.id);
    expect(state.emptyState).toBeNull();
  });

  it("says that a steered message waits for the turn's next step, until the turn goes on", async () => {
    const first = message("user-1", "user", "Run the tests");
    const reply = message("reply-1", "assistant", "Running them.", { createdAt: at(1) });
    const steer = message("user-2", "user", "Only the new ones", {
      dispatchMode: "steer",
      turnId: "turn-1",
      createdAt: at(2),
    });
    const running = { latestTurn: turn("running"), session: session("running") };
    host.sync({ ...running, messages: [first, reply, steer] });
    const timeline = host.open("timeline");
    const pickup = () =>
      timeline.read().lists.rows.map(({ message }) => message?.pickupLabel ?? null);
    expect(pickup()).toEqual([null, null, "Picking this up at the next step"]);

    host.sync({
      ...running,
      messages: [
        first,
        reply,
        steer,
        message("reply-2", "assistant", "Fine.", { createdAt: at(3) }),
      ],
    });
    await eventually(() => expect(pickup()).toEqual([null, null, null, null]));

    // A turn that ended without another word waits for nothing either.
    host.sync({ latestTurn: turn("completed"), messages: [first, reply, steer] });
    await eventually(() => expect(pickup()).toEqual([null, null, null]));
  });

  it("sends only the words a streaming reply gained", async () => {
    const sent = message("user-1", "user", "Hello");
    const reply = (text: string, streaming = true) =>
      message("reply-1", "assistant", text, { createdAt: at(3), streaming });
    const running = { latestTurn: turn("running"), session: session("running") };
    host.sync({ ...running, messages: [sent, reply("I am ")] });
    const timeline = host.open("timeline");
    expect(timeline.read().state.live).toMatchObject({
      working: true,
      turnId: "turn-1",
      runningSince: at(1),
      arriving: true,
    });

    host.sync({ messages: [sent, reply("I am looking")] });
    await host.settle();
    const row = timeline.read().lists.rows[1];
    expect(timeline.deltas().map(({ body }) => body)).toEqual([
      { seq: 1, lists: { rows: { append: [{ id: row?.id, field: "text", text: "looking" }] } } },
    ]);
    expect(row).toMatchObject({ text: "I am looking", streaming: true });
    expect(row?.message?.canCopy).toBe(false);

    host.sync({
      latestTurn: turn("completed"),
      session: session("ready"),
      messages: [sent, reply("I am looking.", false)],
    });
    await host.settle();
    expect(timeline.read().lists.rows[1]).toMatchObject({
      text: "I am looking.",
      streaming: false,
    });
    expect(timeline.read().state.live).toMatchObject({ working: false, arriving: false });
  });

  it("offers to copy the last reply of a turn, once the turn has ended", async () => {
    const note = (id: string, second: number) =>
      message(id, "assistant", id, { createdAt: at(second) });
    const messages = [message("user-1", "user", "Go"), note("note-1", 2), note("note-2", 4)];
    const step = activity("step", "tool.completed", COMMAND, { tone: "tool", createdAt: at(8) });
    const running = { latestTurn: turn("running"), session: session("running") };
    host.sync({ ...running, messages });
    const timeline = host.open("timeline");
    const copyable = () =>
      timeline
        .read()
        .lists.rows.filter((row) => row.message?.canCopy)
        .map(({ text }) => text);
    expect(copyable()).toEqual(["Go"]);
    // A finished reply marks the turn as completed while the session still works on it.
    useStore.getState().applyOrchestrationEvents(
      [
        {
          type: "thread.message-sent",
          payload: {
            threadId: ThreadId.make(THREAD),
            messageId: MessageId.make("note-3"),
            role: "assistant",
            text: "note-3",
            turnId: TurnId.make("turn-1"),
            streaming: false,
            createdAt: at(5),
            updatedAt: at(5),
          },
        } as OrchestrationEvent,
      ],
      HERE.environmentId,
    );
    await host.settle();
    expect(timeline.read().lists.rows.at(-1)?.text).toBe("note-3");
    expect(copyable()).toEqual(["Go"]);
    host.sync({ messages: [...messages, note("final", 6)], activities: [step] });
    await host.settle();
    expect(copyable()).toEqual(["Go"]);

    // The turn ends with a step after its last words.
    host.sync({ latestTurn: turn("completed"), session: session("ready") });
    await host.settle();
    expect(timeline.read().lists.rows.at(-1)?.kind).toBe("work");
    expect(copyable()).toEqual(["Go", "final"]);
  });

  it("does not offer it in a saved copy of a chat whose turn ran", () => {
    host.sync({
      latestTurn: turn("running"),
      session: session("running"),
      messages: [message("user-1", "user", "Go"), message("note", "assistant", "A note")],
    });
    host.goOffline();
    const { rows } = host.open("timeline").read().lists;
    expect(rows.map((row) => row.message?.canCopy)).toEqual([true, false]);
  });

  it("offers to undo a turn's files on its reply, whether that one can be copied or not", () => {
    host.sync({
      latestTurn: turn("completed"),
      session: session("ready"),
      messages: [
        message("user-1", "user", "Go"),
        message("note", "assistant", "A note", { createdAt: at(2) }),
        message("final", "assistant", "Done", { createdAt: at(6) }),
      ],
      checkpoints: [
        {
          turnId: "turn-1",
          checkpointTurnCount: 1,
          checkpointRef: "refs/ryco/1",
          status: "ready",
          files: [{ path: "a.ts", kind: "modified", additions: 1, deletions: 0 }],
          assistantMessageId: "note",
          completedAt: at(9),
        },
      ],
    });
    host.connectComposer({});
    const { rows } = host.open("timeline").read().lists;
    expect(rows.map(({ message: shown }) => [shown?.canCopy, shown?.canUndoFiles])).toEqual([
      [true, false],
      [false, true],
      [true, false],
    ]);
  });

  it("folds the agent's steps into one row and lists them apart", () => {
    host.sync({
      latestTurn: turn("completed"),
      messages: [message("user-1", "user", "Test it")],
      activities: [
        activity("step-1", "tool.completed", COMMAND, { tone: "tool", createdAt: at(2) }),
        activity(
          "step-2",
          "tool.completed",
          { ...COMMAND, detail: "bun run lint", data: { item: { command: "bun run lint" } } },
          { tone: "tool", createdAt: at(3) },
        ),
      ],
    });
    const { rows, steps } = host.open("timeline").read().lists;
    expect(rows.map(({ kind }) => kind)).toEqual(["user", "work"]);
    expect(rows[1]).toMatchObject({ streaming: false, work: { running: false } });
    expect(rows[1]?.work?.accessibilityLabel).toContain("2 steps");
    expect(steps).toHaveLength(2);
    expect(steps.every(({ rowId }) => rowId === rows[1]?.id)).toBe(true);
    expect(steps[0]).toMatchObject({
      subtitle: "bun run test",
      subtitleIsCommand: true,
      failed: true,
      statusLabel: "exit 1",
      expandable: true,
    });
    const step = host.open("step", { stepId: steps[0]?.id }).read();
    expect(step.state).toMatchObject({ loading: false, canRetry: false, note: null });
    expect(step.state.output).toContain("2 failed");
  });

  it("shows a compacted context, an answered question and a proposed plan", () => {
    host.sync({
      latestTurn: turn("completed"),
      session: session("ready"),
      messages: [message("user-1", "user", "Plan it")],
      activities: [
        activity("compacted", "context-compaction", {}, { createdAt: at(2) }),
        activity("asked", "user-input.requested", QUESTION, { createdAt: at(2) }),
        activity(
          "answered",
          "user-input.resolved",
          { requestId: "ask-1", answers: { color: "Red" } },
          { createdAt: at(3) },
        ),
      ],
      proposedPlans: [plan()],
    });
    const { rows } = host.open("timeline").read().lists;
    const find = (kind: string) => rows.find((row) => row.kind === kind);
    expect(find("marker")).toMatchObject({
      text: "Context compacted",
      marker: { kind: "compaction", tone: "normal" },
    });
    expect(find("exchange")?.exchange).toMatchObject({
      questions: [{ question: "Which color?", answer: "Red" }],
      cancelledLabel: null,
    });
    expect(find("plan")?.plan).toMatchObject({
      planId: "plan-1",
      title: "Speed up the build",
      canImplement: true,
      implemented: false,
    });
  });

  it("reads older messages as the list asks for them", async () => {
    const messages = [message("user-1", "user", "Hello")];
    host.sync({ messages }, { hasMoreBefore: true });
    const timeline = host.open("timeline");
    expect(timeline.read().state.older).toEqual({
      available: true,
      loading: false,
      failed: false,
      label: "Load earlier history",
    });
    const load = (trigger: string, readerDragged: boolean) =>
      host.run("loadOlder", { trigger, readerDragged });
    expect(await load("start-reached", false)).toEqual({ value: { loaded: true } });
    expect(host.supervised.loadOlder).toHaveBeenLastCalledWith(
      expect.objectContaining({ priority: "speculative", limit: 30, collection: "messages" }),
    );
    await load("tap", false);
    expect(host.supervised.loadOlder).toHaveBeenLastCalledWith(
      expect.objectContaining({ priority: "foreground", limit: 100 }),
    );
    host.supervised.loadOlder.mockRejectedValueOnce(new Error("socket closed"));
    expect((await load("tap", true)).value).toEqual({ loaded: false });

    host.sync({
      messages: [message("user-0", "user", "Before", { createdAt: at(0) }), ...messages],
    });
    await host.settle();
    expect(timeline.read().lists.rows.map(({ text }) => text)).toEqual(["Before", "Hello"]);
    expect(timeline.read().state.older.available).toBe(false);
    host.supervised.loadOlder.mockClear();
    await load("tap", true);
    expect(host.supervised.loadOlder).not.toHaveBeenCalled();
  });

  it("finds a linked message, loading the history around it", async () => {
    host.sync({ messages: [message("user-1", "user", "Hello")] });
    const rowId = host.open("timeline").read().lists.rows[0]?.id;
    expect(await host.run("showMessage", { messageId: "user-1" })).toEqual({ value: { rowId } });
    expect(host.supervised.loadAround).not.toHaveBeenCalled();
    expect(await host.run("showMessage", { messageId: "older" })).toEqual({
      value: { rowId: null },
    });
    expect(host.supervised.loadAround).toHaveBeenCalledWith(
      expect.objectContaining({ messageId: "older", limit: 101 }),
    );
  });

  it("reads a very long message whole, to copy it or to show it", async () => {
    host.sync({
      messages: [
        message("long", "assistant", "The start", { textPreview: { fullLength: 20_000 } }),
      ],
    });
    const timeline = host.open("timeline");
    expect(timeline.read().lists.rows[0]?.message?.wholeTextLabel).toBe(
      "Show whole message (20,000 characters)",
    );
    const { getMessageText } = host.machine.orchestration;
    getMessageText.mockRejectedValueOnce(new Error("gone"));
    expect((await host.run("readMessageText", { messageId: "long" })).error).toEqual({
      code: "failed",
      message: "Couldn't load the whole message.",
    });
    getMessageText.mockResolvedValue({ text: "The start and the end", truncated: false });
    expect(await host.run("showWholeMessage", { messageId: "long" })).toEqual({ value: {} });
    await host.settle();
    expect(timeline.read().lists.rows[0]).toMatchObject({
      text: "The start and the end",
      message: { wholeTextLabel: null },
    });
    expect(await host.run("readMessageText", { messageId: "long" })).toEqual({
      value: { text: "The start and the end", truncated: false },
    });
  });

  it("reads a file a message carries", async () => {
    host.sync({
      messages: [
        message("user-1", "user", "Look at this", {
          attachments: [
            { type: "image", id: "shot", name: "shot.png", mimeType: "image/png", sizeBytes: 3 },
          ],
        }),
      ],
    });
    const read = () => host.run("readAttachment", { messageId: "user-1", attachmentId: "shot" });
    host.machine.chatAttachments.readChunk.mockRejectedValueOnce(new Error("gone"));
    expect((await read()).error).toEqual({
      code: "failed",
      message: "This file could not be loaded.",
    });
    host.machine.chatAttachments.readChunk.mockResolvedValue({
      dataBase64: "AQID",
      offset: 0,
      nextOffset: null,
      totalBytes: 3,
    });
    expect(await read()).toEqual({ value: { base64: "AQID" } });
  });

  it("shows an image's small copy, and a large original only when asked", async () => {
    host.sync({
      messages: [
        message("user-1", "user", "Look", {
          attachments: [
            {
              type: "file",
              id: "shot",
              name: "shot.png",
              mimeType: "image/tiff",
              sizeBytes: 40_000_000,
            },
          ],
        }),
      ],
    });
    const read = (asked: boolean) =>
      host.run("readAttachmentPreview", { messageId: "user-1", attachmentId: "shot", asked });
    const { readChunk } = host.machine.chatAttachments;
    const small = { dataBase64: "AQID", offset: 0, nextOffset: null, totalBytes: 3, preview: true };
    readChunk.mockResolvedValueOnce(small);
    expect(await read(false)).toEqual({ value: { base64: "AQID" } });
    expect(readChunk).toHaveBeenCalledWith(expect.objectContaining({ preview: 1024 }));

    // This machine makes no small copies.
    readChunk.mockResolvedValue({ ...small, preview: false, totalBytes: 40_000_000 });
    expect(await read(false)).toEqual({ value: { base64: null } });
    readChunk.mockRejectedValue(new Error("gone"));
    expect((await read(true)).error?.message).toBe("This file could not be loaded.");
  });

  it("says where an image in a message comes from", async () => {
    const load = (source: string) => host.run("loadImage", { source, asked: false });
    expect(await load("https://example.com/a.png?x=1")).toEqual({
      value: { image: { kind: "fetch", url: "https://example.com/a.png?x=1" } },
    });
    const { readFileBinary } = host.machine.projects;
    expect(await load("docs/a%20b.png")).toEqual({
      value: { image: { kind: "data", base64: "AQID" } },
    });
    expect(readFileBinary).toHaveBeenCalledWith({
      cwd: "/work/ryco",
      relativePath: "docs/a b.png",
    });
    readFileBinary.mockClear();
    const error = { code: "failed", message: "This image could not be loaded." };
    for (const source of ["http://example.com/a.png", "/etc/hosts.png", "../up.png"]) {
      expect((await load(source)).error).toEqual(error);
    }
    expect(readFileBinary).not.toHaveBeenCalled();
    readFileBinary.mockRejectedValueOnce(new Error("too large"));
    expect((await load("a.png")).error).toEqual(error);
  });

  it("implements, exports and saves a plan", async () => {
    host.sync({
      latestTurn: turn("completed"),
      session: session("ready"),
      messages: [message("user-1", "user", "Plan it")],
      proposedPlans: [plan()],
      interactionMode: "plan",
    });
    const params = { planId: "plan-1" };
    expect(await host.run("exportPlan", params)).toMatchObject({
      value: { filename: expect.stringMatching(/\.md$/), contents: expect.stringContaining(PLAN) },
    });
    expect((await host.run("savePlan", { ...params, path: "../up.md" })).error?.message).toBe(
      "Use a path inside the chat's folder.",
    );
    expect(await host.run("savePlan", { ...params, path: "plan.md" })).toEqual({ value: {} });
    expect(host.machine.projects.writeFile).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/work/ryco", relativePath: "plan.md" }),
    );
    expect(await host.run("implementPlan", { ...params, inNewChat: false })).toEqual({
      value: { threadId: null },
    });
    expect(host.commands().map(({ type }) => type)).toEqual([
      "thread.interaction-mode.set",
      "thread.turn.start",
    ]);

    host.sync({ proposedPlans: [plan({ implementedAt: at(8) })] });
    expect((await host.run("implementPlan", { ...params, inNewChat: false })).error?.code).toBe(
      "not-ready",
    );
  });

  it("asks before it goes back, and refuses while the agent works", async () => {
    const chat = {
      latestTurn: turn("completed", { assistantMessageId: "reply-1" }),
      session: session("ready"),
      messages: [
        message("user-1", "user", "Change it"),
        message("reply-1", "assistant", "Changed", { createdAt: at(3) }),
      ],
      checkpoints: [
        {
          turnId: "turn-1",
          checkpointTurnCount: 1,
          checkpointRef: "refs/ryco/1",
          status: "ready",
          files: [{ path: "a.ts", kind: "modified", additions: 1, deletions: 0 }],
          assistantMessageId: "reply-1",
          completedAt: at(4),
        },
      ],
    };
    host.sync(chat);
    const timeline = host.open("timeline");
    const messages = () => timeline.read().lists.rows.map((row) => row.message);
    // Nothing could take the message back before the composer is there.
    expect(messages()).toMatchObject([{ canEdit: false }, { canUndoFiles: true }]);
    const hold = vi.fn();
    host.connectComposer({
      returned: { heldAttachments: () => [], refuse: () => null, load: vi.fn(), hold },
    });
    await host.settle();
    expect(messages()).toMatchObject([{ canEdit: true }, { canUndoFiles: true }]);

    const edit = { messageId: "user-1", target: "edit" };
    expect((await host.run("revertChoice", edit)).value).toMatchObject({
      options: [{ mode: "keep-files" }, { mode: "restore-files", destructive: true }],
    });
    const undo = { messageId: "reply-1", target: "undo-files" };
    expect((await host.run("revertChoice", undo)).value).toMatchObject({
      options: [{ mode: "keep-chat" }, { mode: "restore-files" }],
    });
    expect((await host.run("revert", { ...undo, mode: "keep-files" })).error?.code).toBe(
      "not-ready",
    );
    // The machine journals what came of each revert in the chat.
    const verdict = (payload: object) =>
      host.machine.orchestration.dispatchCommand.mockImplementationOnce(async (sent) => {
        host.sync({
          activities: [
            activity(`checkpoint-revert:${String(sent.commandId)}`, "checkpoint.revert", payload, {
              turnId: null,
            }),
          ],
        });
        return { sequence: 1 };
      });
    verdict({ status: "failed", detail: "The files are locked." });
    expect((await host.run("revert", { ...undo, mode: "keep-chat" })).error).toEqual({
      code: "failed",
      message: "The files are locked.",
    });
    verdict({ status: "completed" });
    expect(await host.run("revert", { ...edit, mode: "keep-files" })).toEqual({
      value: { notice: null },
    });
    expect(hold).toHaveBeenCalledWith(expect.stringContaining(THREAD), {
      prompt: "Change it",
      attachments: [],
    });

    host.sync({ latestTurn: turn("running"), session: session("running") });
    await host.settle();
    expect(messages()).toMatchObject([{ canEdit: false }, { canUndoFiles: false }]);
    expect((await host.run("revertChoice", edit)).error?.code).toBe("not-ready");
  });
});

const QUESTION = {
  requestId: "ask-1",
  questions: [
    {
      id: "color",
      header: "Color",
      question: "Which color?",
      options: [
        { label: "Red", description: "Warm" },
        { label: "Blue", description: "Cold" },
      ],
    },
  ],
};
const waiting = (...activities: ReadonlyArray<ReturnType<typeof activity>>) => ({
  latestTurn: turn("running"),
  session: session("running"),
  messages: [message("user-1", "user", "Go")],
  activities,
});
const APPROVAL = activity("approval-event", "approval.requested", {
  requestId: "approve-1",
  requestKind: "command",
  detail: "rm -rf dist",
});

describe("approvals", () => {
  const answer = (allow: boolean) => host.run("answerApproval", { requestId: "approve-1", allow });

  it("shows the decision at once and until the machine settles it", async () => {
    host.sync(waiting(APPROVAL));
    const requests = host.open("requests");
    expect(requests.read()).toMatchObject({
      state: { attention: "approval", attentionLabel: "Approval needed" },
      lists: {
        approvals: [
          {
            id: "approve-1",
            title: "Approval needed",
            kindLabel: "Run command",
            detail: "rm -rf dist",
            canAnswer: true,
            chosenLabel: null,
          },
        ],
      },
    });
    expect(await answer(true)).toEqual({ value: { delivered: true } });
    expect(host.commands()).toMatchObject([
      { type: "thread.approval.respond", requestId: "approve-1", decision: "accept" },
    ]);
    await host.settle();
    expect(requests.read().lists.approvals).toMatchObject([
      { chosenLabel: "Allowed", canAnswer: false, error: null },
    ]);
    expect((await answer(false)).error?.code).toBe("not-ready");

    host.sync({
      activities: [
        APPROVAL,
        activity("done", "approval.resolved", { requestId: "approve-1", decision: "accept" }),
      ],
    });
    await host.settle();
    expect(requests.read()).toMatchObject({ state: { attention: null }, lists: { approvals: [] } });
  });

  it("says when the machine sent only the start of a command", () => {
    const ask = (detail: string) =>
      activity("approval-event", "approval.requested", {
        requestId: "approve-1",
        requestKind: "command",
        detail,
      });
    const note = () =>
      (host.open("requests").read().lists.approvals as readonly { note: string | null }[])[0]!.note;
    host.sync(waiting(ask(`${"a".repeat(177)}...`)));
    expect(note()).toContain("only the start");
    host.sync(waiting(ask("a".repeat(180))));
    expect(note()).toBeNull();
    host.sync(waiting(ask("echo ...")));
    expect(note()).toBeNull();
  });

  it("offers the decision again when it could not be delivered", async () => {
    host.sync(waiting(APPROVAL));
    const requests = host.open("requests");
    host.machine.orchestration.dispatchCommand.mockRejectedValueOnce(new Error("socket closed"));
    const error = "The decision could not be delivered. Reconnect and try again.";
    expect(await answer(false)).toEqual({ value: { delivered: false } });
    await host.settle();
    expect(requests.read().lists.approvals).toMatchObject([
      { chosenLabel: null, canAnswer: true, error },
    ]);
  });

  it("only shows what a saved copy still holds", async () => {
    host.sync(waiting(APPROVAL));
    host.goOffline();
    expect(host.open("requests").read().lists.approvals).toMatchObject([{ canAnswer: false }]);
    expect((await answer(true)).error?.code).toBe("not-ready");
    expect(host.commands()).toEqual([]);
  });

  it("refuses one that is no longer waiting", async () => {
    expect((await answer(true)).error).toEqual({
      code: "not-ready",
      message: "This request is no longer waiting.",
    });
  });
});

describe("questions", () => {
  const params = { requestId: "ask-1" };

  it("keeps a draft, submits it and forgets it", async () => {
    host.sync(waiting(activity("ask", "user-input.requested", QUESTION)));
    const requests = host.open("requests");
    const question = () => requests.read().lists.questions[0];
    expect(requests.read().state.attention).toBe("question");
    expect(question()).toMatchObject({
      id: "ask-1",
      editable: true,
      canSubmit: false,
      canDismiss: false,
      fields: [{ id: "color", customAnswer: null }],
    });
    expect((await host.run("submitAnswers", params)).error?.code).toBe("not-ready");
    expect((await host.run("dismissQuestion", params)).error?.code).toBe("not-ready");
    const choice = { ...params, questionId: "color" };
    expect((await host.run("writeAnswer", { ...choice, text: "Green" })).error?.code).toBe(
      "not-ready",
    );
    await host.run("chooseAnswer", { ...choice, option: "Blue" });
    await host.settle();
    expect(question()?.fields[0]?.options.map(({ selected }) => selected)).toEqual([false, true]);
    expect(question()?.canSubmit).toBe(true);

    host.machine.orchestration.dispatchCommand.mockRejectedValueOnce(new Error("socket closed"));
    expect(await host.run("submitAnswers", params)).toEqual({ value: { delivered: false } });
    await host.settle();
    expect(question()).toMatchObject({
      canSubmit: true,
      error: "The answers could not be delivered. Reconnect and try again.",
    });
    expect(await host.run("submitAnswers", params)).toEqual({ value: { delivered: true } });
    expect(host.commands().at(-1)).toMatchObject({
      type: "thread.user-input.respond",
      requestId: "ask-1",
      answers: { color: "Blue" },
    });
    await host.settle();
    expect(question()?.fields[0]?.options.some(({ selected }) => selected)).toBe(false);
  });

  it("takes a written answer to an optional question, or none", async () => {
    host.sync(
      waiting(
        activity("optional", "user-input.requested", {
          ...QUESTION,
          nonBlocking: true,
          userInputIdentity: { requestEventId: "optional" },
        }),
      ),
    );
    const requests = host.open("requests");
    expect(requests.read().state.attention).toBeNull();
    const [optional] = requests.read().lists.questions;
    expect(optional).toMatchObject({
      id: "optional",
      canDismiss: true,
      fields: [{ customAnswer: "" }],
    });
    const own = { requestId: "optional" };
    await host.run("writeAnswer", { ...own, questionId: "color", text: "Green" });
    await host.settle();
    expect(requests.read().lists.questions[0]).toMatchObject({
      canSubmit: true,
      fields: [{ customAnswer: "Green" }],
    });
    expect(await host.run("dismissQuestion", own)).toEqual({ value: { delivered: true } });
    expect(host.commands()).toMatchObject([{ type: "thread.user-input.respond", answers: {} }]);
  });

  it("cannot be answered from a saved copy", async () => {
    host.sync(waiting(activity("ask", "user-input.requested", QUESTION)));
    host.goOffline();
    expect(host.open("requests").read().lists.questions[0]?.editable).toBe(false);
    expect(
      (await host.run("chooseAnswer", { ...params, questionId: "color", option: "Red" })).error
        ?.code,
    ).toBe("not-ready");
  });
});

const EXPIRES = "2099-01-01T00:00:00.000Z";
const SECRET_ID = `secret-request-${"d".repeat(32)}`;
const SECRET = activity("secret", "secret.requested", {
  requestId: SECRET_ID,
  key: "SERVICE_KEY",
  purpose: "Read the database",
  file: ".env",
  expiresAt: EXPIRES,
  checkoutId: "c".repeat(32),
});
const TYPED = ["typed", "on", "the", "phone"].join("-");

describe("secret requests", () => {
  const params = { requestId: SECRET_ID };

  it("saves the value on the machine and never sends it back", async () => {
    host.sync(waiting(SECRET));
    const requests = host.open("requests");
    expect(requests.read()).toMatchObject({
      state: { attention: "question", attentionLabel: "Input needed" },
      lists: {
        secrets: [
          {
            heading: "The agent asks for SERVICE_KEY",
            purpose: "Read the database",
            canAnswer: true,
            disabledReason: null,
          },
        ],
      },
    });
    const { answerSecretRequest } = host.machine.threads;
    expect((await host.run("answerSecret", { ...params, value: " " })).error?.code).toBe(
      "not-ready",
    );
    answerSecretRequest.mockRejectedValueOnce(new Error(`refused ${TYPED}`));
    expect(await host.run("answerSecret", { ...params, value: TYPED })).toEqual({
      value: { delivered: false },
    });
    answerSecretRequest.mockResolvedValue({ status: "provided" });
    expect(await host.run("answerSecret", { ...params, value: TYPED })).toEqual({
      value: { delivered: true },
    });
    expect(answerSecretRequest).toHaveBeenLastCalledWith(
      expect.objectContaining({ threadId: THREAD, requestId: SECRET_ID }),
    );
    await host.settle();
    const [card] = requests.read().lists.secrets;
    expect(card).toMatchObject({ canAnswer: false, error: null });
    expect(card?.outcome).toContain("SERVICE_KEY");
    expect(JSON.stringify(host.received)).not.toContain(TYPED);
    expect((await host.run("declineSecret", params)).error?.code).toBe("not-ready");
  });

  it("is for the machine's owner", async () => {
    host.setConnected(true, "client");
    host.sync(waiting(SECRET));
    const [card] = host.open("requests").read().lists.secrets;
    expect(card?.canAnswer).toBe(false);
    expect(card?.disabledReason).toBeTruthy();
    expect((await host.run("declineSecret", params)).error).toEqual({
      code: "not-ready",
      message: card?.disabledReason,
    });
    expect(host.machine.threads.answerSecretRequest).not.toHaveBeenCalled();
  });
});

describe("requests to finish something by hand", () => {
  const ACTION_ID = `user-action-${"e".repeat(32)}`;
  const params = { requestId: ACTION_ID, done: true };
  const handOff = activity("action", "user-action.requested", {
    requestId: ACTION_ID,
    surface: "terminal",
    need: "sign-in",
    message: "Sign in to the registry.",
    target: "term-1",
    expiresAt: EXPIRES,
  });

  it("reports what the reader did", async () => {
    host.sync(waiting(handOff));
    const requests = host.open("requests");
    expect(requests.read().lists.userActions).toMatchObject([
      {
        surface: "terminal",
        message: "Sign in to the registry.",
        show: { label: "Show", terminalId: "term-1" },
        canAnswer: true,
        outcome: null,
      },
    ]);
    host.machine.threads.answerUserActionRequest.mockResolvedValue({ outcome: "done" });
    expect(await host.run("finishUserAction", params)).toEqual({ value: { delivered: true } });
    expect(host.machine.threads.answerUserActionRequest).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: ACTION_ID }),
    );
    await host.settle();
    expect(requests.read().lists.userActions[0]).toMatchObject({
      canAnswer: false,
      outcome: expect.any(String),
    });
  });

  it("opens a handed-over browser tab only where the machine serves it", () => {
    const tab = (fields: object) =>
      activity("action", "user-action.requested", {
        requestId: ACTION_ID,
        surface: "browser",
        need: "sign-in",
        message: "Sign in to the shop.",
        target: "tab-1",
        expiresAt: EXPIRES,
        ...fields,
      });
    host.sync(waiting(tab({ remoteView: true })));
    const requests = host.open("requests");
    expect(requests.read().lists.userActions).toMatchObject([
      { openTab: { tabId: `handoff-${"e".repeat(32)}`, label: "Open tab" } },
    ]);
    host.sync(waiting(tab({})));
    expect(host.open("requests").read().lists.userActions).toMatchObject([{ openTab: null }]);
  });

  it("waits for the connection", async () => {
    host.sync(waiting(handOff));
    host.goOffline();
    expect(host.open("requests").read().lists.userActions).toMatchObject([
      { canAnswer: false, disabledReason: "Reconnect to answer." },
    ]);
    expect((await host.run("finishUserAction", params)).error?.message).toBe(
      "Reconnect to answer.",
    );
  });
});

describe("Agent Control proposals", () => {
  const proposal = (
    planned: AgentControlProposalView["plan"] = {
      kind: "interruptThread",
      threadId: ThreadId.make("thread-2"),
    },
  ): AgentControlProposalView => ({
    proposalId: AgentControlProposalId.make("proposal-1"),
    requestId: AgentControlRequestId.make("request-1"),
    principal: {
      kind: "provider-session",
      threadId: ThreadId.make(THREAD),
      providerInstanceId: ProviderInstanceId.make("codex"),
    },
    planVersion: 1,
    plan: planned,
    planDigest: "a".repeat(64),
    riskTags: [],
    promptSummary: null,
    status: "pending-user-approval",
    createdAt: at(1),
    updatedAt: at(1),
    expiresAt: EXPIRES,
    decidedAt: null,
    result: null,
  });
  const decide = (approve: boolean) =>
    host.run("decideProposal", { proposalId: "proposal-1", approve });

  it("carries the decision to the machine", async () => {
    host.showProposals([proposal()]);
    const requests = host.open("requests");
    expect(requests.read()).toMatchObject({
      state: { attention: "approval" },
      lists: { proposals: [{ id: "proposal-1", canApprove: true, canReject: true }] },
    });
    host.machine.agentControl.acceptProposal.mockRejectedValueOnce(new Error("Plan expired."));
    expect(await decide(true)).toEqual({ value: { delivered: false } });
    await host.settle();
    expect(requests.read().lists.proposals[0]).toMatchObject({
      error: "Plan expired.",
      canApprove: true,
    });
    expect(await decide(false)).toEqual({ value: { delivered: true } });
    expect(host.machine.agentControl.rejectProposal).toHaveBeenCalledWith({
      proposalId: "proposal-1",
    });
  });

  it("cannot approve a plan this build cannot read", async () => {
    host.showProposals([proposal({ kind: "unsupported", originalKind: "somethingNew" })]);
    const [card] = host.open("requests").read().lists.proposals;
    expect(card).toMatchObject({ canApprove: false, canReject: true });
    expect((await decide(true)).error?.code).toBe("not-ready");
    expect(host.machine.agentControl.acceptProposal).not.toHaveBeenCalled();
  });

  const copyPlan = {
    kind: "copyProjectToNode",
    source: {
      kind: "project",
      projectId: ProjectId.make("project-1"),
      title: "ryco",
      expectedUpdatedAt: at(1),
    },
    target: { environmentId: EnvironmentId.make("mini"), label: "Mac mini" },
    destination: { kind: "default" },
    bringCommits: true,
    bringChanges: false,
    copySettings: true,
    setup: null,
    followUpThread: null,
  } satisfies Partial<AgentControlProposalView["plan"]>;

  it("leaves a project copy to an app that reaches the target", async () => {
    host.showProposals([proposal(copyPlan)]);
    const [card] = host.open("requests").read().lists.proposals;
    expect(card).toMatchObject({ canApprove: false, canReject: true, copyPreview: null });
    expect(card?.approveUnavailableLabel).toContain("Mac mini");
    expect((await decide(true)).error?.code).toBe("not-ready");
  });

  it("shows where a project copy goes, and runs it from here once it is approved", async () => {
    const approve = vi.fn(async () => undefined);
    const load = vi.fn();
    let state: AgentControlClientExecutionPreviewState | null = null;
    let changed = () => {};
    vi.spyOn(host.core.copies.executor, "read").mockReturnValue({
      canExecute: ({ environmentId }) => environmentId === "mini",
      approve,
      previews: {
        load,
        read: () => state,
        subscribe: (listener) => {
          changed = listener;
          return () => undefined;
        },
      },
    });
    host.showProposals([proposal(copyPlan)]);
    const requests = host.open("requests");
    expect(requests.read().lists.proposals[0]?.copyPreview?.path).toBeNull();
    expect(load).toHaveBeenCalledOnce();
    state = {
      status: "ready",
      preview: {
        targetLabel: "Mac mini",
        destination: { path: "/srv/ryco", tag: "new folder", note: null },
        followUpModel: null,
        problem: null,
      },
    };
    changed();
    await host.settle();
    expect(requests.read().lists.proposals[0]).toMatchObject({
      canApprove: true,
      copyPreview: { title: "On Mac mini", path: "/srv/ryco", tag: "new folder", problem: null },
    });
    expect(await decide(true)).toEqual({ value: { delivered: true } });
    expect(approve).toHaveBeenCalledOnce();
    expect(host.machine.agentControl.acceptProposal).not.toHaveBeenCalled();
  });

  it("asks where a project copy goes once its target is known", () => {
    const load = vi.fn();
    let known = false;
    vi.spyOn(host.core.copies.executor, "read").mockReturnValue({
      canExecute: () => known,
      approve: vi.fn(async () => undefined),
      previews: { load, read: () => null, subscribe: () => () => undefined },
    });
    const watch = vi.spyOn(host.core.copyNodes.catalog, "subscribe");
    host.showProposals([proposal(copyPlan)]);
    host.open("requests");
    expect(load).not.toHaveBeenCalled();
    known = true;
    for (const [listener] of watch.mock.calls) listener();
    expect(load).toHaveBeenCalled();
  });

  it("shows none while the machine has Agent Control switched off", async () => {
    host.setConfig((config) => ({
      ...config,
      settings: {
        ...config.settings,
        agentControl: { ...config.settings.agentControl, enabled: false },
      },
    }));
    host.showProposals([proposal()]);
    expect(host.open("requests").read().lists.proposals).toEqual([]);
    expect((await decide(true)).error?.code).toBe("not-ready");
  });
});

describe("the header", () => {
  const items = (header: ReturnType<typeof openHeader>) =>
    header.read().state.menu.flatMap(({ items, more }) => [...items, ...more]);
  const openHeader = () => host.open("header");

  it("names the chat, its place and what it does", () => {
    host.sync({ latestTurn: turn("running"), session: session("running") });
    const header = openHeader();
    expect(header.read().state).toMatchObject({
      title: "Fix the build",
      subtitle: "Studio · ryco",
      machineLabel: "Studio",
      projectLabel: "ryco",
      branchLabel: "fix/build",
      statusLabel: "Running",
      statusTone: "working",
      cached: false,
      copyReference: THREAD,
      taskId: THREAD,
    });
    expect(header.read().lists.banners).toEqual([]);
    expect(items(header).find(({ id }) => id === "archive")).toMatchObject({
      enabled: false,
      subtitle: "Stop the current turn first.",
    });
  });

  it("offers the servers and the devices where the machine has them", async () => {
    const header = openHeader();
    const remote = async () => {
      await host.settle();
      return items(header)
        .map(({ id }) => id)
        .filter((id) => ["servers", "device", "devices"].includes(id))
        .toSorted();
    };
    expect(await remote()).toEqual([]);

    host.setConfig((config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, threadLocalServers: true },
      },
    }));
    expect(await remote()).toEqual(["servers"]);

    const devices = useDeviceStateStore.getState();
    onTestFinished(() => useDeviceStateStore.setState({ threadByKey: devices.threadByKey }));
    const attach = (attachedDeviceUdid: DeviceUdid | null, availability: DeviceAvailability) =>
      useDeviceStateStore.setState({
        threadByKey: {
          [`${HERE.environmentId}:${THREAD}`]: {
            threadId: ThreadId.make(THREAD),
            version: 1,
            attachedDeviceUdid,
            devices: [],
            agentActive: false,
            availability,
            lastError: null,
          },
        },
      });
    attach(null, { kind: "available" });
    expect(await remote()).toEqual(["devices", "servers"]);
    attach(DeviceUdid.make("PHONE-1"), { kind: "available" });
    expect(await remote()).toEqual(["device", "devices", "servers"]);
    attach(null, { kind: "unsupported-platform", platform: "linux" });
    expect(await remote()).toEqual(["servers"]);
  });

  it("offers the project's scripts, and its notes where the machine keeps them", async () => {
    const header = openHeader();
    expect(header.read().state).toMatchObject({ scriptsAvailable: true, notesAvailable: false });
    expect(items(header).map(({ id }) => id)).not.toContain("notes");
    host.setConfig((config) => ({
      ...config,
      environment: {
        ...config.environment,
        capabilities: { ...config.environment.capabilities, worktreeNotes: true },
      },
    }));
    await host.settle();
    expect(header.read().state).toMatchObject({ scriptsAvailable: true, notesAvailable: true });
    expect(items(header).map(({ id }) => id)).toEqual(expect.arrayContaining(["scripts", "notes"]));
  });

  it("names the chat's worktree before this phone knows it", () => {
    host.sync({ worktreeId: "not-here" });
    expect(openHeader().read().state.worktreeId).toBe("not-here");
  });

  it("says why a saved copy cannot be changed", async () => {
    host.goOffline();
    const header = openHeader();
    expect(header.read()).toMatchObject({
      state: { cached: true, statusLabel: "Offline", statusTone: "muted" },
      lists: { banners: [{ id: "cached", placement: "top", tone: "info" }] },
    });
    const readable = [
      ...["add-task", "copy-reference", "copy-task-id", "find", "artifacts"],
      ...["scripts", "notes", "copy-project", "side-chat"],
    ];
    expect(items(header).every(({ id, enabled }) => enabled === readable.includes(id))).toBe(true);
    for (const [command, payload] of [
      ["rename", { title: "Other" }],
      ["setArchived", { archived: true }],
      ["deleteChat", {}],
      ["compact", {}],
    ] as const) {
      expect((await host.run(command, payload)).error?.code, command).toBe("not-ready");
    }
    expect(host.commands()).toEqual([]);
  });

  it("shows a new title at once and takes it back when it is refused", async () => {
    const header = openHeader();
    let refuse!: (error: Error) => void;
    host.machine.orchestration.dispatchCommand.mockReturnValueOnce(
      new Promise((_, reject) => {
        refuse = reject;
      }),
    );
    const renaming = host.run("rename", { title: " Faster build " });
    await host.settle();
    expect(header.read().state.title).toBe("Faster build");
    refuse(new Error("Title refused."));
    expect((await renaming).error).toEqual({ code: "failed", message: "Title refused." });
    await host.settle();
    expect(header.read().state.title).toBe("Fix the build");
    expect(await host.run("rename", { title: "  " })).toEqual({ value: {} });
    expect(host.commands()).toHaveLength(1);
  });

  it("settles, archives, stops and deletes what the menu offers", async () => {
    host.sync({ latestTurn: turn("completed"), session: session("ready") });
    const header = openHeader();
    expect(items(header).map(({ id }) => id)).toEqual(
      expect.arrayContaining(["rename", "settle", "archive", "stop-session", "delete"]),
    );
    expect((await host.run("setSettled", { settled: false })).error?.code).toBe("not-ready");
    await host.run("setSettled", { settled: true });
    await host.run("setArchived", { archived: true });
    await host.run("stopSession");
    await host.run("deleteChat");
    expect(host.commands().map(({ type }) => type)).toEqual([
      "thread.settle",
      "thread.archive",
      "thread.session.stop",
      "thread.trash",
    ]);
  });

  it("names no temporary chat around this one while the screen is shared", async () => {
    const temporary = {
      rule: { afterMinutes: 60, onClose: false, onSettle: false },
      since: at(0),
    };
    const from = (parentThreadId: string) => ({
      lineage: { parentThreadId, rootThreadId: "above", relationship: "delegated" },
    });
    host.sync(from("above"), {
      others: [
        { id: "above", title: "Secret plan", lineage: null, temporary },
        { id: "below", title: "Secret step", ...from(THREAD), temporary },
      ],
    });
    const header = openHeader();
    const agents = host.open("agents");
    const shown = () => JSON.stringify([header.read(), agents.read()]);
    expect(shown()).toContain("Secret plan");
    expect(shown()).toContain("Secret step");
    host.core.settings.sharingMode.setCaptured(true);
    await host.settle();
    expect(shown()).not.toContain("Secret");
  });

  it("does not name what a chat was forked from while the screen is shared and that is private", async () => {
    const temporary = {
      rule: { afterMinutes: 60, onClose: false, onSettle: false },
      since: at(0),
    };
    const forked = activity(`${THREAD}:forked`, "thread.forked", {
      schemaVersion: 1,
      sourceThreadId: "source",
      sourceMessageId: "reply",
      sourceTurnId: "turn-0",
      sourceTitle: "Secret plan",
      inheritedMessageCount: 1,
      providerContext: "native",
      checkout: { kind: "current-checkout", worktreePath: null, branch: "main" },
      notices: [],
    });
    const fork = { activities: [forked] };
    host.sync(fork, { others: [{ id: "source", title: "Secret plan", temporary }] });
    const timeline = host.open("timeline");
    const marker = () =>
      timeline.read().lists.rows.find(({ marker }) => marker?.kind === "fork-origin")?.marker;
    expect(JSON.stringify(marker())).toContain("Secret plan");
    expect(marker()?.link).not.toBeNull();
    host.core.settings.sharingMode.setCaptured(true);
    await host.settle();
    expect(JSON.stringify(timeline.read())).not.toContain("Secret");
    expect(marker()?.link).toBeNull();
    // Of a source that is gone, or not known yet, nobody can tell.
    host.sync(fork, { others: [] });
    await host.settle();
    expect(marker()).toBeDefined();
    expect(JSON.stringify(timeline.read())).not.toContain("Secret");
    host.sync(fork, { others: [{ id: "source", title: "Open plan" }] });
    await host.settle();
    expect(JSON.stringify(marker())).toContain("Secret plan");
  });

  describe("of a temporary chat", () => {
    const rule = { afterMinutes: 60, onClose: false, onSettle: false };
    const minutes = (count: number) => vi.setSystemTime(Date.parse(at(9)) + count * 60_000);
    const brief = (fields: object = {}) =>
      host.sync({
        temporary: { rule, since: at(0) },
        latestTurn: turn("completed"),
        session: session("ready"),
        ...fields,
      });
    const bannerOf = (header: ReturnType<typeof openHeader>) =>
      header.read().lists.banners.find(({ id }) => id === "temporary");
    const menuKeep = (header: ReturnType<typeof openHeader>) =>
      items(header).find(({ id }) => id === "keep-temporary");
    const keep = () => host.run("runBannerAction", { banner: "temporary", action: "keep" });

    it("says when it goes, and what holds it", () => {
      brief();
      minutes(48);
      const header = openHeader();
      expect(bannerOf(header)).toMatchObject({
        kind: "temporary",
        placement: "top",
        tone: "info",
        title: "Temporary chat",
        text: "Deleted in 12 minutes",
        hint: null,
        error: null,
        actions: [{ id: "keep", label: "Keep", enabled: true }],
      });
      expect(menuKeep(header)).toMatchObject({ title: "Keep this chat", enabled: true });
      brief({ latestTurn: turn("running"), session: session("running") });
      expect(openHeader().read().lists.banners[0]?.text).toBe("Stays while the agent works");
      brief({ temporary: { rule: { ...rule, afterMinutes: null, onClose: true }, since: at(0) } });
      expect(openHeader().read().lists.banners[0]?.text).toBe("Deleted when closed");
      brief({
        temporary: {
          rule: { afterMinutes: null, onClose: false, onSettle: false },
          since: at(0),
          parentThreadId: "parent",
        },
      });
      expect(openHeader().read().lists.banners[0]?.text).toBe(
        "Deleted together with the chat that started it",
      );
    });

    it("counts down by itself", async () => {
      vi.useFakeTimers({
        toFake: ["Date", "setTimeout", "clearTimeout"],
        now: Date.parse(at(9)) + 48 * 60_000,
      });
      brief();
      const header = openHeader();
      expect(bannerOf(header)?.text).toBe("Deleted in 12 minutes");
      await vi.advanceTimersByTimeAsync(5 * 60_000 + 15_000);
      expect(bannerOf(header)?.text).toBe("Deleted in 7 minutes");
      await vi.advanceTimersByTimeAsync(7 * 60_000 + 1_000);
      expect(bannerOf(header)?.text).toBe("Being deleted…");
    });

    it("promises nothing for a machine that is away", async () => {
      brief();
      minutes(48);
      host.goOffline();
      const header = openHeader();
      expect(bannerOf(header)).toMatchObject({
        text: "Due to go in 12 minutes, by what this iPhone last heard",
        hint: "Its machine is away and decides alone. You can keep the chat once it is back.",
        actions: [{ id: "keep", enabled: false }],
      });
      expect(menuKeep(header)?.enabled).toBe(false);
      expect((await keep()).error?.code).toBe("not-ready");
      expect(host.commands()).toEqual([]);
      minutes(70);
      expect(openHeader().read().lists.banners[0]?.text).toBe(
        "Its time is up, by what this iPhone last heard",
      );
    });

    it("says what was last heard of a chat that was held or goes when it is closed", () => {
      const away = (fields: object = {}) => {
        brief(fields);
        host.goOffline();
        return bannerOf(openHeader())?.text;
      };
      minutes(5);
      expect(away({ latestTurn: turn("running"), session: session("running") })).toBe(
        "Its agent was busy when its machine was last here",
      );
      expect(away({ hasPendingUserInput: true })).toBe(
        "It was waiting for your answer when its machine was last here",
      );
      const closing = { temporary: { rule: { ...rule, onClose: true }, since: at(0) } };
      const goes =
        "Goes ten minutes after this iPhone lost its machine, unless another device shows it";
      expect(away(closing)).toBe(goes);
      expect(away({ ...closing, hasPendingUserInput: true })).toBe(goes);
      minutes(55);
      expect(away({ ...closing, hasPendingUserInput: undefined })).toBe(
        "Due to go in 5 minutes, by what this iPhone last heard",
      );
      minutes(70);
      expect(away(closing)).toBe("Its time is up, by what this iPhone last heard");
    });

    it("can be kept again when no answer ever comes", async () => {
      brief();
      const header = openHeader();
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      host.machine.orchestration.dispatchCommand.mockReturnValueOnce(new Promise(() => undefined));
      const asked = keep();
      await vi.advanceTimersByTimeAsync(20_000);
      expect(await asked).toEqual({ value: { delivered: false } });
      expect(bannerOf(header)?.actions[0]?.enabled).toBe(true);
    });

    it("is an ordinary chat once it is kept, and asks only once", async () => {
      brief();
      const header = openHeader();
      const first = keep();
      expect((await keep()).error?.code).toBe("not-ready");
      expect(await first).toEqual({ value: { delivered: true } });
      expect((await keep()).error?.code).toBe("not-ready");
      expect(host.commands()).toMatchObject([
        { type: "thread.temporary.set", threadId: THREAD, rule: null },
      ]);
      expect(bannerOf(header)?.actions[0]?.enabled).toBe(false);
      host.sync({ temporary: undefined });
      await host.settle();
      expect(bannerOf(header)).toBeUndefined();
      expect(menuKeep(header)).toBeUndefined();
    });

    it("says when it could not be kept, and can be asked again", async () => {
      brief();
      const header = openHeader();
      host.machine.orchestration.dispatchCommand.mockRejectedValueOnce(new Error("No."));
      expect(await keep()).toEqual({ value: { delivered: false } });
      await host.settle();
      expect(bannerOf(header)).toMatchObject({
        error: "The chat could not be kept. Its device did not take it. Try again.",
        actions: [{ enabled: true }],
      });
      expect(await keep()).toEqual({ value: { delivered: true } });
      expect(host.commands()).toHaveLength(2);
    });

    it("leaves the screen saying what became of it", async () => {
      brief();
      const timeline = host.open("timeline");
      expect(timeline.read().state.phase).toBe("ready");
      useStore.setState((state) =>
        applyShellEvent(
          state,
          { kind: "thread-removed", sequence: 2, threadId: ThreadId.make(THREAD) },
          HERE.environmentId,
        ),
      );
      await host.settle();
      expect(timeline.read().state).toMatchObject({
        phase: "missing",
        emptyState: { title: "This temporary chat is gone" },
      });
    });
  });

  it("keeps a failed turn in view until it is continued or dismissed", async () => {
    host.sync({
      latestTurn: turn("error"),
      session: session("error", { lastError: "The model is overloaded." }),
      messages: [message("user-1", "user", "Go")],
    });
    const header = openHeader();
    const failure = () => header.read().lists.banners.find(({ id }) => id === "failed-turn");
    expect(failure()?.actions).toMatchObject([
      { id: "continue", enabled: true },
      { id: "dismiss", enabled: true },
    ]);
    const act = (action: string) => host.run("runBannerAction", { banner: "failed-turn", action });
    expect(await act("continue")).toEqual({ value: { delivered: true } });
    expect(host.commands().at(-1)).toMatchObject({ type: "thread.turn.start", threadId: THREAD });
    // Until the new turn arrives, a second tap sends nothing.
    expect((await act("continue")).error?.code).toBe("not-ready");
    expect(host.commands()).toHaveLength(1);
    // The next start failed as well: the same turn is offered again.
    host.sync({ session: session("error", { lastError: "Still overloaded.", updatedAt: at(12) }) });
    await host.settle();
    expect(failure()?.actions[0]).toMatchObject({ id: "continue", enabled: true });
    expect(await act("dismiss")).toEqual({ value: { delivered: true } });
    await host.settle();
    expect(failure()).toBeUndefined();
    expect((await act("continue")).error?.code).toBe("not-ready");
  });

  it("asks through the composer before it resumes a large Claude chat", async () => {
    host.sync({
      modelSelection: { instanceId: "claudeAgent", model: "sonnet" },
      latestTurn: turn("error"),
      session: session("stopped", {
        providerName: "claudeAgent",
        providerInstanceId: "claudeAgent",
      }),
      messages: [message("user-1", "user", "Go")],
      activities: [
        activity("usage-1", "context-window.updated", {
          claudeCache: {
            source: "assistant-usage",
            observedAt: at(2),
            runtimeSessionId: "runtime-1",
            providerInstanceId: "claudeAgent",
            model: "sonnet",
            messageId: "request-1",
            directInputTokens: 100,
            cacheReadInputTokens: 50_000,
            cacheWriteInputTokens: 2_000,
            observedTtlSeconds: 300,
          },
        }),
      ],
    });
    const header = openHeader();
    const act = () => host.run("runBannerAction", { banner: "failed-turn", action: "continue" });
    expect(await act()).toEqual({ value: { delivered: false } });
    await host.settle();
    expect(header.read().lists.banners[0]?.error).toContain("needs review");
    expect(host.commands()).toEqual([]);

    const review = vi.fn(async () => "continue" as const);
    host.connectComposer({ sendReview: { claudeCacheReview: { review } } });
    expect(await act()).toEqual({ value: { delivered: true } });
    expect(review).toHaveBeenCalledOnce();
    expect(host.commands()).toMatchObject([{ type: "thread.turn.start" }]);
  });

  it("starts no turn while the chat's files are still arriving", async () => {
    host.sync({
      latestTurn: turn("error"),
      session: session("error", { lastError: "The model is overloaded." }),
      messages: [message("user-1", "user", "Go")],
      activities: [activity("a", THREAD_FILES_ARRIVING_ACTIVITY_KIND, { machineLabel: "Laptop" })],
    });
    const answer = await host.run("runBannerAction", { banner: "failed-turn", action: "continue" });
    expect(answer.error?.code).toBe("not-ready");
    expect(host.commands()).toEqual([]);
  });

  it("notices what time alone changes within the minute, once", async () => {
    // A message waits two minutes for its turn before the chat can be settled.
    vi.useFakeTimers({
      toFake: ["Date", "setTimeout", "clearTimeout"],
      now: Date.parse(at(120)),
    });
    host.sync({ messages: [message("user-1", "user", "Go")] });
    const header = openHeader();
    const settle = () =>
      header
        .read()
        .state.menu.flatMap(({ items }) => items)
        .find(({ id }) => id === "settle");
    expect(settle()?.enabled).toBe(false);
    await vi.advanceTimersByTimeAsync(1_010);
    expect(settle()?.enabled).toBe(true);
    // Nothing else to wait for but the auto-settle days: it does not ask again and again.
    await vi.advanceTimersToNextTimerAsync();
    expect(Date.now()).toBeGreaterThan(Date.parse(at(120)) + 86_400_000);
  });

  it("offers what a usage limit leaves to do", async () => {
    host.sync({
      latestTurn: turn("error"),
      session: session("ready"),
      messages: [message("user-1", "user", "Go")],
      usageLimit: {
        limitId: "usage-limit:thread-1:turn-1",
        provider: "codex",
        providerInstanceId: "codex",
        turnId: "turn-1",
        message: "Limit reached",
        limitedAt: at(5),
        resetAt: EXPIRES,
        autoResume: false,
        updatedAt: at(5),
      },
    });
    const header = openHeader();
    const [banner] = header.read().lists.banners;
    expect(banner).toMatchObject({ id: "usage-limit", placement: "composer", error: null });
    expect(banner?.actions.map(({ id }) => id)).toContain("auto-resume");
    const act = (action: string) => host.run("runBannerAction", { banner: "usage-limit", action });
    host.machine.orchestration.dispatchCommand.mockRejectedValueOnce(new Error("Not now."));
    expect(await act("auto-resume")).toEqual({ value: { delivered: false } });
    await host.settle();
    expect(header.read().lists.banners[0]?.error).toBe("Not now.");
    expect(await act("auto-resume")).toEqual({ value: { delivered: true } });
    expect(host.commands().at(-1)).toMatchObject({
      type: "thread.usage-limit.configure",
      autoResume: true,
    });
  });
});
