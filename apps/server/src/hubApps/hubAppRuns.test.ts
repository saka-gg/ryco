import { randomUUID } from "node:crypto";

import {
  CheckpointRef,
  RuntimeSessionId,
  CommandId,
  EventId,
  type ThreadId,
  TurnId,
} from "@ryco/contracts";
import type { HubAppRequest, HubAppThreadsReadResult } from "@ryco/contracts/hub-app-calls";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { CODEX, createHubAppsHarness, type HubAppsHarness } from "./hubApps.fixtures.ts";

let node: HubAppsHarness;
beforeAll(async () => {
  node = await createHubAppsHarness();
  await node.addProject("runs", "Runs", { repository: false });
});
afterAll(() => node.dispose());

const read = (threadId: ThreadId, turnId: string, includeReply = false) =>
  node.ok<HubAppThreadsReadResult>("threads.read", { threadId, turnId, includeReply });

const release = (
  threadId: ThreadId,
  turnId: string,
  state: "completed" | "interrupted" | "error",
) => {
  const at = new Date().toISOString();
  return node.run(
    node.engine.dispatch({
      type: "thread.session.set",
      commandId: CommandId.make(randomUUID()),
      threadId,
      session: {
        threadId,
        status: "ready",
        providerName: "codex",
        providerInstanceId: CODEX.instanceId,
        runtimeMode: "full-access",
        activeTurnId: null,
        lastError: null,
        updatedAt: at,
      },
      turnOutcome: {
        turnId: TurnId.make(turnId),
        state,
        completedAt: at,
        reason: "provider-turn-completed",
      },
      createdAt: at,
    }),
  );
};

