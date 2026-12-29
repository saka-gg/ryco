import { createHash } from "node:crypto";

import { Schema } from "effect";
import type {
  OrchestrationShellSnapshot,
  OrchestrationMessage,
  OrchestrationThreadShell,
  ThreadId,
} from "@ryco/contracts";
import { ThreadReadCacheContent } from "@ryco/contracts/thread-read-cache";
import type {
  ThreadReadCacheShellPatch,
  ThreadReadCacheThreadPatch,
} from "@ryco/contracts/thread-read-cache-upload";

const MAX_BATCH_BYTES = 2 * 1024 * 1024 - 4096;
const MAX_THREAD_BYTES = 1024 * 1024;
const MAX_THREADS = 512;
/** Thread items per batch, the shell included. */
const MAX_BATCH_ITEMS = 16;
/**
 * Thread reads per batch. A running thread is a candidate after every sequence change, whether or
 * not its own body moved, and most reads then find the body the Hub already holds; those take no
 * item slot, so reads need their own bound.
 */
const MAX_THREAD_READS = 32;
/** Mirrors the filter of `ThreadReadCacheShell` (packages/contracts thread-read-cache). */
const THREAD_READ_CACHE_SHELL_LIMITS = { projects: 2_000, worktrees: 10_000, threads: 10_000 };
const REFRESH_MS = 24 * 60 * 60 * 1000;
export const THREAD_READ_CACHE_PUBLISH_INTERVAL_MS = 5_000;

export type ThreadReadCacheUpload =
  | {
      readonly kind: "shell";
      readonly revision: number;
      readonly snapshot: OrchestrationShellSnapshot;
    }
  | {
      readonly kind: "thread";
      readonly threadId: string;
      readonly revision: number;
      readonly snapshot: ThreadReadCacheContent;
    }
  | ThreadReadCacheShellPatch
  | ThreadReadCacheThreadPatch;

/** What `begin` answered: the generation, and the upload forms the Hub announced. */
export interface ThreadReadCacheBegun {
  readonly generation: number;
  readonly features: ReadonlyArray<string>;
}

export interface ThreadReadCachePublisherDeps {
  /** Null while offline or when this process does not own the enrolled identity. */
  readonly nodeId: () => string | null;
  readonly now: () => number;
  readonly readSequence: () => Promise<number>;
  readonly readShell: () => Promise<OrchestrationShellSnapshot>;
  readonly readThread: (threadId: ThreadId) => Promise<{
    readonly revision: number;
    readonly messages: ReadonlyArray<OrchestrationMessage>;
  } | null>;
  readonly begin: () => Promise<number | ThreadReadCacheBegun>;
  /** Resolves with the threads whose patch the Hub could not apply (`stalePatches`), if any. */
  readonly upload: (
    generation: number,
    items: ReadonlyArray<ThreadReadCacheUpload>,
  ) => Promise<ReadonlyArray<string> | void>;
}

/**
 * The shell upload for one batch: the whole shell when it fits the batch
 * limit, otherwise the most recently updated threads that do, with every
 * project and worktree. A node with more threads than one batch holds (about
 * 1.6k) used to fail every upload — so its cloud history never published at
 * all — rather than show its most recent work. Returns the encoded size of the
 * one-item batch so it is not serialized a second time to be measured.
 */
export function boundThreadReadCacheShell(
  shell: OrchestrationShellSnapshot,
  maxBatchBytes: number = MAX_BATCH_BYTES,
): { readonly snapshot: OrchestrationShellSnapshot; readonly batchBytes: number } {
  const batchBytes = (snapshot: OrchestrationShellSnapshot) =>
    Buffer.byteLength(
      JSON.stringify([{ kind: "shell", revision: shell.snapshotSequence, snapshot }]),
      "utf8",
    );
  const whole = batchBytes(shell);
  if (whole <= maxBatchBytes) return { snapshot: shell, batchBytes: whole };
  let bytes = batchBytes({ ...shell, threads: [] });
  const kept = new Set<OrchestrationShellSnapshot["threads"][number]>();
  for (const thread of shell.threads.toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))) {
    // One separating comma per thread over-counts the first by a byte, which
    // keeps the estimate on the safe side of the limit.
    const threadBytes = Buffer.byteLength(JSON.stringify(thread), "utf8") + 1;
    if (bytes + threadBytes > maxBatchBytes) break;
    bytes += threadBytes;
    kept.add(thread);
  }
  return {
    snapshot: { ...shell, threads: shell.threads.filter((thread) => kept.has(thread)) },
    batchBytes: bytes,
  };
}

