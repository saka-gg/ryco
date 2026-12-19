import type {
  EnvironmentId,
  MessageId,
  OrchestrationGetThreadHistoryPageInput,
  OrchestrationThreadHistoryCollection,
  OrchestrationThreadHistoryCursor,
  OrchestrationThreadHistoryPage,
  OrchestrationThreadHistoryPageInfo,
  OrchestrationThreadHistoryState,
  ThreadId,
} from "@ryco/contracts";

import { scopedThreadKey, scopeThreadRef } from "../scoped.ts";

export interface ThreadHistoryScope {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
}

/**
 * `foreground` is demand the reader made (a scroll, a deep link, a tap) and is
 * sent at once. `speculative` is history nobody asked for yet (completing a
 * screen-sized first window, filling an underfilled layout): it waits until no
 * foreground read or window is in flight, goes one request at a time in pages
 * of at most {@link SPECULATIVE_HISTORY_PAGE_MAX_ITEMS} rows, and is dropped
 * with {@link ThreadHistoryPaginationController.cancelSpeculative}.
 */
export type ThreadHistoryLoadPriority = "foreground" | "speculative";

/**
 * The most rows one speculative request asks for. On a slow link a request
 * already sent cannot be taken back, so this bounds what a speculative read
 * can still put ahead of the next screen's window once the reader moved on.
 */
export const SPECULATIVE_HISTORY_PAGE_MAX_ITEMS = 40;

export interface ThreadHistoryPaginationController {
  /**
   * A window snapshot replaced the thread's history. Its page state (`history`)
   * is where speculative reads count their depth from.
   */
  readonly beginSnapshot: (
    scope: ThreadHistoryScope,
    history?: OrchestrationThreadHistoryState,
  ) => number;
  readonly isCurrent: (scope: ThreadHistoryScope, generation: number) => boolean;
  readonly invalidate: (scope: ThreadHistoryScope) => void;
  readonly clearEnvironment: (environmentId: EnvironmentId) => void;
  readonly loadBefore: (input: {
    readonly scope: ThreadHistoryScope;
    readonly collection: OrchestrationThreadHistoryCollection;
    readonly page: OrchestrationThreadHistoryPageInfo;
    readonly limit: number;
    /**
     * Speculative: `limit` rows older than `page` are read in the background,
     * counted from the oldest row loaded by then, so rows another read already
     * brought are not read again. Resolves with the last page read, or null.
     */
    readonly priority?: ThreadHistoryLoadPriority | undefined;
  }) => Promise<OrchestrationThreadHistoryPage | null>;
  /**
   * Drops the thread's speculative reads not yet sent; a request already sent
   * still lands. Resolves them with what they read so far, and lets other
   * threads' reads go.
   */
  readonly cancelSpeculative: (scope: ThreadHistoryScope) => void;
  /** Foreground demand outside this controller (a window) settled: speculative reads may go. */
  readonly resumeSpeculative: () => void;
  readonly loadAroundMessage: (input: {
    readonly scope: ThreadHistoryScope;
    readonly anchorId: MessageId;
    readonly limit: number;
  }) => Promise<OrchestrationThreadHistoryPage | null>;
}

function threadHistoryErrorReason(error: unknown): unknown {
  const record =
    typeof error === "object" && error !== null
      ? (error as { readonly _tag?: unknown; readonly reason?: unknown })
      : null;
  return record?._tag === "OrchestrationThreadHistoryError" ? record.reason : undefined;
}

/**
 * Whether a rejected `loadAroundMessage` says the message is gone: the server
 * answers stale-cursor for an anchor the thread no longer has, and
 * thread-not-found for a thread it no longer has. Any other rejection (a
 * dropped connection, a timeout) says nothing about the message.
 */
export function isThreadHistoryAnchorMissing(error: unknown): boolean {
  const reason = threadHistoryErrorReason(error);
  return reason === "stale-cursor" || reason === "thread-not-found";
}

