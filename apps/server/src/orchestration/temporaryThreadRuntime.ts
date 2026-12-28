/**
 * The temporary chat runtime (docs/temporary-chats.md), loaded behind `import()` by
 * `TemporaryThreadsLive` once commands are ready.
 *
 * The node alone deletes temporary chats. A pass looks at each one after its events, when a client
 * opens or leaves it, when its time comes, and every 30 seconds; what decides is in the thread
 * (`temporary`, its turns, its settlement), so a chat whose time came while the node was off goes
 * on the first pass after a start.
 *
 * "Closed" means that no client shows the chat (`ThreadViewers`). The node then records when it
 * goes (`closesAt`), which every client can show, and takes that back once one opens it again: two
 * minutes after a client left it, ten after the last one vanished (a closed window, a crash, a lost
 * network) or after work it still had to do. While a chat could be closed the node also notes that
 * it is alive, so after a crash the time since counts, and not from the next start.
 *
 * A deleted chat is erased (`temporaryThreadErase.ts`) as soon as nothing reads its events.
 *
 * It imports no value from a module the server's boot graph loads (only `effect` and the rule):
 * everything else comes in through `TemporaryThreadDeps`.
 *
 * @module temporaryThreadRuntime
 */
import type {
  CommandId,
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationReadModel,
  OrchestrationThreadShell,
  ThreadId,
  ThreadTemporary,
} from "@ryco/contracts";
import {
  TEMPORARY_THREAD_GONE_GRACE_MS,
  TEMPORARY_THREAD_LEFT_GRACE_MS,
  temporaryThreadDue,
  temporaryThreadHold,
  type TemporaryThreadState,
} from "@ryco/shared/temporaryThread";
import { Cause, Clock, Data, Effect, Option, Stream } from "effect";

import type { ThreadErasure } from "./temporaryThreadErase.ts";
import type { ThreadViewChange } from "./ThreadViewers.ts";

/** How long after an erasure the database's log is emptied: its worker has copied it by then. */
const TEMPORARY_THREAD_EMPTY_LOG_MS = 2_000;

/** How often every temporary chat is looked at, whatever happens. */
export const TEMPORARY_THREAD_SWEEP_MS = 30_000;
/** A view that ends and starts again within this (a reload, another route) was never closed. */
export const TEMPORARY_THREAD_REOPEN_MS = 3_000;
/** How often the node notes that it is alive while a chat could be closed. */
export const TEMPORARY_THREAD_ALIVE_MS = 60_000;
/** Erasures tried before what a provider or Git refuses is left where it is. */
export const TEMPORARY_THREAD_ERASE_TRIES = 5;

/** What the runtime asked for could not be read, sent or done now; a later pass asks again. */
export class TemporaryThreadError extends Data.TaggedError("TemporaryThreadError")<{
  readonly step: "read" | "dispatch" | "note" | "erase";
  readonly cause: unknown;
}> {}

type TemporaryCommand = Extract<
  OrchestrationCommand,
  { type: "thread.temporary.close" | "thread.temporary.delete" }
>;

export interface TemporaryThreadDeps {
  /** The command read model as the engine holds it now (`currentCommandReadModel`). */
  readonly readModel: Effect.Effect<OrchestrationReadModel, TemporaryThreadError>;
  readonly readShell: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, TemporaryThreadError>;
  readonly describe: (
    shell: OrchestrationThreadShell & { readonly temporary: ThreadTemporary },
    nowMs: number,
  ) => Effect.Effect<TemporaryThreadState, TemporaryThreadError>;
  readonly isViewed: (threadId: ThreadId) => boolean;
  readonly dispatch: (command: TemporaryCommand) => Effect.Effect<unknown, TemporaryThreadError>;
  /** Notes the provider conversation the thread runs now, so that a later one is not all found. */
  readonly noteConversation: (threadId: ThreadId) => Effect.Effect<void, TemporaryThreadError>;
  readonly erase: (
    threadId: ThreadId,
    options: { readonly lastTry: boolean },
  ) => Effect.Effect<ThreadErasure, TemporaryThreadError>;
  /** Whether the database overwrites the space it frees (`secure_delete`). */
  readonly overwriteFreedSpace: (on: boolean) => Effect.Effect<void, TemporaryThreadError>;
  /** Empties the database's write-ahead log of what was erased; false: not now. */
  readonly emptyLog: Effect.Effect<boolean, TemporaryThreadError>;
  readonly alive: {
    readonly read: Effect.Effect<number | null, TemporaryThreadError>;
    readonly write: (atMs: number) => Effect.Effect<void, TemporaryThreadError>;
  };
  /** Unique to this process start: prefixes every command id it mints. */
  readonly bootId: string;
}