/** The shell item for an empty batch, and that one-item batch's encoded size. */
function shellUpload(shell: OrchestrationShellSnapshot): {
  readonly item: ThreadReadCacheUpload;
  readonly batchBytes: number;
  readonly threadIds: ReadonlySet<string>;
} {
  const bounded = boundThreadReadCacheShell(shell);
  if (bounded.batchBytes > MAX_BATCH_BYTES) {
    throw new Error("Cloud thread index exceeds the upload limit.");
  }
  return {
    item: { kind: "shell", revision: shell.snapshotSequence, snapshot: bounded.snapshot },
    batchBytes: bounded.batchBytes,
    threadIds: new Set(bounded.snapshot.threads.map((thread) => thread.id)),
  };
}

/**
 * The row limits of `ThreadReadCacheShell`, without re-decoding the whole shell. The shell comes
 * from the projection query, whose rows are already decoded field by field, so re-validating it
 * cost a full schema walk (16 ms at 2,000 threads) per publish for no change in content; the
 * publisher test pins that the uploaded shell still decodes to the same value.
 */
export function checkThreadReadCacheShellLimits(
  shell: OrchestrationShellSnapshot,
): OrchestrationShellSnapshot {
  if (
    shell.projects.length > THREAD_READ_CACHE_SHELL_LIMITS.projects ||
    (shell.worktrees?.length ?? 0) > THREAD_READ_CACHE_SHELL_LIMITS.worktrees ||
    shell.threads.length > THREAD_READ_CACHE_SHELL_LIMITS.threads
  ) {
    throw new Error("Thread read cache shell exceeds its row limits");
  }
  return shell;
}

/** Only message display fields leave the node; attachment URLs and tool output do not. */
export function threadReadCacheContent(
  messages: ReadonlyArray<OrchestrationMessage>,
): ThreadReadCacheContent {
  const saved: ThreadReadCacheContent["messages"][number][] = [];
  let bytes = 32;
  let characters = 0;
  for (const message of messages.slice(-150).toReversed()) {
    const item = {
      id: message.id,
      role: message.role,
      text: message.text,
      createdAt: message.createdAt,
      turnId: message.turnId,
    };
    const size = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
    // A single oversized message must not hide other recent readable messages.
    if (bytes + size > MAX_THREAD_BYTES || characters + item.text.length > 1_000_000) continue;
    bytes += size;
    characters += item.text.length;
    saved.push(item);
  }
  return Schema.decodeUnknownSync(ThreadReadCacheContent)({ messages: saved.toReversed() });
}

const payloadDigest = (value: unknown) =>
  createHash("sha256").update(JSON.stringify(value)).digest("base64url");

/** What the Hub holds of one thread, as far as this node uploaded it. */
interface UploadedContent {
  readonly revision: number;
  /** The digest of the whole content, as a `threadPatch` carries it. */
  readonly digest: string;
  /** Each message's id and a digest of its JSON, oldest first; empty without patch support. */
  readonly messages: ReadonlyArray<{ readonly id: string; readonly digest: string }>;
}

/** A read's overlap comparison and its accepted receipt use the same message digests. */
function memoizedMessageDigests(content: ThreadReadCacheContent): (index: number) => string {
  const digests: string[] = [];
  return (index) => (digests[index] ??= messageDigest(content.messages[index]!));
}

