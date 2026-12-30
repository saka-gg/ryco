import { createMessageQueueStore } from "@ryco/client-runtime/state/message-queue";
import { ProviderInstanceId } from "@ryco/contracts";
import { CommandId, EnvironmentId, MessageId, ThreadId } from "@ryco/contracts/base-schemas";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import type { QueuedThreadMessage } from "../model/threadOutboxModel.ts";
import { createThreadOutbox } from "./threadOutbox.ts";

// The queue's own rules are tested with the Expo app's (`apps/mobile/src/state/threadOutbox.test.ts`).

const QUEUE = "ryco.threadOutbox.v1";
const HOLDS = "ryco.threadOutboxHolds.v1";
const STUDIO = EnvironmentId.make("studio");
const LAPTOP = EnvironmentId.make("laptop");

const message = (id: string, environmentId = STUDIO): QueuedThreadMessage => ({
  environmentId,
  threadId: ThreadId.make("t1"),
  messageId: MessageId.make(id),
  commandId: CommandId.make(`c-${id}`),
  text: `text of ${id}`,
  attachments: [],
  modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt" },
  runtimeMode: "full-access",
  interactionMode: "default",
  createdAt: "2026-07-24T10:00:00.000Z",
});

function setup(
  stored: Record<string, unknown> = {},
  isTemporary?: (threadKey: string) => boolean | null,
) {
  const storage = new Map(
    Object.entries(stored).map(([key, value]) => [
      key,
      typeof value === "string" ? value : JSON.stringify(value),
    ]),
  );
  const unreadable = new Set<string>();
  const outbox = createThreadOutbox({
    kv: {
      getItem: async (key) => {
        if (unreadable.has(key)) throw new Error("It could not be read.");
        return storage.get(key) ?? null;
      },
      setItem: async (key, value) => void storage.set(key, value),
      removeItem: async (key) => void storage.delete(key),
    },
    queueStore: createMessageQueueStore(),
    ...(isTemporary ? { isTemporary } : {}),
  });
  return {
    outbox,
    storage,
    unreadable,
    ids: () => outbox.listThreadOutboxMessages().map(({ messageId }) => messageId as string),
    storedIds: () =>
      (JSON.parse(storage.get(QUEUE) ?? "[]") as QueuedThreadMessage[]).map(
        ({ messageId }) => messageId as string,
      ),
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a stored queue that cannot be read", () => {
  // Without its holds, the queue would send what the person stopped.
  it.each([QUEUE, HOLDS])("is not written over while %s does not answer", async (key) => {
    const hold = { reason: "interrupted", causeKeys: ["x"], detail: null, createdAt: "2026" };
    const holds = { holds: { "studio:t1": hold }, acknowledged: {}, seenLive: {} };
    const { outbox, storage, unreadable, ids } = setup({
      [QUEUE]: [message("old")],
      [HOLDS]: holds,
    });
    const before = new Map(storage);
    unreadable.add(key);
    expect(await outbox.hydrateThreadOutbox()).toBe(false);
    outbox.enqueueThreadOutboxMessage(message("new"));
    await vi.advanceTimersByTimeAsync(60_000);
    expect(storage).toEqual(before);
    expect(ids()).toEqual(["new"]);
    expect(outbox.isStoredQueueUnreadable()).toBe(true);
  });

  it("is not read again on a timer once the outbox stopped", async () => {
    const { outbox, unreadable, ids } = setup({ [QUEUE]: [message("old")] });
    unreadable.add(QUEUE);
    await outbox.hydrateThreadOutbox();
    outbox.stopStoredQueueRead();
    unreadable.clear();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(ids()).toEqual([]);
  });

  it("joins the messages queued meanwhile once it can be read", async () => {
    const { outbox, unreadable, ids, storedIds } = setup({ [QUEUE]: [message("old")] });
    unreadable.add(QUEUE);
    await outbox.hydrateThreadOutbox();
    const read = vi.fn();
    void outbox.whenStoredQueueRead().then(read);
    outbox.enqueueThreadOutboxMessage(message("new"));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).not.toHaveBeenCalled();

    unreadable.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read).toHaveBeenCalledOnce();
    expect(ids()).toEqual(["old", "new"]);
    expect(storedIds()).toEqual(["old", "new"]);
    expect(await outbox.hydrateThreadOutbox()).toBe(true);
  });

  it("is read again before the next message is stored, however long it failed", async () => {
    const { outbox, unreadable, storedIds } = setup({ [QUEUE]: [message("old")] });
    unreadable.add(QUEUE);
    await outbox.hydrateThreadOutbox();
    await vi.advanceTimersByTimeAsync(60_000);
    unreadable.clear();
    outbox.enqueueThreadOutboxMessage(message("new"));
    await vi.advanceTimersByTimeAsync(0);
    expect(storedIds()).toEqual(["old", "new"]);
    expect(outbox.isStoredQueueUnreadable()).toBe(false);
  });

  it("drops the messages of a machine that was forgotten meanwhile", async () => {
    const { outbox, unreadable, ids, storedIds } = setup({
      [QUEUE]: [message("theirs"), message("kept", LAPTOP)],
    });
    unreadable.add(QUEUE);
    await outbox.hydrateThreadOutbox();
    outbox.forgetEnvironment(STUDIO);
    unreadable.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(ids()).toEqual(["kept"]);
    expect(storedIds()).toEqual(["kept"]);
  });
});

it("stores nothing of a temporary chat's waiting messages, until it is kept", async () => {
  let temporary: boolean | null = true;
  const { outbox, storage, ids, storedIds } = setup({}, (key) =>
    key === "studio:t1" ? temporary : false,
  );
  await outbox.hydrateThreadOutbox();
  outbox.enqueueThreadOutboxMessage(message("brief"));
  outbox.enqueueThreadOutboxMessage(message("other", LAPTOP));
  outbox.holdThreadOutboxForInterrupt("studio:t1", "turn-1");
  await vi.advanceTimersByTimeAsync(0);
  expect(ids()).toEqual(["brief", "other"]);
  expect(storedIds()).toEqual(["other"]);
  expect(JSON.stringify([...storage])).not.toContain("studio:t1");
  // Deleted by its machine.
  temporary = null;
  outbox.recheckThreadOutboxStorage();
  await vi.advanceTimersByTimeAsync(0);
  expect(storedIds()).toEqual(["other"]);
  temporary = false;
  outbox.recheckThreadOutboxStorage();
  await vi.advanceTimersByTimeAsync(0);
  expect(storedIds()).toEqual(["brief", "other"]);
  expect(storage.get(HOLDS)).toContain("studio:t1");
});

it("replaces a stored queue that makes no sense, and does not quote it in the log", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
  const { outbox, storedIds } = setup({ [QUEUE]: '[{"text":"my secret' });
  expect(await outbox.hydrateThreadOutbox()).toBe(true);
  outbox.enqueueThreadOutboxMessage(message("new"));
  await vi.advanceTimersByTimeAsync(0);
  expect(storedIds()).toEqual(["new"]);
  expect(warn).toHaveBeenCalledOnce();
  expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
  warn.mockRestore();
});