interface Closed {
  readonly atMs: number;
  /** A client said it left, rather than only going away. */
  readonly left: boolean;
  /** Work went on after it was closed: what came of it can still be read for a while. */
  worked: boolean;
}

export const makeTemporaryThreads = (deps: TemporaryThreadDeps) => {
  /** Live temporary chats, rebuilt from the read model on every sweep. */
  const tracked = new Set<ThreadId>();
  const dirty = new Set<ThreadId>();
  const closed = new Map<ThreadId, Closed>();
  /** Deleted chats to erase, with the erasures tried. */
  const erasing = new Map<ThreadId, number>();
  const erased = new Set<ThreadId>();
  let overwriting = false;
  /** When to empty the database's log of what was erased; null while it holds nothing of it. */
  let emptyLogAtMs: number | null = null;
  let serial = 0;
  let nextSweepAtMs = 0;
  let aliveNotedAtMs = Number.NEGATIVE_INFINITY;
  /** When the previous process was last alive: until when its chats were open. */
  let previousAliveAtMs: number | null | undefined;

  const commandId = (kind: string, threadId: ThreadId) => {
    serial += 1;
    return `server:temporary-${kind}:${threadId}:${deps.bootId}:${serial}` as CommandId;
  };

  const forget = (threadId: ThreadId) => {
    tracked.delete(threadId);
    dirty.delete(threadId);
    closed.delete(threadId);
  };

  /** Marks the threads a pass must look at; true when the event needs a pass. */
  const observe = (event: OrchestrationEvent): boolean => {
    if (event.aggregateKind !== "thread") return false;
    const threadId = event.aggregateId as ThreadId;
    if (event.type === "thread.temporary-updated") {
      if (event.payload.temporary === null) {
        forget(threadId);
        return false;
      }
      tracked.add(threadId);
    }
    if (!tracked.has(threadId)) return false;
    if (event.type === "thread.deleted") {
      forget(threadId);
      erasing.set(threadId, 0);
      // The chats its agent started go with it.
      nextSweepAtMs = 0;
      return true;
    }
    dirty.add(threadId);
    return true;
  };

  const observeView = (change: ThreadViewChange, nowMs: number): boolean => {
    if (change.viewed) closed.delete(change.threadId);
    else closed.set(change.threadId, { atMs: nowMs, left: change.left, worked: false });
    // Another thread, or one whose creation has not been seen yet: the next sweep sorts them out.
    if (!tracked.has(change.threadId)) return false;
    dirty.add(change.threadId);
    return true;
  };

  const setClosesAt = (threadId: ThreadId, closesAtMs: number | null) =>
    deps.dispatch({
      type: "thread.temporary.close",
      commandId: commandId("close", threadId),
      threadId,
      closesAt: closesAtMs === null ? null : new Date(closesAtMs).toISOString(),
    });

  /**
   * Brings `closesAt` in step with who has the chat open. Returns when to look again, if the chat
   * was closed only just now.
   */
  const followViews = (threadId: ThreadId, state: TemporaryThreadState, nowMs: number) =>
    Effect.gen(function* () {
      const recorded = state.temporary.closesAt;
      const working = temporaryThreadHold(state) === "working";
      if (!state.temporary.rule.onClose || deps.isViewed(threadId)) {
        closed.delete(threadId);
        if (recorded !== undefined) yield* setClosesAt(threadId, null);
        return null;
      }
      let view = closed.get(threadId);
      if (view === undefined) {
        // Closed before this process looked: open until the last one ended, or never opened.
        const atMs = Math.min(nowMs, previousAliveAtMs ?? nowMs);
        view = { atMs, left: false, worked: false };
        closed.set(threadId, view);
      }
      if (working) {
        view.worked = true;
        if (recorded !== undefined) yield* setClosesAt(threadId, null);
        return null;
      }
      if (recorded !== undefined) return null;
      if (view.worked) {
        closed.set(threadId, { atMs: nowMs, left: false, worked: false });
        yield* setClosesAt(threadId, nowMs + TEMPORARY_THREAD_GONE_GRACE_MS);
        return null;
      }
      const reopenedBy = view.atMs + TEMPORARY_THREAD_REOPEN_MS;
      if (nowMs < reopenedBy) return reopenedBy;
      // A question left open gets the longer time: the answer may still be wanted.
      const quick = view.left && temporaryThreadHold(state) === null;
      // From when it was closed, or from when the rule began to say so.
      const fromMs = Math.max(view.atMs, Date.parse(state.temporary.since));
      yield* setClosesAt(
        threadId,
        fromMs + (quick ? TEMPORARY_THREAD_LEFT_GRACE_MS : TEMPORARY_THREAD_GONE_GRACE_MS),
      );
      return null;
    });

  /** Looks at one chat; returns when it must be looked at again, if sooner than the sweep. */
  const evaluate = (threadId: ThreadId, parentGone: boolean, nowMs: number) =>
    Effect.gen(function* () {
      const shell = Option.getOrNull(yield* deps.readShell(threadId));
      const temporary = shell?.temporary;
      // In Trash (undo, or the purge, decides) or kept meanwhile.
      if (shell === null || temporary === undefined) return null;
      const state = yield* deps.describe({ ...shell, temporary }, nowMs);
      const remove = (reason: Extract<TemporaryCommand, { reason: unknown }>["reason"]) =>
        deps.dispatch({
          type: "thread.temporary.delete",
          commandId: commandId("delete", threadId),
          threadId,
          reason,
          createdAt: new Date(nowMs).toISOString(),
        });
      if (parentGone) {
        if (temporaryThreadHold(state) !== "working") yield* remove("parent");
        return null;
      }
      const due = temporaryThreadDue(state);
      if (due !== null && due.atMs <= nowMs) {
        // An app that opened the chat again has not been heard of yet only if it just did.
        if (due.reason !== "closed" || !deps.isViewed(threadId)) {
          yield* remove(due.reason);
          return null;
        }
      }
      const again = yield* followViews(threadId, state, nowMs);
      const times = [due?.atMs, again].filter((at) => at != null && at > nowMs) as number[];
      return times.length === 0 ? null : Math.min(...times);
    });

  const contained =
    (message: string, threadId: ThreadId) =>
    <A>(effect: Effect.Effect<A, TemporaryThreadError>): Effect.Effect<A | null> =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning(message, { threadId, cause: Cause.pretty(cause) }).pipe(
                Effect.as(null),
              ),
        ),
      );

  const eraseDeleted = Effect.fnUntraced(function* (nowMs: number) {
    for (const [threadId, tries] of [...erasing]) {
      const outcome = yield* deps
        .erase(threadId, { lastTry: tries + 1 >= TEMPORARY_THREAD_ERASE_TRIES })
        .pipe(contained("erasing a temporary chat failed; retrying", threadId));
      if (outcome === "erased" || outcome === "not-deleted") {
        erasing.delete(threadId);
        if (outcome === "erased") {
          erased.add(threadId);
          emptyLogAtMs = nowMs + TEMPORARY_THREAD_EMPTY_LOG_MS;
        }
      } else if (outcome === null) {
        erasing.set(threadId, tries + 1);
      }
    }
  });

  /** The database overwrites what it frees as long as the node has a temporary chat's text. */
  const overwriteWhileNeeded = Effect.suspend(() => {
    const needed = tracked.size > 0 || erasing.size > 0;
    if (needed === overwriting) return Effect.void;
    return deps.overwriteFreedSpace(needed).pipe(
      Effect.tap(() => Effect.sync(() => void (overwriting = needed))),
      Effect.ignore({ log: true }),
    );
  });

  /** One pass; returns how long until the next one is due, or null while there is nothing. */
  const step = (nowMs: number) =>
    Effect.gen(function* () {
      if (previousAliveAtMs === undefined) {
        previousAliveAtMs = yield* deps.alive.read.pipe(Effect.orElseSucceed(() => null));
      }
      const model = yield* deps.readModel;
      const threads = new Map(model.threads.map((thread) => [thread.id, thread] as const));
      if (nowMs >= nextSweepAtMs) {
        nextSweepAtMs = nowMs + TEMPORARY_THREAD_SWEEP_MS;
        tracked.clear();
        for (const thread of model.threads) {
          if (thread.temporary === undefined) continue;
          if (thread.deletedAt === null || thread.trashedAt != null) {
            tracked.add(thread.id);
            dirty.add(thread.id);
          } else if (!erased.has(thread.id) && !erasing.has(thread.id)) {
            erasing.set(thread.id, 0);
          }
        }
        for (const threadId of closed.keys()) if (!tracked.has(threadId)) closed.delete(threadId);
      }
      yield* overwriteWhileNeeded;
      let nextAtMs = Number.POSITIVE_INFINITY;
      for (const threadId of [...dirty]) {
        dirty.delete(threadId);
        const parentId = threads.get(threadId)?.temporary?.parentThreadId;
        const parent = parentId === undefined ? undefined : threads.get(parentId);
        const parentGone =
          parentId !== undefined &&
          (parent === undefined || (parent.deletedAt !== null && parent.trashedAt == null));
        yield* deps
          .noteConversation(threadId)
          .pipe(contained("noting a temporary chat's session failed", threadId));
        const again = yield* evaluate(threadId, parentGone, nowMs).pipe(
          contained("looking at a temporary chat failed", threadId),
        );
        if (again !== null) {
          // Looked at again by itself: its time passes without an event.
          dirty.add(threadId);
          nextAtMs = Math.min(nextAtMs, again);
        }
      }
      yield* eraseDeleted(nowMs);
      yield* overwriteWhileNeeded;
      if (emptyLogAtMs !== null) {
        if (nowMs >= emptyLogAtMs) {
          const emptied = yield* deps.emptyLog.pipe(Effect.orElseSucceed(() => false));
          emptyLogAtMs = emptied ? null : nowMs + TEMPORARY_THREAD_SWEEP_MS;
        }
        nextAtMs = Math.min(nextAtMs, emptyLogAtMs ?? Number.POSITIVE_INFINITY);
      }
      const closable = [...tracked].some(
        (threadId) => threads.get(threadId)?.temporary?.rule.onClose === true,
      );
      if (closable) {
        if (nowMs - aliveNotedAtMs >= TEMPORARY_THREAD_ALIVE_MS) {
          aliveNotedAtMs = nowMs;
          yield* deps.alive.write(nowMs).pipe(Effect.ignore({ log: true }));
        }
        nextAtMs = Math.min(nextAtMs, aliveNotedAtMs + TEMPORARY_THREAD_ALIVE_MS);
      }
      if (tracked.size > 0 || erasing.size > 0) nextAtMs = Math.min(nextAtMs, nextSweepAtMs);
      return Number.isFinite(nextAtMs) ? Math.max(0, nextAtMs - nowMs) : null;
    });

  return { observe, observeView, step, tracked };
};

