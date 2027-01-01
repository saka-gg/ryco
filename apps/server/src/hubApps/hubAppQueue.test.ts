import { AGENT_CONTROL_CAPABILITIES, CommandId, MessageId, type ThreadId } from "@ryco/contracts";
import type {
  HubAppRequest,
  HubAppThreadsListResult,
  HubAppThreadsReadResult,
} from "@ryco/contracts/hub-app-calls";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

import { connectedAppCapabilities } from "./admitConnectedApp.ts";
import {
  CODEX,
  createHubAppsHarness,
  FULL_ACCESS,
  type HubAppsHarness,
} from "./hubApps.fixtures.ts";

let node: HubAppsHarness;
beforeAll(async () => {
  node = await createHubAppsHarness();
  await node.addProject("ryco", "Ryco");
});
afterAll(() => node.dispose());

let count = 0;
const next = (what: string) => `${what}-${(count += 1)}`;

const EVERYONE = { access: { morePermissions: ["queue:write"] } };
const CURSOR = { connectionId: `hac_${"c".repeat(22)}`, name: "Cursor" };

/** A thread whose turn runs, so what is sent to it waits. */
const busyThread = async () => {
  const thread = await node.addThread(next("thread"), "ryco", { title: "Busy" });
  await node.setSession(thread, "running", "turn-1");
  return thread;
};
/** A message the person queues in Ryco. */
const queueAsPerson = (threadId: ThreadId, text: string) => {
  const messageId = MessageId.make(next("person"));
  return node
    .run(
      node.engine.dispatch({
        type: "thread.queue.add",
        commandId: CommandId.make(next("queue")),
        threadId,
        entry: {
          messageId,
          text,
          attachments: [],
          modelSelection: { instanceId: CODEX.instanceId, model: "gpt-5.6" },
          runtimeMode: "full-access",
          interactionMode: "default",
        },
        createdAt: new Date().toISOString(),
      }),
    )
    .then(() => messageId);
};
const send = (threadId: ThreadId, message: string, from: object = {}) =>
  node.ok<HubAppRequest>("threads.send", { requestId: next("send"), threadId, message }, from);
const read = (threadId: ThreadId) => node.ok<HubAppThreadsReadResult>("threads.read", { threadId });
const clear = (threadId: ThreadId, input: object = {}, from: object = {}) =>
  node.ok<HubAppRequest>(
    "threads.queue.clear",
    { requestId: next("clear"), threadId, ...input },
    from,
  );
const waitingTexts = async (threadId: ThreadId) =>
  (await read(threadId)).queue!.messages.map(({ text }) => text);

describe("a thread's queue", () => {
  it("is part of a thread, in order, with who queued each message", async () => {
    const thread = await busyThread();
    expect((await read(thread)).queue).toEqual({ heldFor: null, messages: [] });
    await queueAsPerson(thread, "Mine");
    const first = await send(thread, "From ChatGPT");
    expect(first).toMatchObject({ ahead: 1, message: expect.stringContaining("after 1 other.") });
    await send(thread, "From Cursor", CURSOR);

    const { queue, thread: view } = await read(thread);
    expect(queue!.messages.map(({ text, queuedBy, state }) => [text, queuedBy, state])).toEqual([
      ["Mine", "person", "queued"],
      ["From ChatGPT", "this-app", "queued"],
      ["From Cursor", "app", "queued"],
    ]);
    expect(view.queued).toBe(3);
    const { threads } = await node.ok<HubAppThreadsListResult>("threads.list", {});
    expect(threads.find(({ threadId }) => threadId === thread)?.queued).toBe(3);
  });

  it("says what a stopped thread's queue waits for, and hides secrets in it", async () => {
    const thread = await busyThread();
    const token = `ghp_${"a1B2".repeat(9)}`;
    await queueAsPerson(thread, `Use ${token}`);
    await node.run(
      node.engine.dispatch({
        type: "thread.queue.hold",
        commandId: CommandId.make(next("hold")),
        threadId: thread,
        createdAt: new Date().toISOString(),
      }),
    );
    const { queue } = await read(thread);
    expect(queue!.heldFor).toBe("its person to end a pause");
    expect(JSON.stringify(queue)).not.toContain(token);
  });

  it("is left out of a page of older messages", async () => {
    const thread = await busyThread();
    await node.say(thread, next("reply"), "Done", "turn-1");
    const first = await node.ok<HubAppThreadsReadResult>("threads.read", {
      threadId: thread,
      messageLimit: 1,
    });
    expect(first.nextCursor).not.toBeNull();
    const older = await node.ok<HubAppThreadsReadResult>("threads.read", {
      threadId: thread,
      cursor: first.nextCursor,
    });
    expect(older).not.toHaveProperty("queue");
  });
});

