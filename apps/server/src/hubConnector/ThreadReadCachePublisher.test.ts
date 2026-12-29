import * as crypto from "node:crypto";

import { MessageId, OrchestrationShellSnapshot, type OrchestrationMessage } from "@ryco/contracts";
import { Schema } from "effect";
import { ThreadReadCacheShell } from "@ryco/contracts/thread-read-cache";
import { describe, expect, it, vi } from "vite-plus/test";
import {
  boundThreadReadCacheShell,
  checkThreadReadCacheShellLimits,
  createThreadReadCachePublisher,
  threadReadCacheContent,
  type ThreadReadCacheUpload,
} from "./ThreadReadCachePublisher.ts";

vi.mock("node:crypto", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:crypto")>();
  return { ...actual, createHash: vi.fn(actual.createHash) };
});

const time = "2026-10-04T00:00:00.000Z";
function shell(count = 1, sequence = 1, updatedAt: (index: number) => string = () => time) {
  return Schema.decodeUnknownSync(OrchestrationShellSnapshot)({
    snapshotSequence: sequence,
    updatedAt: time,
    projects: [],
    threads: Array.from({ length: count }, (_, index) => ({
      id: `thread-${index}`,
      projectId: "project-1",
      title: "Thread",
      modelSelection: { instanceId: "codex", model: "gpt-5" },
      runtimeMode: "full-access",
      branch: null,
      worktreePath: null,
      latestTurn: null,
      createdAt: time,
      updatedAt: updatedAt(index),
      session: null,
      latestUserMessageAt: null,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      hasActionableProposedPlan: false,
    })),
  });
}
function message(id: number, text = `Message ${id}`): OrchestrationMessage {
  return {
    id: MessageId.make(`message-${id}`),
    role: "assistant",
    text,
    turnId: null,
    streaming: true,
    createdAt: time,
    updatedAt: time,
  };
}
function harness(count = 1, features?: ReadonlyArray<string>, now = Date.now) {
  let snapshot = shell(count);
  let node: string | null = "node-1";
  const upload = vi.fn(
    async (_generation: number, _items: ReadonlyArray<ThreadReadCacheUpload>) => undefined,
  );
  const begin = vi.fn(async () => (features === undefined ? 1 : { generation: 1, features }));
  const readThread = vi.fn(async () => ({
    revision: snapshot.snapshotSequence,
    messages: [message(1)],
  }));
  const readShell = vi.fn(async () => snapshot);
  const publisher = createThreadReadCachePublisher({
    nodeId: () => node,
    now,
    readSequence: async () => snapshot.snapshotSequence,
    readShell,
    readThread,
    begin,
    upload,
  });
  return {
    publisher,
    upload,
    begin,
    readThread,
    readShell,
    setShell: (next: typeof snapshot) => {
      snapshot = next;
    },
    setNode: (next: string | null) => {
      node = next;
    },
  };
}