export type TemporaryThreads = ReturnType<typeof makeTemporaryThreads>;

/** Runs it: events and views mark chats, a pass handles them, and time wakes it. */
export const runTemporaryThreads = (
  temporaryThreads: TemporaryThreads,
  events: Stream.Stream<OrchestrationEvent>,
  onViewChange: (listener: (change: ThreadViewChange) => void) => () => void,
) =>
  Effect.gen(function* () {
    let signalled = false;
    let wake: (() => void) | undefined;
    const signal = (needed: boolean) => {
      if (!needed) return;
      signalled = true;
      wake?.();
    };
    yield* Effect.forkScoped(
      Stream.runForEach(events, (event) =>
        Effect.sync(() => signal(temporaryThreads.observe(event))),
      ),
    );
    const clock = yield* Clock.Clock;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        onViewChange((change) =>
          signal(temporaryThreads.observeView(change, clock.currentTimeMillisUnsafe())),
        ),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
    const untilSignalled = Effect.callback<void>((resume) => {
      wake = () => resume(Effect.void);
      if (signalled) wake();
      return Effect.sync(() => {
        wake = undefined;
      });
    });
    return yield* Effect.forever(
      Effect.gen(function* () {
        signalled = false;
        const nextMs = yield* temporaryThreads.step(yield* Clock.currentTimeMillis).pipe(
          // A read that failed (the database busy) is tried again with the next sweep.
          Effect.catch((error) =>
            Effect.logWarning("temporary chats could not be read", { error }).pipe(
              Effect.as(TEMPORARY_THREAD_SWEEP_MS),
            ),
          ),
        );
        yield* nextMs === null ? untilSignalled : Effect.race(Effect.sleep(nextMs), untilSignalled);
      }),
    );
  }).pipe(Effect.scoped);
