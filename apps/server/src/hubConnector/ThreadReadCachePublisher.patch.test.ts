import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";

import { MessageId, OrchestrationShellSnapshot, type OrchestrationMessage } from "@ryco/contracts";
import { ThreadReadCacheContent, ThreadReadCacheShell } from "@ryco/contracts/thread-read-cache";
import { ThreadReadCacheSnapshotItem } from "@ryco/contracts/thread-read-cache-upload";
import {
  applyThreadReadCacheShellPatch,
  applyThreadReadCacheThreadPatch,
} from "@ryco/shared/threadReadCachePatch";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  boundThreadReadCacheShell,
  createThreadReadCachePublisher,
  threadReadCacheContent,
  type ThreadReadCacheUpload,
} from "./ThreadReadCachePublisher.ts";

// The publisher against a Hub that stores and applies uploads the way the real
// one does (the shared patch functions, the contract schemas, the digest), so
// every patch is checked to reproduce exactly what a whole upload would store.

const time = (second: number) => new Date(Date.UTC(2026, 10, 10, 9, 0, second)).toISOString();

function threadRow(index: number, updatedAt: string, running = false) {
  return {
    id: `thread-${index}`,
    projectId: "project-1",
    title: `Investigate the relay case ${index % 37} and fix the flaky test`,
    modelSelection: { instanceId: "codex", model: "gpt-5" },
    runtimeMode: "full-access",
    branch: `feature/relay-${index}`,
    worktreePath: null,
    latestTurn: null,
    createdAt: time(0),
    updatedAt,
    session: running
      ? {
          threadId: `thread-${index}`,
          status: "running",
          providerName: "codex",
          runtimeMode: "full-access",
          activeTurnId: `turn-${index}`,
          lastError: null,
          updatedAt,
        }
      : null,
    latestUserMessageAt: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    hasActionableProposedPlan: false,
  };
}

function nodeShell(threads: number, sequence: number, running: ReadonlyArray<number>) {
  return Schema.decodeUnknownSync(OrchestrationShellSnapshot)({
    snapshotSequence: sequence,
    updatedAt: time(sequence % 60),
    projects: [
      {
        id: "project-1",
        title: "Ryco",
        workspaceRoot: "/work/ryco",
        defaultModelSelection: null,
        scripts: [],
        createdAt: time(0),
        updatedAt: time(0),
      },
    ],
    threads: Array.from({ length: threads }, (_, index) =>
      threadRow(
        index,
        running.includes(index) ? time(sequence % 60) : time(0),
        running.includes(index),
      ),
    ),
  });
}

function messages(thread: number, count: number, tail = ""): OrchestrationMessage[] {
  return Array.from({ length: count }, (_, index) => ({
    id: MessageId.make(`message-${thread}-${index}`),
    role: index % 3 === 0 ? "user" : "assistant",
    text:
      `Step ${index}: ran the relay suite for thread ${thread}; ` +
      "everything passed after the retry, see src/ws/index.ts for the change. ".repeat(6) +
      (index === count - 1 ? tail : ""),
    turnId: null,
    streaming: index === count - 1,
    createdAt: time(index % 60),
    updatedAt: time(index % 60),
  }));
}

const digest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