describe("cloud thread history publisher", () => {
  it("backfills in bounded batches and makes no network writes for unchanged nodes", async () => {
    const h = harness(20);
    await h.publisher.synchronize();
    expect(h.upload.mock.calls[0]?.[1]).toHaveLength(16);
    await h.publisher.synchronize();
    expect(h.upload.mock.calls[1]?.[1]).toHaveLength(5);
    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(2);
    expect(h.begin).toHaveBeenCalledTimes(1);
    expect(h.readThread).toHaveBeenCalledTimes(20);
  });

  it.each([
    { features: ["patch-v1"], hashes: 151 },
    { features: [], hashes: 1 },
  ])("hashes only the needed content for Hub features $features", async ({ features, hashes }) => {
    const h = harness(1, features);
    const messages = Array.from({ length: 150 }, (_, index) => message(index, "🙂".repeat(100)));
    h.readThread.mockResolvedValueOnce({ revision: 1, messages });
    vi.mocked(crypto.createHash).mockClear();
    await h.publisher.synchronize();
    expect(crypto.createHash).toHaveBeenCalledTimes(hashes);

    // Every message is returned as a fresh object, but only the tail has grown.
    const changed = structuredClone(messages);
    const tail = changed[149]!;
    changed[149] = { ...tail, text: tail.text + "!" };
    const changedShell = shell(1, 2, () => "2026-10-04T00:00:01.000Z");
    h.setShell(changedShell);
    h.readThread.mockResolvedValueOnce({ revision: 2, messages: changed });
    vi.mocked(crypto.createHash).mockClear();
    await h.publisher.synchronize();
    expect(crypto.createHash).toHaveBeenCalledTimes(hashes);
    const content = threadReadCacheContent(changed);
    const digest = crypto.createHash("sha256").update(JSON.stringify(content)).digest("base64url");
    const upload = h.upload.mock.calls[1]![1].filter(
      (item) => item.kind === "thread" || item.kind === "threadPatch",
    );
    expect(upload).toEqual(
      features.length > 0
        ? [
            {
              kind: "threadPatch",
              threadId: "thread-0",
              baseRevision: 1,
              revision: 2,
              firstMessageId: "message-0",
              messages: [content.messages[149]],
              digest,
            },
          ]
        : [{ kind: "thread", threadId: "thread-0", revision: 2, snapshot: content }],
    );

    // A changed row whose body is unchanged needs one whole-body digest, not a patch base.
    h.setShell(shell(1, 3, () => "2026-10-04T00:00:02.000Z"));
    h.readThread.mockResolvedValueOnce({ revision: 3, messages: changed });
    vi.mocked(crypto.createHash).mockClear();
    await h.publisher.synchronize();
    expect(crypto.createHash).toHaveBeenCalledTimes(1);
    expect(
      h.upload.mock.calls[2]![1].every(
        (item) => item.kind !== "thread" && item.kind !== "threadPatch",
      ),
    ).toBe(true);
  });

  it("does not compute unused message digests when the batch has no room", async () => {
    const h = harness(3, ["patch-v1"]);
    h.readThread.mockResolvedValue({ revision: 1, messages: [message(1, "x".repeat(750_000))] });

    vi.mocked(crypto.createHash).mockClear();
    await h.publisher.synchronize();
    // Two accepted whole bodies need body + message digests. The third, deferred
    // body only needs its body digest; no receipt has been created for it.
    expect(crypto.createHash).toHaveBeenCalledTimes(5);
    expect(h.upload.mock.calls[0]![1].filter((item) => item.kind === "thread")).toHaveLength(2);

    vi.mocked(crypto.createHash).mockClear();
    await h.publisher.synchronize();
    expect(crypto.createHash).toHaveBeenCalledTimes(2);
    expect(h.upload.mock.calls[1]![1]).toHaveLength(1);
    expect(h.upload.mock.calls[1]![1][0]).toMatchObject({ kind: "thread" });
  });

  it("refreshes with whole content at the daily rollover even when unchanged", async () => {
    let now = Date.parse(time);
    const h = harness(1, ["patch-v1"], () => now);
    await h.publisher.synchronize();
    now += 24 * 60 * 60 * 1_000;
    await h.publisher.synchronize();
    expect(h.upload.mock.calls[1]![1]).toEqual(h.upload.mock.calls[0]![1]);
  });

  it("retries ambiguous delivery byte-for-byte before publishing newer revisions", async () => {
    const h = harness();
    h.upload.mockRejectedValueOnce(new Error("response lost"));
    await expect(h.publisher.synchronize()).rejects.toThrow("response lost");
    h.setShell(shell(0, 2));
    await h.publisher.synchronize();
    expect(h.upload.mock.calls[1]).toEqual(h.upload.mock.calls[0]);
    await h.publisher.synchronize();
    expect(h.upload.mock.calls[2]?.[1]).toEqual([
      { kind: "shell", revision: 2, snapshot: shell(0, 2) },
    ]);
  });

  it("uploads the shell again when its settlement rule changes at the same sequence", async () => {
    const h = harness(0);
    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(1);
    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(1);

    const withRule = { ...shell(0), settlementPolicy: { autoSettleAfterDays: 30 as const } };
    h.setShell(withRule);
    // Without an invalidation the unchanged sequence keeps the old index.
    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(1);

    h.publisher.invalidateShell();
    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(2);
    expect(h.upload.mock.calls[1]?.[1]).toEqual([
      { kind: "shell", revision: 1, snapshot: withRule },
    ]);
    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(2);
  });

  it("keeps a settlement rule change that lands while the shell is being read", async () => {
    const h = harness(0);
    await h.publisher.synchronize();
    const thirtyDays = { ...shell(0), settlementPolicy: { autoSettleAfterDays: 30 as const } };
    const off = { ...shell(0), settlementPolicy: { autoSettleAfterDays: null } };
    h.setShell(thirtyDays);
    h.publisher.invalidateShell();
    h.readShell.mockImplementationOnce(async () => {
      // The rule changes again after this read already has the earlier one.
      h.setShell(off);
      h.publisher.invalidateShell();
      return thirtyDays;
    });
    await h.publisher.synchronize();
    expect(h.upload.mock.calls[1]?.[1]).toEqual([
      { kind: "shell", revision: 1, snapshot: thirtyDays },
    ]);

    await h.publisher.synchronize();
    expect(h.upload).toHaveBeenCalledTimes(3);
    expect(h.upload.mock.calls[2]?.[1]).toEqual([{ kind: "shell", revision: 1, snapshot: off }]);
  });

  it("serializes concurrent synchronization and never uploads a read completed after stop", async () => {
    const h = harness();
    let release!: (value: { revision: number; messages: OrchestrationMessage[] }) => void;
    h.readThread.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    const first = h.publisher.synchronize();
    const second = h.publisher.synchronize();
    expect(first).toBe(second);
    await vi.waitFor(() => expect(h.readThread).toHaveBeenCalledTimes(1));
    h.publisher.stop();
    release({ revision: 1, messages: [message(1)] });
    await first;
    expect(h.upload).not.toHaveBeenCalled();
  });

  it("starts a new generation when enrollment changes and does nothing offline", async () => {
    const h = harness();
    h.setNode(null);
    await h.publisher.synchronize();
    expect(h.begin).not.toHaveBeenCalled();
    h.setNode("node-1");
    await h.publisher.synchronize();
    h.setNode("node-2");
    await h.publisher.synchronize();
    expect(h.begin).toHaveBeenCalledTimes(2);
    expect(h.upload).toHaveBeenCalledTimes(2);
  });

  it("bounds an oversized shell to its most recently updated threads instead of failing", () => {
    const recentFirst = (index: number) =>
      new Date(Date.parse(time) - index * 60_000).toISOString();
    const full = shell(40, 7, recentFirst);
    const whole = boundThreadReadCacheShell(full);
    expect(whole.snapshot).toBe(full);
    expect(whole.batchBytes).toBe(
      Buffer.byteLength(JSON.stringify([{ kind: "shell", revision: 7, snapshot: full }]), "utf8"),
    );

    const limit = Math.floor(whole.batchBytes / 2);
    const bounded = boundThreadReadCacheShell(full, limit);
    expect(bounded.batchBytes).toBeLessThanOrEqual(limit);
    expect(
      Buffer.byteLength(
        JSON.stringify([{ kind: "shell", revision: 7, snapshot: bounded.snapshot }]),
        "utf8",
      ),
    ).toBeLessThanOrEqual(limit);
    const kept = bounded.snapshot.threads.map((thread) => thread.id);
    expect(kept.length).toBeGreaterThan(10);
    expect(kept.length).toBeLessThan(40);
    // The newest threads, in their original order.
    expect(kept).toEqual(full.threads.slice(0, kept.length).map((thread) => thread.id));
    // Still a valid read-cache shell.
    expect(() =>
      Schema.decodeUnknownSync(OrchestrationShellSnapshot)(bounded.snapshot),
    ).not.toThrow();
  });

  it("publishes a node whose shell exceeds one batch", async () => {
    const test = harness(1);
    test.setShell(shell(6_000, 2));
    await test.publisher.synchronize();
    const items = test.upload.mock.calls[0]![1];
    const uploaded = items.find((item) => item.kind === "shell");
    expect(uploaded?.kind === "shell" && uploaded.snapshot.threads.length).toBeGreaterThan(0);
    expect(uploaded?.kind === "shell" && uploaded.snapshot.threads.length).toBeLessThan(6_000);
    expect(Buffer.byteLength(JSON.stringify(items), "utf8")).toBeLessThanOrEqual(
      2 * 1024 * 1024 - 4096,
    );
  });

  it("lets thread content through while a shell larger than one batch keeps changing", async () => {
    const test = harness(1);
    test.readThread.mockImplementation(async () => ({
      revision: 1,
      messages: [message(1, "x".repeat(20_000))],
    }));
    const kinds = (call: number) => test.upload.mock.calls[call]![1].map((item) => item.kind);
    const threadIds = (call: number) =>
      test.upload.mock.calls[call]![1].flatMap((item) =>
        item.kind === "thread" ? [item.threadId] : [],
      );
    // Equal timestamps keep creation order, so the bounded index holds the
    // first threads and the newest-first content order starts with them too.
    const newest = (index: number) => (index === 6_000 ? "2026-10-05T00:00:00.000Z" : time);

    test.setShell(shell(6_000, 2));
    await test.publisher.synchronize();
    // The first index never waits; it fills the batch.
    expect(kinds(0)).toEqual(["shell"]);

    // Activity changes the shell before every tick. The re-upload waits one
    // batch for the content it crowded out, and that batch carries only
    // threads the published index already names (not the new thread-6000).
    test.setShell(shell(6_001, 3, newest));
    await test.publisher.synchronize();
    expect(kinds(1)).not.toContain("shell");
    expect(threadIds(1).length).toBeGreaterThan(0);
    expect(threadIds(1)).not.toContain("thread-6000");

    test.setShell(shell(6_001, 4, newest));
    await test.publisher.synchronize();
    expect(kinds(2)[0]).toBe("shell");
    const indexed = test.upload.mock.calls[2]![1][0];
    expect(
      indexed?.kind === "shell" && indexed.snapshot.threads.some((t) => t.id === "thread-6000"),
    ).toBe(true);
  });

  it("never uploads a thread body the bounded index does not list", async () => {
    const test = harness(1);
    // Like the Hub: a thread body must be listed by the shell in its batch, or else by the
    // last uploaded shell (node_conflict otherwise, which resets the whole cloud cache).
    let indexed = new Set<string>();
    test.upload.mockImplementation(async (_generation, items) => {
      const shellItem = items.find((item) => item.kind === "shell");
      const listed =
        shellItem?.kind === "shell"
          ? new Set<string>(shellItem.snapshot.threads.map((thread) => thread.id))
          : indexed;
      for (const item of items) {
        if (item.kind === "thread" && !listed.has(item.threadId)) {
          throw new Error(`node_conflict: ${item.threadId} is not indexed`);
        }
      }
      indexed = listed;
    });
    // Wide shell rows: the bounded index keeps fewer threads than the 512-thread content window.
    const wide = shell(600, 2);
    test.setShell({
      ...wide,
      threads: wide.threads.map((thread) =>
        Object.assign({}, thread, { title: "T".repeat(6_000) }),
      ),
    });
    for (let tick = 0; tick < 60; tick += 1) await test.publisher.synchronize();

    expect(indexed.size).toBeGreaterThan(16);
    expect(indexed.size).toBeLessThan(512);
    const uploadedThreads = new Set(
      test.upload.mock.calls.flatMap(([, items]) =>
        items.flatMap((item) => (item.kind === "thread" ? [item.threadId] : [])),
      ),
    );
    // Every indexed thread's content was published, and nothing else.
    expect(uploadedThreads).toEqual(indexed);
  });

  it("uploads a thread again when it returns to the bounded index with an unchanged row", async () => {
    const test = harness(1);
    const wide = (count: number, sequence: number) => {
      const next = shell(count, sequence, (index) =>
        index >= 600 ? "2026-10-05T00:00:00.000Z" : time,
      );
      return {
        ...next,
        threads: next.threads.map((thread) =>
          Object.assign({}, thread, { title: "T".repeat(6_000) }),
        ),
      };
    };
    /** The index the last shell upload listed. */
    const lastIndex = () => {
      const item = test.upload.mock.calls
        .flatMap(([, items]) => items)
        .findLast((entry) => entry.kind === "shell");
      return new Set(item?.kind === "shell" ? item.snapshot.threads.map((t) => t.id) : []);
    };
    const settle = async () => {
      for (let tick = 0; tick < 60; tick += 1) await test.publisher.synchronize();
    };
    test.setShell(wide(600, 2));
    await settle();
    const before = lastIndex();
    // Forty newer threads push the lowest-ranked rows out of the bounded index (the Hub drops
    // their bodies), though they stay within the 512 most recent threads.
    test.setShell(wide(640, 3));
    await settle();
    const after = lastIndex();
    const pushedOut = [...before].filter((id) => !after.has(id));
    expect(pushedOut.length).toBeGreaterThan(0);
    test.setShell(wide(600, 4));
    const from = test.upload.mock.calls.length;
    await settle();
    const uploadedAgain = new Set(
      test.upload.mock.calls
        .slice(from)
        .flatMap(([, items]) =>
          items.flatMap((item) => (item.kind === "thread" ? [item.threadId] : [])),
        ),
    );
    for (const id of pushedOut) expect(uploadedAgain.has(id)).toBe(true);
  });

  it("does not hold the index back when no crowded-out content is left to send", async () => {
    const test = harness(1);
    test.readThread.mockImplementation(async () => ({
      revision: 1,
      messages: [message(1, "x".repeat(20_000))],
    }));
    test.setShell(shell(6_000, 2));
    await test.publisher.synchronize();
    // Every crowded-out thread is gone from the next index: nothing to send
    // but the index itself.
    test.setShell(shell(0, 3));
    await test.publisher.synchronize();
    expect(test.upload.mock.calls[1]![1]).toEqual([
      { kind: "shell", revision: 3, snapshot: shell(0, 3) },
    ]);
  });

  it("keeps readable history when the newest message exceeds the projection limit", () => {
    const content = threadReadCacheContent([
      message(1, "Readable previous message"),
      message(2, "a".repeat(1_100_000)),
    ]);
    expect(content.messages.map((entry) => entry.id)).toEqual(["message-1"]);
  });

  it("bounds history and UTF-8 bytes and strips live/attachment fields", () => {
    const content = threadReadCacheContent(Array.from({ length: 160 }, (_, i) => message(i)));
    expect(content.messages).toHaveLength(150);
    expect(content.messages[0]?.id).toBe("message-10");
    expect(content.messages[0]).not.toHaveProperty("streaming");
    expect(content.messages[0]).not.toHaveProperty("updatedAt");
    const large = threadReadCacheContent([
      message(1, "a".repeat(900_000)),
      message(2, "😀".repeat(200_000)),
    ]);
    expect(large.messages.map((entry) => entry.id)).toEqual(["message-2"]);
    expect(Buffer.byteLength(JSON.stringify(large))).toBeLessThan(1024 * 1024);
  });

  it("publishes a shell the Hub decodes to the same value, without re-decoding it", async () => {
    const { upload, publisher } = harness(3);
    await publisher.synchronize();
    const shellItem = upload.mock.calls[0]![1].find((item) => item.kind === "shell")!;
    // The wire item keeps its shape: kind, revision and the shell snapshot.
    expect(Object.keys(shellItem).toSorted()).toEqual(["kind", "revision", "snapshot"]);
    const wire = JSON.parse(JSON.stringify(shellItem.snapshot)) as unknown;
    const decoded = Schema.decodeUnknownSync(ThreadReadCacheShell)(wire);
    expect(JSON.parse(JSON.stringify(decoded))).toEqual(wire);
  });

  it("refuses a shell over the cache's row limits like the schema did", () => {
    const tooMany = {
      ...shell(1),
      threads: Array.from({ length: 10_001 }, () => shell(1).threads[0]!),
    };
    expect(() => checkThreadReadCacheShellLimits(tooMany)).toThrow(/row limits/);
    expect(() => Schema.decodeUnknownSync(ThreadReadCacheShell)(tooMany)).toThrow();
    expect(checkThreadReadCacheShellLimits(shell(2))).toEqual(shell(2));
  });
});