describe("clearing a queue", () => {
  it("takes out only what this app queued", async () => {
    const thread = await busyThread();
    await queueAsPerson(thread, "Mine");
    await send(thread, "One");
    await send(thread, "Two");
    await send(thread, "Theirs", CURSOR);
    const input = { requestId: next("clear"), threadId: thread };
    const cleared = await node.ok<HubAppRequest>("threads.queue.clear", input, {
      // It gives an agent nothing to do: the thread's own mode does not matter.
      access: { maxRuntimeMode: "approval-required" },
    });
    expect(cleared).toMatchObject({
      state: "done",
      message: 'Removed 2 queued messages from "Busy".',
      removedMessageIds: [expect.any(String), expect.any(String)],
      thread: { queued: 2 },
    });
    expect(await waitingTexts(thread)).toEqual(["Mine", "Theirs"]);

    // A retry after a lost answer tells the same, and touches nothing queued since.
    await send(thread, "Three");
    expect((await node.ok<HubAppRequest>("threads.queue.clear", input)).removedMessageIds).toEqual(
      cleared.removedMessageIds,
    );
    expect(await waitingTexts(thread)).toEqual(["Mine", "Theirs", "Three"]);
  });

  it("takes out the ones named, and says so when one went meanwhile", async () => {
    const thread = await busyThread();
    await send(thread, "One");
    await send(thread, "Two");
    const [one] = (await read(thread)).queue!.messages;
    expect(await clear(thread, { messageIds: [one!.messageId, "gone"] })).toMatchObject({
      removedMessageIds: [one!.messageId],
    });
    expect(await waitingTexts(thread)).toEqual(["Two"]);
    expect(await clear(thread, { messageIds: [one!.messageId] })).toMatchObject({
      state: "done",
      message: expect.stringContaining("Nothing this app queued"),
      removedMessageIds: [],
    });
  });

  it("stays done when a retry finds messages queued after it had nothing to remove", async () => {
    for (const access of [{}, { approvals: "device" as const }]) {
      const thread = await busyThread();
      const input = { requestId: next("clear"), threadId: thread };
      const empty = await node.ok<HubAppRequest>("threads.queue.clear", input, { access });
      expect(empty).toMatchObject({
        // Nobody is asked to approve removing nothing.
        state: "done",
        message: expect.stringContaining("Nothing this app queued"),
        removedMessageIds: [],
      });
      await send(thread, "Later");
      expect(await node.ok("threads.queue.clear", input, { access })).toMatchObject({
        state: "done",
        removedMessageIds: [],
      });
      expect(await waitingTexts(thread)).toEqual(["Later"]);
    }
  });

  it("reaches the person's messages only with the permission for it", async () => {
    const thread = await busyThread();
    const mine = await queueAsPerson(thread, "Mine");
    await send(thread, "Theirs", CURSOR);
    const everyone = { requestId: next("clear"), threadId: thread, scope: "everyone" };
    for (const from of [
      {},
      { access: { morePermissions: ["something:else"] } },
      // A viewer's app changes nothing, whatever it was given.
      { access: { role: "viewer" as const, morePermissions: ["queue:write"] } },
    ]) {
      expect((await node.refused("threads.queue.clear", everyone, from))[0]).toBe("refused");
    }
    expect(
      await node.refused("threads.queue.clear", {
        requestId: next("clear"),
        threadId: thread,
        messageIds: [mine],
      }),
    ).toEqual(["refused", expect.stringContaining("nothing was removed")]);
    expect(await clear(thread)).toMatchObject({
      removedMessageIds: [],
      message: expect.stringContaining("Nothing this app queued"),
    });
    expect(await waitingTexts(thread)).toEqual(["Mine", "Theirs"]);

    expect(await clear(thread, { scope: "everyone" }, EVERYONE)).toMatchObject({
      message: 'Removed 2 queued messages from "Busy".',
    });
    expect(await waitingTexts(thread)).toEqual([]);
  });

  it("waits for the person when this app's changes do, for exactly the messages it named", async () => {
    const thread = await busyThread();
    await queueAsPerson(thread, "Now");
    const input = { requestId: next("clear"), threadId: thread, scope: "everyone" };
    const access = { approvals: "device" as const, morePermissions: ["queue:write"] };
    expect(await node.ok<HubAppRequest>("threads.queue.clear", input, { access })).toMatchObject({
      state: "waiting",
    });
    await queueAsPerson(thread, "Later");
    const [asked] = (await node.run(node.proposals.getQueue({}))).active;
    expect(asked).toMatchObject({
      promptSummary: "ChatGPT asks to remove 1 queued message from a thread",
      plan: { kind: "removeQueuedMessages", messages: [{ preview: "Now" }] },
    });
    await node.run(
      node.proposals.accept({
        proposalId: asked!.proposalId,
        decidedAt: new Date().toISOString(),
      }),
    );
    expect(
      await node.ok<HubAppRequest>(
        "requests.read",
        { requestId: input.requestId, timeoutSeconds: 10 },
        { access },
      ),
    ).toMatchObject({ state: "done", removedMessageIds: [expect.any(String)] });
    expect(await waitingTexts(thread)).toEqual(["Later"]);
  });

  it("removes nothing once the permission is gone, although a person approved it", async () => {
    const thread = await busyThread();
    await queueAsPerson(thread, "Stays");
    const input = { requestId: next("clear"), threadId: thread, scope: "everyone" };
    await node.ok("threads.queue.clear", input, {
      access: { approvals: "device", morePermissions: ["queue:write"] },
    });
    const asked = (await node.run(node.proposals.getQueue({}))).active.find(
      ({ requestId }) => requestId === input.requestId,
    )!;
    // The app's next request carries its access as the Hub has it now.
    await node.ok("projects.list", {}, { access: { approvals: "device" } });
    await node.run(
      node.proposals.accept({ proposalId: asked.proposalId, decidedAt: new Date().toISOString() }),
    );
    expect(
      await node.ok<HubAppRequest>(
        "requests.read",
        { requestId: input.requestId, timeoutSeconds: 10 },
        { access: { approvals: "device" } },
      ),
    ).toMatchObject({ state: "failed" });
    expect(await waitingTexts(thread)).toEqual(["Stays"]);
  });
});

describe("the permission for it", () => {
  const { projectIds: _, ...access } = FULL_ACCESS;
  const queue = AGENT_CONTROL_CAPABILITIES.externalManageQueue;

  it("is nothing without the one to run threads", () => {
    const more = { morePermissions: ["queue:write"] };
    expect(connectedAppCapabilities(access)).not.toContain(queue);
    expect(connectedAppCapabilities({ ...access, ...more })).toContain(queue);
    expect(
      connectedAppCapabilities({ ...access, ...more, permissions: ["threads:read"] }),
    ).not.toContain(queue);
  });
});