/** A Hub that stores uploads as the real one does, and counts what it receives. */
function fakeHub(features: ReadonlyArray<string>) {
  let shell: { revision: number; value: ThreadReadCacheShell } | null = null;
  const threads = new Map<string, { revision: number; value: ThreadReadCacheContent }>();
  let plainBytes = 0;
  let deflatedBytes = 0;
  /** Thread items that changed what the Hub stores, and those that stored the same body again. */
  let threadWrites = 0;
  let noopWrites = 0;
  /** A new index drops the bodies of the threads it no longer lists. */
  const dropUnlisted = () => {
    const listed = new Set<string>(shell?.value.threads.map((thread) => thread.id));
    for (const id of threads.keys()) if (!listed.has(id)) threads.delete(id);
  };
  const upload = async (generation: number, items: ReadonlyArray<ThreadReadCacheUpload>) => {
    const body = JSON.stringify({ generation, items });
    plainBytes += Buffer.byteLength(body);
    deflatedBytes += deflateSync(body).byteLength;
    const stale: string[] = [];
    for (const raw of items) {
      if (raw.kind === "thread" || raw.kind === "threadPatch") {
        const before = threads.get(raw.threadId)?.value;
        const same =
          before !== undefined &&
          (raw.kind === "thread"
            ? JSON.stringify(before) === JSON.stringify(raw.snapshot)
            : digest(before) === raw.digest);
        if (same) noopWrites += 1;
        else threadWrites += 1;
      }
      const item = Schema.decodeUnknownSync(ThreadReadCacheSnapshotItem)(
        JSON.parse(JSON.stringify(raw)),
      );
      switch (item.kind) {
        case "shell":
          shell = { revision: item.revision, value: item.snapshot };
          dropUnlisted();
          break;
        case "thread":
          threads.set(item.threadId, { revision: item.revision, value: item.snapshot });
          break;
        case "shellPatch": {
          if (shell === null || shell.revision !== item.baseRevision) throw new Error("409");
          const applied = applyThreadReadCacheShellPatch(shell.value, item);
          if (applied.kind !== "ok") throw new Error(applied.reason);
          shell = {
            revision: item.revision,
            value: Schema.decodeUnknownSync(ThreadReadCacheShell)(applied.value),
          };
          dropUnlisted();
          break;
        }
        case "threadPatch": {
          const held = threads.get(item.threadId);
          if (held === undefined || held.revision !== item.baseRevision) {
            stale.push(item.threadId);
            break;
          }
          const applied = applyThreadReadCacheThreadPatch(held.value, item);
          if (applied.kind !== "ok") throw new Error(applied.reason);
          const value = Schema.decodeUnknownSync(ThreadReadCacheContent)(applied.value);
          if (digest(value) !== item.digest) throw new Error("409 digest");
          threads.set(item.threadId, { revision: item.revision, value });
          break;
        }
        case "deleted":
          threads.delete(item.threadId);
      }
    }
    return stale;
  };
  return {
    upload,
    begin: async () => ({ generation: 1, features }),
    shell: () => shell,
    thread: (id: string) => threads.get(id),
    evict: (id: string) => threads.delete(id),
    bytes: () => ({ plain: plainBytes, deflated: deflatedBytes }),
    writes: () => ({ real: threadWrites, noop: noopWrites }),
  };
}

function node(features: ReadonlyArray<string>, threads = 1_500, running = [0, 1, 2]) {
  const hub = fakeHub(features);
  let sequence = 1;
  let tail = "";
  let length = 150;
  let snapshot = nodeShell(threads, sequence, running);
  const publisher = createThreadReadCachePublisher({
    nodeId: () => "node-1",
    now: Date.now,
    readSequence: async () => sequence,
    readShell: async () => snapshot,
    readThread: async (threadId) => {
      const index = Number(threadId.slice("thread-".length));
      return {
        revision: sequence,
        messages: running.includes(index) ? messages(index, length, tail) : messages(index, 4),
      };
    },
    begin: hub.begin,
    upload: hub.upload,
  });
  /** The running threads stream: their last message grows, their rows change. */
  const stream = (step: number) => {
    sequence += 1;
    tail += ` streamed text ${step}`.repeat(4);
    snapshot = nodeShell(threads, sequence, running);
  };
  /** A new message in every running thread (the oldest of 150 drops out). */
  const addMessage = () => {
    sequence += 1;
    length += 1;
    snapshot = nodeShell(threads, sequence, running);
  };
  /** Everything a whole upload would store now. */
  const expected = (index: number) =>
    Schema.decodeUnknownSync(ThreadReadCacheContent)(
      threadReadCacheContent(
        running.includes(index) ? messages(index, length, tail) : messages(index, 4),
      ),
    );
  const expectedShell = () =>
    Schema.decodeUnknownSync(ThreadReadCacheShell)(boundThreadReadCacheShell(snapshot).snapshot);
  /** Synchronize until nothing is left to upload. */
  const settle = async () => {
    for (let round = 0; round < 200; round += 1) {
      const before = hub.bytes().plain;
      await publisher.synchronize();
      if (hub.bytes().plain === before) return;
    }
  };
  return { hub, publisher, stream, addMessage, expected, expectedShell, settle };
}