export function createThreadHistoryPaginationController(deps: {
  readonly request: (
    environmentId: EnvironmentId,
    input: OrchestrationGetThreadHistoryPageInput,
  ) => Promise<OrchestrationThreadHistoryPage>;
  readonly apply: (
    environmentId: EnvironmentId,
    threadId: ThreadId,
    page: OrchestrationThreadHistoryPage,
  ) => void;
  readonly setRequestState: (input: {
    readonly environmentId: EnvironmentId;
    readonly threadId: ThreadId;
    readonly collection: OrchestrationThreadHistoryCollection;
    readonly status: "idle" | "loading" | "error";
    readonly cursor: string | null;
    readonly error: string | null;
  }) => void;
  readonly recoverStale?: (scope: ThreadHistoryScope, isCurrent: () => boolean) => Promise<void>;
  /** Foreground demand outside this controller is in flight (a window the reader waits for). */
  readonly isForegroundBusy?: () => boolean;
}): ThreadHistoryPaginationController {
  // Clearing an environment drops its scopes, but a reconnect must never
  // reuse a generation while the previous connection can still answer.
  let nextGeneration = 0;
  const generationByScope = new Map<string, { scope: ThreadHistoryScope; generation: number }>();
  const inflightByKey = new Map<
    string,
    { readonly limit: number; readonly promise: Promise<OrchestrationThreadHistoryPage | null> }
  >();
  // The collections each thread has a load in flight for, so dropping the
  // thread's loads also clears the loading state they set.
  const loadingByScope = new Map<string, Map<OrchestrationThreadHistoryCollection, number>>();
  /**
   * How far each collection's loaded history reaches back, in rows older than
   * the snapshot's oldest, for the scope's current generation. A page answering
   * a cursor of known depth reaches `depth + items`; one that reaches no
   * further than the deepest page applied (a shallower read of the same cursor
   * landing late, in either order) brings no row and must not move the
   * pagination frontier back.
   */
  const frontiersByScope = new Map<
    string,
    { readonly generation: number; readonly byCollection: Map<string, CollectionFrontier> }
  >();
  const speculativeQueue: SpeculativeJob[] = [];
  let speculativeInFlight = 0;
  let foregroundInFlight = 0;
  const trackLoading = (scopeKey: string, collection: OrchestrationThreadHistoryCollection) => {
    const loading = loadingByScope.get(scopeKey) ?? new Map();
    loading.set(collection, (loading.get(collection) ?? 0) + 1);
    loadingByScope.set(scopeKey, loading);
  };
  const untrackLoading = (scopeKey: string, collection: OrchestrationThreadHistoryCollection) => {
    const loading = loadingByScope.get(scopeKey);
    const count = loading?.get(collection);
    if (loading === undefined || count === undefined) return;
    if (count > 1) loading.set(collection, count - 1);
    else loading.delete(collection);
    if (loading.size === 0) loadingByScope.delete(scopeKey);
  };
  const keyFor = (scope: ThreadHistoryScope) =>
    scopedThreadKey(scopeThreadRef(scope.environmentId, scope.threadId));
  const currentGeneration = (scope: ThreadHistoryScope) =>
    generationByScope.get(keyFor(scope))?.generation;
  const collectionFrontiers = (scopeKey: string, generation: number) => {
    const existing = frontiersByScope.get(scopeKey);
    if (existing?.generation === generation) return existing.byCollection;
    const byCollection = new Map<string, CollectionFrontier>();
    frontiersByScope.set(scopeKey, { generation, byCollection });
    return byCollection;
  };
  /** The frontier starts over at `page`: rows are counted from it. */
  const seedFrontier = (
    frontiers: Map<string, CollectionFrontier>,
    collection: string,
    page: OrchestrationThreadHistoryPageInfo,
  ): CollectionFrontier => {
    const frontier: CollectionFrontier = {
      depthByCursor: new Map(page.oldestCursor === null ? [] : [[page.oldestCursor, 0]]),
      deepest: { page, depth: 0 },
    };
    frontiers.set(collection, frontier);
    return frontier;
  };
  /** Settles the scope's speculative reads not yet sent with what they read. */
  const dropSpeculative = (scopeKey: string) => {
    for (let index = speculativeQueue.length - 1; index >= 0; index -= 1) {
      const job = speculativeQueue[index]!;
      if (job.scopeKey !== scopeKey) continue;
      speculativeQueue.splice(index, 1);
      job.resolve(job.last);
    }
  };
  const beginSnapshot = (scope: ThreadHistoryScope, history?: OrchestrationThreadHistoryState) => {
    const generation = ++nextGeneration;
    const scopeKey = keyFor(scope);
    generationByScope.set(scopeKey, { scope, generation });
    // The snapshot replaces the load state of the loads it drops.
    loadingByScope.delete(scopeKey);
    dropSpeculative(scopeKey);
    const frontiers = collectionFrontiers(scopeKey, generation);
    // A snapshot read from elsewhere may lack collections its type has.
    for (const [collection, page] of Object.entries(history ?? {})) {
      seedFrontier(frontiers, collection, page);
    }
    return generation;
  };
  /**
   * Drops the thread's loads in flight. A load it drops leaves no "loading"
   * behind: the body it was for may stay and be resumed rather than reloaded,
   * and nothing else would clear it.
   */
  const invalidate = (scope: ThreadHistoryScope) => {
    const scopeKey = keyFor(scope);
    generationByScope.delete(scopeKey);
    frontiersByScope.delete(scopeKey);
    dropSpeculative(scopeKey);
    const loading = loadingByScope.get(scopeKey);
    if (loading === undefined) return;
    loadingByScope.delete(scopeKey);
    for (const collection of loading.keys()) {
      deps.setRequestState({ ...scope, collection, status: "idle", cursor: null, error: null });
    }
  };
  /**
   * Whether `page`, answering a read from a cursor `depth` rows deep, reaches
   * no further than what is applied already. Records it as the frontier when
   * it does reach further.
   */
  const advanceFrontier = (
    frontier: CollectionFrontier,
    depth: number,
    page: OrchestrationThreadHistoryPage,
  ): boolean => {
    const reached = depth + page.items.length;
    const deepest = frontier.deepest;
    if (reached < deepest.depth) return false;
    // As deep as what is held: news only when it finds the thread's first row.
    if (reached === deepest.depth && (page.page.hasMoreBefore || !deepest.page.hasMoreBefore)) {
      return false;
    }
    if (page.page.oldestCursor !== null)
      frontier.depthByCursor.set(page.page.oldestCursor, reached);
    frontier.deepest = { page: page.page, depth: reached };
    return true;
  };
  const execute = (input: {
    readonly scope: ThreadHistoryScope;
    readonly collection: OrchestrationThreadHistoryCollection;
    readonly request: OrchestrationGetThreadHistoryPageInput;
    /** Reads with the same key and at least this limit answer this one too. */
    readonly requestKey: string;
    readonly limit: number;
    readonly priority: ThreadHistoryLoadPriority;
  }) => {
    // Resuming a held body need not deliver another snapshot.
    const generation = currentGeneration(input.scope) ?? beginSnapshot(input.scope);
    const isCurrent = () => currentGeneration(input.scope) === generation;
    const scopeKey = keyFor(input.scope);
    const inflightKey = `${scopeKey}:${generation}:${input.requestKey}`;
    // The same cursor asked again (a scroll while the background read of it is
    // in flight, or the other way round) waits for the read that covers it.
    const existing = inflightByKey.get(inflightKey);
    if (existing && existing.limit >= input.limit) return existing.promise;

    const frontiers = collectionFrontiers(scopeKey, generation);
    const mode = input.request.mode;
    const cursor = mode.kind === "before" ? mode.cursor : `around:${mode.anchorId}`;
    const depth =
      mode.kind === "before"
        ? frontiers.get(input.collection)?.depthByCursor.get(mode.cursor)
        : undefined;
    // Without a connection this throws synchronously; asked first, nothing is
    // marked loading or counted in flight that no settle would undo.
    const response = deps.request(input.scope.environmentId, input.request);
    deps.setRequestState({
      ...input.scope,
      collection: input.collection,
      status: "loading",
      cursor,
      error: null,
    });
    trackLoading(scopeKey, input.collection);
    if (input.priority === "foreground") foregroundInFlight += 1;
    // Only a load of the scope's current generation still counts; one an
    // invalidation dropped was untracked with it.
    const settleLoading = () => {
      if (isCurrent()) untrackLoading(scopeKey, input.collection);
    };
    const markIdle = () =>
      deps.setRequestState({
        ...input.scope,
        collection: input.collection,
        status: "idle",
        cursor: null,
        error: null,
      });
    const request = response
      .then((page) => {
        if (!isCurrent()) return null;
        const frontier = frontiers.get(input.collection);
        if (depth !== undefined && frontier !== undefined) {
          if (!advanceFrontier(frontier, depth, page)) {
            // Every row it carries is held already, and its page state is older news.
            markIdle();
            return page;
          }
        } else {
          // From a cursor of unknown depth (around a message, a page state the
          // controller never saw), the frontier is what this page says.
          seedFrontier(frontiers, input.collection, page.page);
        }
        deps.apply(input.scope.environmentId, input.scope.threadId, page);
        markIdle();
        return page;
      })
      .catch(async (error: unknown) => {
        if (!isCurrent()) return null;
        // Around a message (or thread) that is gone, the server answers
        // stale-cursor (or thread-not-found) though nothing loaded is stale or
        // failed. A resnapshot would reload the window for nothing and resolve
        // as if the load worked, and an error would show on the older-messages
        // loader; the caller needs the answer (a reveal settles on it).
        if (input.request.mode.kind === "around" && isThreadHistoryAnchorMissing(error)) {
          markIdle();
          throw error;
        }
        const historyErrorReason = threadHistoryErrorReason(error);
        const shouldRecover =
          historyErrorReason === "stale-cursor" ||
          historyErrorReason === "invalid-cursor" ||
          historyErrorReason === "unsupported-version";
        if (shouldRecover && deps.recoverStale) {
          try {
            await deps.recoverStale(input.scope, isCurrent);
            if (isCurrent()) beginSnapshot(input.scope);
            return null;
          } catch (recoveryError) {
            if (!isCurrent()) return null;
            error = recoveryError;
          }
        }
        deps.setRequestState({
          ...input.scope,
          collection: input.collection,
          status: "error",
          cursor,
          error: error instanceof Error ? error.message : String(error),
        });
        throw error;
      })
      .finally(() => {
        settleLoading();
        if (inflightByKey.get(inflightKey)?.promise === request) inflightByKey.delete(inflightKey);
        if (input.priority === "foreground") {
          foregroundInFlight -= 1;
          pumpSpeculative();
        }
      });
    inflightByKey.set(inflightKey, { limit: input.limit, promise: request });
    return request;
  };
  const executeBefore = (
    scope: ThreadHistoryScope,
    collection: OrchestrationThreadHistoryCollection,
    cursor: OrchestrationThreadHistoryCursor,
    limit: number,
    priority: ThreadHistoryLoadPriority,
  ) =>
    execute({
      scope,
      collection,
      request: { threadId: scope.threadId, collection, mode: { kind: "before", cursor }, limit },
      requestKey: `${collection}:before:${cursor}`,
      limit,
      priority,
    });
  /**
   * Sends the next speculative read when nothing the reader waits for is in
   * flight: one request at a time, from the oldest row loaded by then.
   */
  function pumpSpeculative(): void {
    if (speculativeInFlight > 0 || foregroundInFlight > 0) return;
    if (deps.isForegroundBusy?.() === true) return;
    while (speculativeQueue.length > 0) {
      const job = speculativeQueue[0]!;
      // Frontiers are the scope's current generation's: a newer snapshot replaced them.
      const frontiers = frontiersByScope.get(job.scopeKey);
      const deepest =
        frontiers?.generation === job.generation
          ? frontiers.byCollection.get(job.collection)?.deepest
          : undefined;
      const cursor = deepest?.page.oldestCursor;
      if (
        !deepest ||
        !cursor ||
        !deepest.page.hasMoreBefore ||
        deepest.depth >= job.targetDepth ||
        // The last read reached no further: nothing more to gain from repeating it.
        (job.lastDepth !== null && deepest.depth <= job.lastDepth)
      ) {
        speculativeQueue.shift();
        job.resolve(job.last);
        continue;
      }
      job.lastDepth = deepest.depth;
      const limit = Math.min(job.targetDepth - deepest.depth, SPECULATIVE_HISTORY_PAGE_MAX_ITEMS);
      let read: Promise<OrchestrationThreadHistoryPage | null>;
      try {
        read = executeBefore(job.scope, job.collection, cursor, limit, "speculative");
      } catch (error) {
        // A request that throws at once (no connection) fails like any other.
        read = Promise.reject(error);
      }
      speculativeInFlight += 1;
      read
        .then(
          (page) => {
            if (page !== null) job.last = page;
          },
          () => {
            // A failed background read ends it; a scroll still pages.
            const index = speculativeQueue.indexOf(job);
            if (index !== -1) speculativeQueue.splice(index, 1);
            job.resolve(job.last);
          },
        )
        .finally(() => {
          speculativeInFlight -= 1;
          pumpSpeculative();
        });
      return;
    }
  }

  return {
    beginSnapshot,
    isCurrent: (scope, generation) => currentGeneration(scope) === generation,
    invalidate,
    clearEnvironment: (environmentId) => {
      for (const { scope } of generationByScope.values()) {
        if (scope.environmentId === environmentId) invalidate(scope);
      }
    },
    loadBefore: ({ scope, collection, page, limit, priority = "foreground" }) => {
      if (!page.hasMoreBefore || page.oldestCursor === null) return Promise.resolve(null);
      const scopeKey = keyFor(scope);
      const generation = currentGeneration(scope) ?? beginSnapshot(scope);
      const frontiers = collectionFrontiers(scopeKey, generation);
      // The first read of a collection counts from the page state it was asked from.
      const frontier = frontiers.get(collection) ?? seedFrontier(frontiers, collection, page);
      if (priority === "foreground") {
        return executeBefore(scope, collection, page.oldestCursor, limit, "foreground");
      }
      const depth = frontier.depthByCursor.get(page.oldestCursor);
      // A page state this generation never reached: nothing to count from.
      if (depth === undefined) return Promise.resolve(null);
      return new Promise((resolve) => {
        speculativeQueue.push({
          scope,
          scopeKey,
          generation,
          collection,
          targetDepth: depth + limit,
          last: null,
          lastDepth: null,
          resolve,
        });
        pumpSpeculative();
      });
    },
    cancelSpeculative: (scope) => {
      dropSpeculative(keyFor(scope));
      pumpSpeculative();
    },
    resumeSpeculative: pumpSpeculative,
    loadAroundMessage: ({ scope, anchorId, limit }) =>
      execute({
        scope,
        collection: "messages",
        request: {
          threadId: scope.threadId,
          collection: "messages",
          mode: { kind: "around", anchorId },
          limit,
        },
        requestKey: `messages:around:${anchorId}:${limit}`,
        limit,
        priority: "foreground",
      }),
  };
}

interface CollectionFrontier {
  /** Rows older than the snapshot's oldest each known cursor sits at. */
  readonly depthByCursor: Map<string, number>;
  /** The oldest page state the store holds. */
  deepest: { readonly page: OrchestrationThreadHistoryPageInfo; readonly depth: number };
}

interface SpeculativeJob {
  readonly scope: ThreadHistoryScope;
  readonly scopeKey: string;
  readonly generation: number;
  readonly collection: OrchestrationThreadHistoryCollection;
  /** Read until the collection reaches this many rows older than the snapshot's oldest. */
  readonly targetDepth: number;
  last: OrchestrationThreadHistoryPage | null;
  lastDepth: number | null;
  readonly resolve: (page: OrchestrationThreadHistoryPage | null) => void;
}