const messageDigest = (message: ThreadReadCacheContent["messages"][number]) =>
  payloadDigest(message).slice(0, 22);

/**
 * The messages a thread changed since `held`, as a `threadPatch`, or `undefined` when a whole
 * upload is due: nothing held, or the new content does not continue the held one (the held
 * messages from some point on, in order, then new ones), as after a revert.
 */
export function threadReadCachePatch(
  threadId: string,
  revision: number,
  held: UploadedContent | undefined,
  content: ThreadReadCacheContent,
  digest: string = payloadDigest(content),
  digestAt: (index: number) => string = (index) => messageDigest(content.messages[index]!),
): ThreadReadCacheThreadPatch | undefined {
  if (held === undefined || content.messages.length === 0) return undefined;
  const first = content.messages[0]!.id;
  const start = held.messages.findIndex((message) => message.id === first);
  if (start < 0) return undefined;
  const overlap = held.messages.length - start;
  if (overlap > content.messages.length) return undefined;
  const messages: Array<ThreadReadCacheContent["messages"][number]> = [];
  for (let index = 0; index < content.messages.length; index += 1) {
    const message = content.messages[index]!;
    if (index < overlap) {
      const previous = held.messages[start + index]!;
      if (previous.id !== message.id) return undefined;
      if (previous.digest === digestAt(index)) continue;
    }
    messages.push(message);
  }
  return {
    kind: "threadPatch",
    threadId: threadId as ThreadId,
    baseRevision: held.revision,
    revision,
    firstMessageId: content.messages[0]!.id,
    messages,
    digest,
  };
}

/** The shell as last uploaded: rows by id, and the JSON of everything besides the rows. */
interface PublishedShell {
  readonly revision: number;
  readonly threads: ReadonlyMap<string, OrchestrationThreadShell>;
  readonly rest: string;
}

function shellRest(shell: OrchestrationShellSnapshot) {
  return {
    projects: shell.projects,
    ...(shell.worktrees === undefined ? {} : { worktrees: shell.worktrees }),
    ...(shell.settlementPolicy === undefined ? {} : { settlementPolicy: shell.settlementPolicy }),
  };
}

function publishedShell(shell: OrchestrationShellSnapshot): PublishedShell {
  return {
    revision: shell.snapshotSequence,
    threads: new Map(shell.threads.map((thread) => [thread.id, thread])),
    rest: JSON.stringify(shellRest(shell)),
  };
}

/**
 * The rows a (bounded) shell changed since `held` was uploaded, as a `shellPatch`. Rows are
 * compared by identity first (the node's shell keeps unchanged rows), then by content.
 */
export function shellReadCachePatch(
  held: PublishedShell,
  shell: OrchestrationShellSnapshot,
): ThreadReadCacheShellPatch {
  const threads: OrchestrationThreadShell[] = [];
  const present = new Set<string>();
  for (const thread of shell.threads) {
    present.add(thread.id);
    const previous = held.threads.get(thread.id);
    if (previous === thread) continue;
    if (previous !== undefined && JSON.stringify(previous) === JSON.stringify(thread)) continue;
    threads.push(thread);
  }
  const removedThreadIds = [...held.threads.keys()].filter((id) => !present.has(id)) as ThreadId[];
  const rest = shellRest(shell);
  return {
    kind: "shellPatch",
    baseRevision: held.revision,
    revision: shell.snapshotSequence,
    updatedAt: shell.updatedAt,
    threads,
    removedThreadIds,
    threadCount: shell.threads.length,
    ...(JSON.stringify(rest) === held.rest ? {} : { rest }),
  };
}

const encodedBytes = (value: unknown) => Buffer.byteLength(JSON.stringify(value), "utf8");

/**
 * A single serialized publisher. A failed/ambiguous batch stays pending and is
 * retried with identical revisions. Reads never participate in relay readiness.
 */