describe("cloud thread history patches (patch-v1)", () => {
  it("stores exactly what whole uploads store, through streaming, new messages and eviction", async () => {
    const n = node(["patch-v1", "deflate"], 40);
    await n.settle();
    for (let step = 0; step < 5; step += 1) {
      n.stream(step);
      await n.publisher.synchronize();
    }
    n.addMessage();
    await n.publisher.synchronize();
    // The Hub evicted a body under its byte cap: that thread goes whole again.
    n.hub.evict("thread-1");
    n.stream(9);
    await n.settle();
    expect(n.hub.shell()?.value).toEqual(n.expectedShell());
    for (const index of [0, 1, 2, 3, 39]) {
      expect(n.hub.thread(`thread-${index}`)?.value).toEqual(n.expected(index));
    }
  });

  it("uploads whole items to a Hub that announced no patches", async () => {
    const n = node([], 20);
    await n.settle();
    n.stream(0);
    const before = n.hub.bytes().plain;
    await n.publisher.synchronize();
    expect(n.hub.bytes().plain).toBeGreaterThan(before);
    expect(n.hub.thread("thread-0")?.value).toEqual(n.expected(0));
  });

  it("measures a streaming minute: whole uploads every second vs patches every 5 s (H4)", async () => {
    // Before: 60 uploads (one per second), each the whole list and every running thread's last
    // 150 messages, plain JSON. After: 12 uploads (every 5 s), each the changed rows and messages,
    // deflated. 1,500 threads, three of them streaming.
    const before = node([], 1_500);
    const after = node(["patch-v1", "deflate"], 1_500);
    await before.settle();
    await after.settle();
    const baseBefore = before.hub.bytes();
    const baseAfter = after.hub.bytes();
    for (let second = 1; second <= 60; second += 1) {
      before.stream(second);
      await before.publisher.synchronize();
      after.stream(second);
      if (second % 5 === 0) await after.publisher.synchronize();
    }
    const sent = (now: { plain: number; deflated: number }, base: typeof now) => ({
      plain: now.plain - base.plain,
      deflated: now.deflated - base.deflated,
    });
    const old = sent(before.hub.bytes(), baseBefore);
    const fresh = sent(after.hub.bytes(), baseAfter);
    console.info(
      `H4 streaming minute: ${old.plain} B plain before -> ${fresh.deflated} B deflated after ` +
        `(${fresh.plain} B before compression); backfill ${baseBefore.plain} -> ${baseAfter.deflated} B`,
    );
    expect(fresh.deflated).toBeLessThan(old.plain / 50);
    expect(after.hub.shell()?.value).toEqual(after.expectedShell());
    expect(after.hub.thread("thread-0")?.value).toEqual(after.expected(0));
  });
});

// Issue #1368: 50 running threads whose rows keep moving, while only the oldest, lowest-ranked
// thread's body changes. Every row's version follows the global sequence while it runs, so each
// tick used to read and re-upload the newest rows (empty patches) and never reach the oldest.
const ACTIVE = 50;
const OLDEST = ACTIVE - 1;
const base = Date.UTC(2026, 10, 10, 9, 0, 0);

interface TickStats {
  readonly tick: number;
  readonly reads: number;
  readonly realWrites: number;
  readonly noopWrites: number;
  readonly bytes: number;
  /** Ticks since the oldest body change the Hub does not hold yet was made (0: none waiting). */
  readonly oldestDirtyAge: number;
}