describe("connected app run receipts", () => {
  it("binds a queued request to its one turn, past progress, replay and a newer turn", async () => {
    const input = { requestId: "new-run", project: "runs", prompt: "Synthetic task" };
    const start = () =>
      node.ok<HubAppRequest>("threads.start", input, { name: "Personal assistant" });
    const { thread } = await start();
    const id = thread!.latestTurnId!;
    const threadId = thread!.threadId;
    expect(id).not.toContain(input.requestId);
    expect(id).toMatch(/^message:[\da-f-]+$/u);
    expect((await read(threadId, id)).run).toEqual({ turnId: id, status: "queued", reply: null });
    expect(
      await node.ok(
        "threads.read",
        { threadId, turnId: id },
        { connectionId: `hac_${"z".repeat(22)}` },
      ),
    ).toMatchObject({ run: { status: "unknown" } });
    expect((await read(threadId, id + "x")).run?.status).toBe("unknown");
    await node.setSession(threadId, "running", "target");
    const secret = `sk-ant-api03-${"A1b2C3d4".repeat(8)}`;
    await node.say(threadId, "partial", "Still working", "target");
    expect(await read(threadId, id, true)).toMatchObject({
      thread: { latestTurnId: "target" },
      messages: [],
      nextCursor: null,
      run: { turnId: id, status: "running", reply: null },
    });
    await node.say(threadId, "final", `Result ${secret} ${"x".repeat(9_000)}`, "target");
    await release(threadId, "target", "completed");
    await node.setSession(threadId, "running", "another");
    await node.say(threadId, "other-reply", "This belongs to another turn", "another");
    expect((await start()).thread?.latestTurnId).toBe(id);
    expect((await read(threadId, id)).run).toMatchObject({ status: "completed", reply: null });
    const result = await read(threadId, id, true);
    expect(result.run).toMatchObject({
      status: "completed",
      timestamp: expect.any(String),
      reply: { messageId: "final", truncated: true },
    });
    expect(result.run?.reply?.text).toHaveLength(8000);
    expect(JSON.stringify(result)).not.toContain(secret);
    expect((await read(threadId, "target", true)).run?.reply).toEqual(result.run?.reply);
    expect((await read(threadId, "another")).run?.status).toBe("running");
    expect(await node.events(threadId, "thread.turn-start-requested")).toHaveLength(1);
    expect(
      (
        await node.refused("threads.read", { threadId, turnId: id }, { access: { projectIds: [] } })
      )[0],
    ).toBe("not-found");
    expect(
      (
        await node.refused(
          "threads.read",
          { threadId, turnId: id },
          { access: { permissions: [] } },
        )
      )[0],
    ).toBe("refused");
  });

  it.each(["approval.requested", "user-input.requested"] as const)(
    "attributes %s to the waiting turn only",
    async (kind) => {
      const threadId = await node.addThread(kind, "runs");
      const at = new Date().toISOString();
      const runtimeSessionId = RuntimeSessionId.make(randomUUID());
      await node.run(
        node.engine.dispatch({
          type: "thread.session.set",
          commandId: CommandId.make(randomUUID()),
          threadId,
          session: {
            threadId,
            status: "running",
            providerName: "codex",
            providerInstanceId: CODEX.instanceId,
            runtimeMode: "full-access",
            activeTurnId: TurnId.make("waiting"),
            runtimeSessionId,
            lastError: null,
            updatedAt: at,
          },
          createdAt: at,
        }),
      );
      await node.run(
        node.engine.dispatch({
          type: "thread.activity.append",
          commandId: CommandId.make(randomUUID()),
          threadId,
          createdAt: at,
          activity: {
            id: EventId.make(randomUUID()),
            tone: "approval",
            kind,
            summary: "Action needed",
            payload: { runtimeSessionId, requestId: randomUUID(), requestKind: "command" },
            turnId: TurnId.make("waiting"),
            createdAt: at,
          },
        }),
      );
      expect((await read(threadId, "waiting")).run).toMatchObject({
        status: "awaiting_input",
        timestamp: at,
      });
      await release(threadId, "waiting", "interrupted");
      await node.setSession(threadId, "running", "next");
      expect((await read(threadId, "waiting")).run?.status).toBe("cancelled");
      expect((await read(threadId, "next")).run?.status).toBe("running");
    },
  );

  it("does not mistake idle or a finished assistant message for a successful release", async () => {
    const threadId = await node.addThread("progress", "runs");
    await node.say(threadId, "stray", "Not a terminal signal", "stray-turn");
    expect((await read(threadId, "stray-turn")).run?.status).toBe("unknown");
    await node.setSession(threadId, "running", "message:escaped");
    await node.say(threadId, "progress-message", "Still working", "message:escaped");
    const snapshot = await node.ok<HubAppThreadsReadResult>("threads.read", { threadId });
    expect(snapshot.thread.latestTurnId).toBe("turn:message:escaped");
    expect(snapshot.run).toBeUndefined();
    await release(threadId, "message:escaped", "error");
    expect((await read(threadId, "turn:message:escaped", true)).run).toMatchObject({
      status: "failed",
      reply: null,
    });
    expect((await read(threadId, "no-such-turn")).run?.status).toBe("unknown");
  });

  it.each(["failed", "cancelled"] as const)(
    "recognizes a %s start even with a retained pending row",
    async (status) => {
      const { thread } = await node.ok<HubAppRequest>("threads.start", {
        requestId: `start-${status}`,
        project: "runs",
        prompt: "Start only",
      });
      const id = thread!.threadId;
      await node.run(node.sql`INSERT INTO projection_thread_activities
      (activity_id,thread_id,turn_id,tone,kind,summary,payload_json,created_at)
      SELECT ${randomUUID()}, thread_id, NULL, 'info', ${`provider.turn.start.${status}`},
        'Ended', json_object('messageId', pending_message_id), requested_at
      FROM projection_turns WHERE thread_id = ${id} AND turn_id IS NULL`);
      expect((await read(id, thread!.latestTurnId!)).run?.status).toBe(status);
    },
  );

  it("retains release evidence only for turns that survive a revert", async () => {
    const threadId = await node.addThread("revert", "runs");
    const at = new Date().toISOString();
    await node.setSession(threadId, "running", "retained");
    await release(threadId, "retained", "completed");
    await node.run(
      node.engine.dispatch({
        type: "thread.turn.diff.complete",
        commandId: CommandId.make(randomUUID()),
        threadId,
        turnId: TurnId.make("retained"),
        completedAt: at,
        checkpointRef: CheckpointRef.make("refs/ryco/checkpoints/retained/1"),
        status: "ready",
        files: [],
        checkpointTurnCount: 1,
        createdAt: at,
      }),
    );
    await node.setSession(threadId, "running", "removed");
    await release(threadId, "removed", "error");
    await node.run(
      node.engine.dispatch({
        type: "thread.revert.complete",
        commandId: CommandId.make(randomUUID()),
        threadId,
        turnCount: 1,
        createdAt: at,
      }),
    );
    expect((await read(threadId, "retained")).run?.status).toBe("completed");
    expect((await read(threadId, "removed")).run?.status).toBe("unknown");
  });

  it("keeps a queued send distinct from a busy thread's active turn", async () => {
    const threadId = await node.addThread("queue", "runs");
    await node.setSession(threadId, "running", "busy");
    const sent = await node.ok<HubAppRequest>("threads.send", {
      requestId: "queue-message",
      threadId,
      message: "Follow up",
    });
    expect((await read(threadId, sent.thread!.latestTurnId!)).run?.status).toBe("queued");
    expect((await read(threadId, "busy")).run?.status).toBe("running");
    // Model the projection after the person steers the queued entry into this turn.
    await node.run(node.sql`INSERT INTO projection_thread_messages
      (message_id, thread_id, turn_id, role, text, is_streaming, created_at, updated_at, dispatch_mode)
      SELECT message_id, thread_id, 'busy', 'user', 'Follow up', 0, created_at, updated_at, 'steer'
      FROM projection_thread_queue_entries WHERE thread_id = ${threadId}`);
    await node.run(
      node.sql`DELETE FROM projection_thread_queue_entries WHERE thread_id = ${threadId}`,
    );
    await release(threadId, "busy", "completed");
    await node.setSession(threadId, "running", "later");
    expect((await read(threadId, sent.thread!.latestTurnId!)).run?.status).toBe("completed");
  });
});