export function createThreadReadCachePublisher(deps: ThreadReadCachePublisherDeps) {
  let nodeId: string | null = null;
  let generation: number | null = null;
  let publishedSequence = -1;
  let refreshedAt = 0;
  let shell: OrchestrationShellSnapshot | null = null;
  const uploadedVersions = new Map<string, string>();
  /** The Hub announced `patch-v1` in this generation's `begin`. */
  let patching = false;
  /** The shell the Hub holds at `publishedSequence`, while patching. */
  let heldShell: PublishedShell | null = null;
  /**
   * The content the Hub holds per thread: the base of the next patch, and how a read finds that a
   * thread's body did not change, so that it takes no write.
   */
  const heldContent = new Map<string, UploadedContent>();
  /**
   * When each thread waiting to be read became a candidate, in batches: the oldest go first, so a
   * thread whose row ranks low is read within a bounded number of batches however often newer
   * running rows become candidates again.
   */
  const dirtySince = new Map<string, number>();
  let batchNumber = 0;
  let pending: {
    items: ThreadReadCacheUpload[];
    versions: Map<string, string>;
    shellSequence: number | null;
    shellThreadIds: ReadonlySet<string> | null;
    /** What the Hub holds once this batch is stored. */
    heldShell: PublishedShell | null;
    heldContent: Map<string, UploadedContent>;
  } | null = null;
  /** The threads the last uploaded index lists. */
  let publishedThreadIds: ReadonlySet<string> = new Set();
  /**
   * The last batch re-uploaded the shell and left thread content out for lack
   * of room. A shell that fills most of a batch (a node with about 1.6k threads
   * or more) changes sequence on every tick while an agent streams, so without
   * this the content behind it never fit until activity stopped.
   */
  let shellCrowdedOutContent = false;
  /**
   * Something the shell carries besides its rows (the node's settlement rule)
   * changed: the next batch reads and uploads the shell again, though its
   * sequence has not moved. Otherwise the cloud index would keep the old value
   * until the daily refresh.
   */
  let shellInvalidated = false;
  let stopped = false;
  let running: Promise<boolean> | null = null;

  const reset = () => {
    generation = null;
    publishedSequence = -1;
    shell = null;
    pending = null;
    shellCrowdedOutContent = false;
    publishedThreadIds = new Set();
    uploadedVersions.clear();
    patching = false;
    heldShell = null;
    heldContent.clear();
    dirtySince.clear();
  };
  const isCurrent = (expectedNode: string) => !stopped && deps.nodeId() === expectedNode;
  /**
   * Returns whether more may be waiting: it uploaded a batch (which can leave a crowded-out
   * remainder), or its read budget ran out before every candidate thread was read.
   */
  const synchronize = async (): Promise<boolean> => {
    const currentNode = deps.nodeId();
    if (stopped || currentNode === null) return false;
    if (nodeId !== currentNode) {
      nodeId = currentNode;
      reset();
    }
    if (generation === null) {
      const begun = await deps.begin();
      if (!isCurrent(currentNode)) return false;
      generation = typeof begun === "number" ? begun : begun.generation;
      patching = typeof begun !== "number" && begun.features.includes("patch-v1");
      refreshedAt = deps.now();
    }
    if (pending === null) {
      const sequence = await deps.readSequence();
      if (!isCurrent(currentNode)) return false;
      const refresh = deps.now() - refreshedAt >= REFRESH_MS;
      if (shell === null || shell.snapshotSequence !== sequence || refresh || shellInvalidated) {
        // Cleared before the read, so a change that lands during it is uploaded
        // by the next batch; a failed read keeps it for the retry.
        const republish = shellInvalidated;
        shellInvalidated = false;
        try {
          shell = checkThreadReadCacheShellLimits(await deps.readShell());
        } catch (error) {
          shellInvalidated ||= republish;
          throw error;
        }
        if (!isCurrent(currentNode)) return false;
        if (republish) publishedSequence = -1;
        if (refresh) {
          uploadedVersions.clear();
          publishedSequence = -1;
          heldShell = null;
          heldContent.clear();
          refreshedAt = deps.now();
        }
      }
      const items: ThreadReadCacheUpload[] = [];
      const versions = new Map<string, string>();
      let shellSequence: number | null = null;
      let shellThreadIds: ReadonlySet<string> | null = null;
      let nextHeldShell: PublishedShell | null = null;
      const nextHeldContent = new Map<string, UploadedContent>();
      let size = 2;
      /**
       * The shell item: a patch of what the Hub holds when it accepts patches and the patch is the
       * smaller, otherwise the whole bounded shell.
       */
      const shellItem = (current: OrchestrationShellSnapshot) => {
        const upload = shellUpload(current);
        const snapshot = (upload.item as { snapshot: OrchestrationShellSnapshot }).snapshot;
        nextHeldShell = patching ? publishedShell(snapshot) : null;
        if (patching && heldShell !== null && heldShell.revision === publishedSequence) {
          const patch = shellReadCachePatch(heldShell, snapshot);
          const patchBytes = encodedBytes([patch]);
          if (patchBytes < upload.batchBytes) {
            return { ...upload, item: patch as ThreadReadCacheUpload, batchBytes: patchBytes };
          }
        }
        return upload;
      };
      const shellOutdated = publishedSequence !== shell.snapshotSequence;
      // An already published shell that crowded content out of the last batch
      // waits one batch for that content; the first shell never waits, since
      // the cloud index must exist before anything else is useful. Content in
      // such a batch is limited to threads the published index already lists.
      const shellYields = shellOutdated && shellCrowdedOutContent && publishedSequence !== -1;
      if (shellOutdated && !shellYields) {
        const upload = shellItem(shell);
        items.push(upload.item);
        shellSequence = shell.snapshotSequence;
        shellThreadIds = upload.threadIds;
        size = upload.batchBytes;
      }
      let contentLeftOut = false;
      // Content only for threads the index this batch publishes (or the one already published)
      // lists: the Hub rejects any other body, and a rejection resets the whole cloud cache. The
      // bounded index can list fewer threads than the content window when projects and worktrees
      // crowd it.
      const indexedThreadIds = shellThreadIds ?? publishedThreadIds;
      const recentThreads = shell.threads
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .slice(0, MAX_THREADS);
      const retainedIds = new Set(recentThreads.map((thread) => thread.id));
      for (const id of uploadedVersions.keys()) {
        if (!retainedIds.has(id as ThreadId)) uploadedVersions.delete(id);
      }
      for (const id of heldContent.keys()) {
        if (!retainedIds.has(id as ThreadId)) heldContent.delete(id);
      }
      for (const id of dirtySince.keys()) {
        if (!retainedIds.has(id as ThreadId)) dirtySince.delete(id);
      }
      batchNumber += 1;
      const candidates: Array<{ readonly thread: OrchestrationThreadShell; version: string }> = [];
      for (const thread of recentThreads) {
        // Include turn state: older projections can leave updatedAt unchanged
        // between streamed deltas, but their global sequence still advances.
        const version =
          thread.session?.status === "running"
            ? `${thread.updatedAt}:${shell.snapshotSequence}`
            : thread.updatedAt;
        if (uploadedVersions.get(thread.id) === version) {
          dirtySince.delete(thread.id);
          continue;
        }
        if (!indexedThreadIds.has(thread.id)) continue;
        if (!dirtySince.has(thread.id)) dirtySince.set(thread.id, batchNumber);
        candidates.push({ thread, version });
      }
      // Oldest candidates first; among equals (a backfill) the most recently updated, as listed.
      candidates.sort((a, b) => dirtySince.get(a.thread.id)! - dirtySince.get(b.thread.id)!);
      let reads = 0;
      let readsLeftOver = false;
      for (const { thread, version } of candidates) {
        if (items.length >= MAX_BATCH_ITEMS) break;
        if (reads >= MAX_THREAD_READS) {
          readsLeftOver = true;
          break;
        }
        reads += 1;
        const detail = await deps.readThread(thread.id);
        if (!isCurrent(currentNode)) return false;
        if (detail === null) {
          // Unreadable for now: retried, behind the threads that waited longer.
          dirtySince.set(thread.id, batchNumber);
          continue;
        }
        const content = threadReadCacheContent(detail.messages);
        const digest = payloadDigest(content);
        const held = heldContent.get(thread.id);
        if (held?.digest === digest) {
          // The Hub already holds this body (a row or the sequence moved, the messages did not):
          // nothing to write, and its held revision stays the base of the next patch.
          uploadedVersions.set(thread.id, version);
          dirtySince.delete(thread.id);
          continue;
        }
        // Whole-upload-only Hubs need the body digest for the unchanged-read fast path, but
        // never the per-message patch base. For patching Hubs, hash each message at most once;
        // compute the rest only if the item fits and will need a receipt.
        const digestAt = patching ? memoizedMessageDigests(content) : undefined;
        const patch = digestAt
          ? threadReadCachePatch(thread.id, detail.revision, held, content, digest, digestAt)
          : undefined;
        const item: ThreadReadCacheUpload = patch ?? {
          kind: "thread",
          threadId: thread.id,
          revision: detail.revision,
          snapshot: content,
        };
        const itemSize = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
        if (size + itemSize > MAX_BATCH_BYTES) {
          contentLeftOut = true;
          break;
        }
        nextHeldContent.set(thread.id, {
          revision: detail.revision,
          digest,
          messages: digestAt
            ? content.messages.map((message, index) => ({
                id: message.id,
                digest: digestAt(index),
              }))
            : [],
        });
        size += itemSize;
        items.push(item);
        versions.set(thread.id, version);
        dirtySince.delete(thread.id);
      }
      if (shellYields && items.length === 0) {
        // Nothing was waiting after all: the shell need not wait either.
        const upload = shellItem(shell);
        items.push(upload.item);
        shellSequence = shell.snapshotSequence;
        shellThreadIds = upload.threadIds;
      }
      shellCrowdedOutContent = shellSequence !== null && contentLeftOut;
      // Every read found a body the Hub already holds: nothing to upload, but candidates the
      // budget did not reach are still waiting.
      if (items.length === 0) return readsLeftOver;
      pending = {
        items,
        versions,
        shellSequence,
        shellThreadIds,
        heldShell: shellSequence === null ? null : nextHeldShell,
        heldContent: nextHeldContent,
      };
    }
    const batch = pending;
    const stale = new Set((await deps.upload(generation, batch.items)) ?? []);
    if (!isCurrent(currentNode)) return false;
    // Threads whose patch found no base: the Hub stored nothing for them, so they go whole next.
    for (const id of stale) {
      batch.versions.delete(id);
      batch.heldContent.delete(id);
      heldContent.delete(id);
      uploadedVersions.delete(id);
    }
    if (batch.shellSequence !== null) {
      publishedSequence = batch.shellSequence;
      heldShell = batch.heldShell;
    }
    if (batch.shellThreadIds !== null) {
      publishedThreadIds = batch.shellThreadIds;
      // The Hub dropped the bodies of threads its new index no longer lists: one listed again is
      // uploaded whole.
      for (const id of heldContent.keys()) {
        if (!batch.shellThreadIds.has(id)) {
          heldContent.delete(id);
          uploadedVersions.delete(id);
        }
      }
    }
    for (const [id, version] of batch.versions) uploadedVersions.set(id, version);
    for (const [id, content] of batch.heldContent) {
      if (batch.versions.has(id)) heldContent.set(id, content);
    }
    pending = null;
    return true;
  };
  return {
    synchronize: () => {
      if (running !== null) return running;
      running = synchronize().finally(() => {
        running = null;
      });
      return running;
    },
    /** A generation conflict means another authorized publisher superseded us. */
    reset,
    /** The next batch uploads the shell again, though its sequence has not moved. */
    invalidateShell: () => {
      shellInvalidated = true;
    },
    stop: () => {
      stopped = true;
    },
  };
}