function activeNode(features: ReadonlyArray<string>, count = ACTIVE) {
  const oldest = count - 1;
  const hub = fakeHub(features);
  let sequence = 1;
  let tick = 0;
  let reads = 0;
  let failNext = false;
  const running = new Set(Array.from({ length: count }, (_, index) => index));
  const deleted = new Set<number>();
  /** Rows whose shell timestamp is pinned (the oldest, lower-ranked one). */
  const updatedAtOf = new Map<number, string>([[oldest, new Date(base - 3_600_000).toISOString()]]);
  const bodies = new Map<number, OrchestrationMessage[]>(
    Array.from({ length: count }, (_, index) => [index, messages(index, 6)]),
  );
  /** When each body change the Hub does not hold yet was first made. */
  const changedAt = new Map<number, number>();

  const buildShell = () =>
    Schema.decodeUnknownSync(OrchestrationShellSnapshot)({
      snapshotSequence: sequence,
      updatedAt: new Date(base + sequence * 1_000).toISOString(),
      projects: nodeShell(0, sequence, []).projects,
      threads: Array.from({ length: count }, (_, index) => index)
        .filter((index) => !deleted.has(index))
        .map((index) =>
          threadRow(
            index,
            updatedAtOf.get(index) ??
              // The other rows move every tick, and their order rotates.
              new Date(base + sequence * 1_000 + ((index + sequence) % oldest)).toISOString(),
            running.has(index),
          ),
        ),
    });
  let snapshot = buildShell();
  const publisher = createThreadReadCachePublisher({
    nodeId: () => "node-1",
    now: () => base,
    readSequence: async () => sequence,
    readShell: async () => snapshot,
    readThread: async (threadId) => {
      reads += 1;
      const index = Number(threadId.slice("thread-".length));
      const body = bodies.get(index);
      return deleted.has(index) || body === undefined
        ? null
        : { revision: sequence, messages: body };
    },
    begin: hub.begin,
    upload: async (generation, items) => {
      if (failNext) {
        failNext = false;
        throw new Error("upload failed");
      }
      return hub.upload(generation, items);
    },
  });
  const expected = (index: number) =>
    Schema.decodeUnknownSync(ThreadReadCacheContent)(threadReadCacheContent(bodies.get(index)!));
  const setBody = (index: number, body: OrchestrationMessage[]) => {
    bodies.set(index, body);
    if (!changedAt.has(index)) changedAt.set(index, tick + 1);
  };
  /** The last message of a thread grows; its row keeps its timestamp. */
  const stream = (index: number) => {
    const body = bodies.get(index)!;
    const last = body.at(-1)!;
    setBody(index, [...body.slice(0, -1), { ...last, text: `${last.text} more ${tick}` }]);
  };
  /** One publisher tick after the global sequence advanced; failures count as a tick too. */
  const advance = async (): Promise<TickStats> => {
    tick += 1;
    sequence += 1;
    snapshot = buildShell();
    const readsBefore = reads;
    const writesBefore = hub.writes();
    const bytesBefore = hub.bytes().plain;
    await publisher.synchronize().catch(() => undefined);
    for (const [index] of changedAt) {
      if (
        deleted.has(index) ||
        JSON.stringify(hub.thread(`thread-${index}`)?.value) === JSON.stringify(expected(index))
      ) {
        changedAt.delete(index);
      }
    }
    const writes = hub.writes();
    return {
      tick,
      reads: reads - readsBefore,
      realWrites: writes.real - writesBefore.real,
      noopWrites: writes.noop - writesBefore.noop,
      bytes: hub.bytes().plain - bytesBefore,
      oldestDirtyAge: Math.max(0, ...[...changedAt.values()].map((at) => tick - at + 1)),
    };
  };
  /** Synchronize at a stable sequence until the publisher reports nothing waiting. */
  const settle = async () => {
    for (let round = 0; round < 50; round += 1) {
      if (!(await publisher.synchronize().catch(() => true))) return round;
    }
    throw new Error("the publisher never settled");
  };
  return {
    hub,
    publisher,
    advance,
    settle,
    stream,
    setBody,
    failNextUpload: () => {
      failNext = true;
    },
    expected,
    bodies,
    running,
    deleted,
    updatedAtOf,
    reads: () => reads,
    expectedShell: () =>
      Schema.decodeUnknownSync(ThreadReadCacheShell)(boundThreadReadCacheShell(snapshot).snapshot),
  };
}

const summarize = (label: string, ticks: ReadonlyArray<TickStats>) => {
  const total = (key: "reads" | "realWrites" | "noopWrites" | "bytes") =>
    ticks.reduce((sum, entry) => sum + entry[key], 0);
  const perTick = ticks
    .map(
      (entry) =>
        `${entry.tick}:r${entry.reads}/w${entry.realWrites}/n${entry.noopWrites}/` +
        `${entry.bytes}B/age${entry.oldestDirtyAge}`,
    )
    .join(" ");
  console.info(
    `#1368 ${label}: reads ${total("reads")}, real writes ${total("realWrites")}, ` +
      `no-op writes ${total("noopWrites")}, bytes ${total("bytes")}, ` +
      `max oldest dirty age ${Math.max(...ticks.map((entry) => entry.oldestDirtyAge))} ticks\n  ${perTick}`,
  );
};

describe.each([
  ["patch-v1", ["patch-v1", "deflate"]],
  ["whole uploads", []],
] as const)("cloud thread history dirtiness (#1368, %s)", (label, features) => {
  it("reaches an older changing thread while 50 running rows move, with no no-op writes", async () => {
    const n = activeNode(features);
    await n.settle();
    const ticks: TickStats[] = [];
    for (let step = 0; step < 20; step += 1) {
      n.stream(OLDEST);
      ticks.push(await n.advance());
    }
    summarize(`${label}, 50 running rows x 20 sequence advances`, ticks);
    // An unchanged body never takes a remote write.
    expect(ticks.every((entry) => entry.noopWrites === 0)).toBe(true);
    // The changing thread is never more than a tick behind, so every change arrives.
    expect(Math.max(...ticks.map((entry) => entry.oldestDirtyAge))).toBeLessThanOrEqual(1);
    expect(ticks.filter((entry) => entry.realWrites > 0).length).toBeGreaterThanOrEqual(10);
    // Reads stay bounded per tick.
    expect(Math.max(...ticks.map((entry) => entry.reads))).toBeLessThanOrEqual(32);
    expect(n.hub.thread(`thread-${OLDEST}`)?.value).toEqual(n.expected(OLDEST));
  });

  it("converges through terminal turns, revert, delete, a lost upload and a stale revision", async () => {
    const n = activeNode(features);
    await n.settle();
    const ticks: TickStats[] = [];
    // Ten turns end: the row stops running and its last message is final.
    for (let index = 0; index < 10; index += 1) {
      n.running.delete(index);
      n.updatedAtOf.set(index, new Date(base + 500_000 + index).toISOString());
      n.stream(index);
    }
    // A revert rewrites history; a deleted thread leaves the index.
    n.setBody(20, [...messages(20, 3), ...messages(120, 2)]);
    n.deleted.add(30);
    // The upload fails: the batch is retried as it was.
    n.failNextUpload();
    ticks.push(await n.advance());
    // The Hub dropped a body under its byte cap; that thread's next patch finds no base.
    n.hub.evict(`thread-${OLDEST}`);
    for (let step = 0; step < 6; step += 1) {
      n.stream(OLDEST);
      n.stream(45);
      ticks.push(await n.advance());
    }
    summarize(`${label}, terminal/revert/delete/failure/stale`, ticks);
    expect(ticks.every((entry) => entry.noopWrites === 0)).toBe(true);
    expect(Math.max(...ticks.map((entry) => entry.oldestDirtyAge))).toBeLessThanOrEqual(3);
    await n.settle();
    for (let index = 0; index < ACTIVE; index += 1) {
      if (n.deleted.has(index)) continue;
      expect(n.hub.thread(`thread-${index}`)?.value).toEqual(n.expected(index));
    }
    expect(n.hub.shell()?.value).toEqual(n.expectedShell());
    expect(n.hub.shell()?.value.threads.some((thread) => thread.id === "thread-30")).toBe(false);
    expect(n.hub.thread("thread-30")).toBeUndefined();
    // Nothing changed since: no reads and no writes.
    const reads = n.reads();
    const bytes = n.hub.bytes().plain;
    await n.publisher.synchronize();
    expect(n.reads()).toBe(reads);
    expect(n.hub.bytes().plain).toBe(bytes);
  });

  it("keeps going while candidates its read budget did not reach are waiting", async () => {
    // 80 running rows: more candidates than two batches read, and only the last one changed.
    const n = activeNode(features, 80);
    await n.settle();
    n.stream(79);
    await n.advance();
    const results: boolean[] = [];
    while (JSON.stringify(n.hub.thread("thread-79")?.value) !== JSON.stringify(n.expected(79))) {
      if (results.length >= 3) break;
      results.push(await n.publisher.synchronize());
    }
    // A batch of no-op reads still reports more waiting, so the caller does not idle.
    expect(results).toEqual([true, true]);
    expect(n.hub.thread("thread-79")?.value).toEqual(n.expected(79));
    expect(n.hub.writes().noop).toBe(0);
  });

  it("uploads an idle thread whole again when it re-enters the index", async () => {
    const n = activeNode(features);
    n.running.delete(5);
    n.updatedAtOf.set(5, new Date(base + 100_000).toISOString());
    await n.advance();
    await n.settle();
    n.deleted.add(5);
    await n.advance();
    await n.settle();
    // The Hub dropped the body with the index row.
    expect(n.hub.thread("thread-5")).toBeUndefined();
    n.deleted.delete(5);
    await n.advance();
    await n.settle();
    expect(n.hub.thread("thread-5")?.value).toEqual(n.expected(5));
  });
});
