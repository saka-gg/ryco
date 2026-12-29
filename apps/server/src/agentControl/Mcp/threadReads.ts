/**
 * Principal-agnostic thread, review, file, and project reads shared by the
 * private session catalog and the standalone external catalog.
 *
 * Callers own authorization. Every helper that resolves a thread accepts a
 * visibility predicate: a thread the caller may not see is reported exactly
 * like a missing thread, so scope denial and absence stay indistinguishable.
 * Results are bounded projections; inspection payloads go through
 * {@link sanitizeInspection} before they cross an MCP boundary.
 *
 * @module agentControl/Mcp/threadReads
 */
import type {
  AgentControlInspectThreadInput,
  AgentControlReadDiffInput,
  AgentControlWaitThreadsInput,
} from "@ryco/contracts";
import {
  AGENT_CONTROL_MCP_LIST_LIMIT_DEFAULT,
  AGENT_CONTROL_MCP_LIST_LIMIT_MAX,
  AGENT_CONTROL_WAIT_THREADS_MESSAGE_LIMIT_MAX,
  AgentControlMcpListProjectsResult,
  AgentControlMcpListThreadsResult,
  AgentControlMcpReadThreadResult,
  OrchestrationThreadActivity,
  OrchestrationThreadHistoryCursor,
  MessageId,
  type AgentControlMcpListProjectsInput,
  type AgentControlMcpListThreadsInput,
  type AgentControlMcpMessageContinuation,
  type AgentControlMcpReadThreadInput,
  type OrchestrationMessage,
  type OrchestrationProjectShell,
  type OrchestrationThreadHistoryPageInfo,
  type OrchestrationThreadShell,
  type ThreadFollowUpQueue,
} from "@ryco/contracts";
import { deriveThreadSubagents } from "@ryco/client-runtime/state/session";
import { projectKindOf } from "@ryco/shared/projectKind";
import { redactDiagnosticText } from "@ryco/shared/diagnosticRedaction";
import { Effect, Option, Schema } from "effect";

import type { CheckpointDiffQueryShape } from "../../checkpointing/Services/CheckpointDiffQuery.ts";
import type { OrchestrationEngineShape } from "../../orchestration/Services/OrchestrationEngine.ts";
import {
  readScopedShellSnapshot,
  readThreadKeyPage,
  type ProjectionSnapshotQueryShape,
} from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { inspectThreadTerminals } from "../../terminal/inspectThreadTerminals.ts";
import type { TerminalManagerShape } from "../../terminal/Services/Manager.ts";
import type { WorkspaceAccessPolicyShape } from "../../workspace/Services/WorkspaceAccessPolicy.ts";
import type { WorkspaceFileSystemShape } from "../../workspace/Services/WorkspaceFileSystem.ts";
import { isThreadWaitWakeEvent } from "../../orchestration/threadWaitWakeEvents.ts";
import { threadWakeSource, waitUntil, type WaitWakeSource } from "../eventDrivenWait.ts";
import {
  loadMessagePages,
  MESSAGE_PAGE_LIMITS,
  readThreadMessageLimit,
  toReadThreadResult,
  toThreadSummary,
} from "./threadTranscript.ts";
import { redactAgentControlSecrets } from "../ProviderInjection.ts";
import { failTool, ToolFailure } from "./toolFailure.ts";

export { loadMessagePages, MESSAGE_PAGE_LIMITS } from "./threadTranscript.ts";

export { failTool, ToolFailure } from "./toolFailure.ts";

/**
 * Where a thread read gets its data: this node's projections, or a linked node's RPCs
 * (`linkedNodeReads.ts`). The readers below only need these.
 */
export type ThreadReadSource = Pick<
  ProjectionSnapshotQueryShape,
  "getThreadShellById" | "getThreadWindow" | "getThreadHistoryPage" | "getThreadMessageById"
>;

/** Decides whether the caller may see a thread; hidden threads read as not found. */
export type ThreadVisibility = (thread: OrchestrationThreadShell) => boolean;

export const allThreadsVisible: ThreadVisibility = () => true;

export const clampLimit = (value: number | undefined, fallback: number, max: number): number =>
  Math.min(value ?? fallback, max);

// ── List cursors ──────────────────────────────────────────────────────
//
// Opaque `acp1.<base64url json>` cursors over the stable
// `(createdAt, id)` ascending ordering of the shell snapshot.

interface ListCursorOrder {
  readonly createdAt: string;
  readonly id: string;
}

type ListCursorKind = "projects" | "threads";

const LIST_CURSOR_PREFIX = "acp1.";

const encodeListCursor = (kind: ListCursorKind, after: ListCursorOrder): string =>
  `${LIST_CURSOR_PREFIX}${Buffer.from(JSON.stringify({ v: 1, kind, after }), "utf8").toString("base64url")}`;

const decodeListCursor = (kind: ListCursorKind, cursor: string): ListCursorOrder | null => {
  if (!cursor.startsWith(LIST_CURSOR_PREFIX)) return null;
  try {
    const decoded: unknown = JSON.parse(
      Buffer.from(cursor.slice(LIST_CURSOR_PREFIX.length), "base64url").toString("utf8"),
    );
    if (typeof decoded !== "object" || decoded === null) return null;
    const record = decoded as Record<string, unknown>;
    const after = record.after as Record<string, unknown> | undefined;
    if (
      record.v !== 1 ||
      record.kind !== kind ||
      typeof after?.createdAt !== "string" ||
      typeof after?.id !== "string"
    ) {
      return null;
    }
    return { createdAt: after.createdAt, id: after.id };
  } catch {
    return null;
  }
};

const compareOrder = (a: ListCursorOrder, b: ListCursorOrder): number =>
  a.createdAt < b.createdAt
    ? -1
    : a.createdAt > b.createdAt
      ? 1
      : a.id < b.id
        ? -1
        : a.id > b.id
          ? 1
          : 0;

interface ListPage<T> {
  readonly items: ReadonlyArray<T>;
  readonly nextCursor: string | null;
}

export const paginate = <T>(input: {
  readonly kind: ListCursorKind;
  readonly rows: ReadonlyArray<T>;
  readonly order: (row: T) => ListCursorOrder;
  readonly limit: number;
  readonly cursor: string | undefined;
}): ListPage<T> | null => {
  let after: ListCursorOrder | null = null;
  if (input.cursor !== undefined) {
    after = decodeListCursor(input.kind, input.cursor);
    if (after === null) return null;
  }
  const sorted = input.rows.toSorted((a, b) => compareOrder(input.order(a), input.order(b)));
  const startFrom = after;
  const filtered =
    startFrom === null
      ? sorted
      : sorted.filter((row) => compareOrder(input.order(row), startFrom) > 0);
  const items = filtered.slice(0, input.limit);
  const last = items.at(-1);
  const nextCursor =
    filtered.length > input.limit && last !== undefined
      ? encodeListCursor(input.kind, input.order(last))
      : null;
  return { items, nextCursor };
};

/**
 * Thread keys read per keyset batch of an unscoped listing: one page and its look-ahead row at
 * least, more so hidden threads rarely cost another round.
 */
const THREAD_KEY_BATCH_MIN = 100;

/**
 * The live threads after `after` in `(createdAt, id)` order that `keep` accepts, up to `want`
 * of them, without the temporary chats: those are no other agent's business. Reads thread keys in keyset batches and summaries of those threads only, never the
 * whole shell, so paging through every thread costs one bounded read per page.
 */
const collectThreadsInOrder = (
  projections: ProjectionSnapshotQueryShape,
  input: {
    readonly after: ListCursorOrder | null;
    readonly includeArchived: boolean;
    readonly want: number;
    readonly keep: (thread: OrchestrationThreadShell) => boolean;
  },
) =>
  Effect.gen(function* () {
    const batch = Math.max(input.want, THREAD_KEY_BATCH_MIN);
    const rows: OrchestrationThreadShell[] = [];
    let after =
      input.after === null ? null : { createdAt: input.after.createdAt, threadId: input.after.id };
    while (rows.length < input.want) {
      const keys = yield* readThreadKeyPage(projections, {
        after,
        includeArchived: input.includeArchived,
        limit: batch,
      });
      if (keys.length === 0) break;
      const scoped = yield* readScopedShellSnapshot(projections, {
        threadIds: keys.map((key) => key.threadId),
      });
      const byId = new Map(scoped.threads.map((thread) => [thread.id, thread] as const));
      for (const key of keys) {
        const thread = byId.get(key.threadId);
        // Deleted or archived since its key was read: skipped like the shell would.
        if (thread === undefined || thread.temporary !== undefined || !input.keep(thread)) continue;
        if (!input.includeArchived && thread.archivedAt !== null) continue;
        rows.push(thread);
        if (rows.length >= input.want) break;
      }
      if (keys.length < batch) break;
      after = keys.at(-1)!;
    }
    return rows;
  });

// ── Result mapping ────────────────────────────────────────────────────

export { toThreadSummary } from "./threadTranscript.ts";

// Bound both arbitrary activity payloads and the aggregate response. Never stringify
// an unbounded payload first, and never return raw connection/session credentials.
export function sanitizeInspection(
  value: unknown,
  budget = { chars: 120_000, nodes: 5000 },
  depth = 0,
): unknown {
  if (budget.chars <= 0 || --budget.nodes <= 0 || depth > 12) return "[truncated]";
  if (typeof value === "string") {
    const text = redactDiagnosticText(
      String(redactAgentControlSecrets(value.slice(0, Math.min(12_000, budget.chars)))),
    );
    budget.chars -= text.length;
    return text.length < value.length ? `${text} [truncated or redacted]` : text;
  }
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value))
    return value.slice(0, 100).map((item) => sanitizeInspection(item, budget, depth + 1));
  return Object.fromEntries(
    Object.entries(value)
      .slice(0, 100)
      .map(([key, item]) => [
        key,
        /^(?:authorization|headers|env|environment|credential|password|secret|accessToken|refreshToken|cookie|proof|ticket)$/i.test(
          key,
        )
          ? "[redacted]"
          : sanitizeInspection(item, budget, depth + 1),
      ]),
  );
}

// ── Reads ─────────────────────────────────────────────────────────────

/** Resolve a thread the caller may see, failing identically for hidden and missing threads. */
export const findVisibleThread = (
  projections: Pick<ThreadReadSource, "getThreadShellById">,
  threadId: OrchestrationThreadShell["id"],
  visible: ThreadVisibility,
) =>
  projections.getThreadShellById(threadId).pipe(
    Effect.mapError(() => new ToolFailure("Thread read failed.")),
    Effect.flatMap((shell) =>
      Option.isSome(shell) && visible(shell.value)
        ? Effect.succeed(shell.value)
        : failTool("Thread not found."),
    ),
  );

export const listThreadsPage = (
  projections: ProjectionSnapshotQueryShape,
  input: AgentControlMcpListThreadsInput,
  visible: ThreadVisibility = allThreadsVisible,
) =>
  Effect.gen(function* () {
    const limit = clampLimit(
      input.limit,
      AGENT_CONTROL_MCP_LIST_LIMIT_DEFAULT,
      AGENT_CONTROL_MCP_LIST_LIMIT_MAX,
    );
    // An unscoped listing pages over every live thread: keyset reads of one page (plus its
    // look-ahead row), never the whole shell per page.
    if (input.projectId === undefined) {
      let after: ListCursorOrder | null = null;
      if (input.cursor !== undefined) {
        after = decodeListCursor("threads", input.cursor);
        if (after === null) return yield* failTool("Invalid cursor.");
      }
      const rows = yield* collectThreadsInOrder(projections, {
        after,
        includeArchived: input.includeArchived === true,
        want: limit + 1,
        keep: visible,
      }).pipe(Effect.mapError(() => new ToolFailure("Thread list read failed.")));
      const items = rows.slice(0, limit);
      const last = items.at(-1);
      return Schema.encodeSync(AgentControlMcpListThreadsResult)({
        threads: items.map(toThreadSummary),
        nextCursor:
          rows.length > limit && last !== undefined
            ? encodeListCursor("threads", { createdAt: last.createdAt, id: last.id })
            : null,
      });
    }
    // A project-scoped listing reads that project's summaries only.
    const snapshot = yield* readScopedShellSnapshot(projections, {
      projectIds: [input.projectId],
    }).pipe(Effect.mapError(() => new ToolFailure("Thread list read failed.")));
    return yield* threadsPage(snapshot.threads, input, visible);
  });

/**
 * One page of `threads` (a project's, or a linked node's whole shell) as `ryco_list_threads`
 * answers it: the caller's visible ones of the project asked for, archived ones only when asked.
 */
export const threadsPage = (
  threads: ReadonlyArray<OrchestrationThreadShell>,
  input: AgentControlMcpListThreadsInput,
  visible: ThreadVisibility = allThreadsVisible,
) =>
  Effect.gen(function* () {
    const rows = threads.filter(
      (thread) =>
        visible(thread) &&
        thread.temporary === undefined &&
        (input.projectId === undefined || thread.projectId === input.projectId) &&
        (input.includeArchived === true || thread.archivedAt === null),
    );
    const page = paginate({
      kind: "threads",
      rows,
      order: (thread) => ({ createdAt: thread.createdAt, id: thread.id }),
      limit: clampLimit(
        input.limit,
        AGENT_CONTROL_MCP_LIST_LIMIT_DEFAULT,
        AGENT_CONTROL_MCP_LIST_LIMIT_MAX,
      ),
      cursor: input.cursor,
    });
    if (page === null) return yield* failTool("Invalid cursor.");
    return Schema.encodeSync(AgentControlMcpListThreadsResult)({
      threads: page.items.map(toThreadSummary),
      nextCursor: page.nextCursor,
    });
  });

/** One page of `projects` as `ryco_list_projects` answers it (this node's or a linked node's). */
export const projectsPage = (
  projects: ReadonlyArray<OrchestrationProjectShell>,
  input: AgentControlMcpListProjectsInput,
) =>
  Effect.gen(function* () {
    const page = paginate({
      kind: "projects",
      rows: projects,
      order: (project) => ({ createdAt: project.createdAt, id: project.id }),
      limit: clampLimit(
        input.limit,
        AGENT_CONTROL_MCP_LIST_LIMIT_DEFAULT,
        AGENT_CONTROL_MCP_LIST_LIMIT_MAX,
      ),
      cursor: input.cursor,
    });
    if (page === null) return yield* failTool("Invalid cursor.");
    return Schema.encodeSync(AgentControlMcpListProjectsResult)({
      projects: page.items.map((project) => ({
        projectId: project.id,
        kind: projectKindOf(project),
        title: project.title,
        createdAt: project.createdAt,
        updatedAt: project.updatedAt,
      })),
      nextCursor: page.nextCursor,
    });
  });

/** The next slice of one long message, bound to the version the reader started from. */
const readMessageContinuation = (
  projections: ThreadReadSource,
  shell: OrchestrationThreadShell,
  continuation: AgentControlMcpMessageContinuation,
) =>
  Effect.gen(function* () {
    const getThreadMessageById = projections.getThreadMessageById;
    if (getThreadMessageById === undefined) {
      return yield* failTool("Thread history is unavailable.");
    }
    const found = yield* getThreadMessageById({
      threadId: shell.id,
      messageId: MessageId.make(continuation.messageId),
    }).pipe(Effect.mapError(() => new ToolFailure("Thread read failed.")));
    if (Option.isNone(found)) return yield* failTool("Message not found.");
    const slice = (yield* loadMessagePages).continueMessage(
      found.value,
      continuation,
      MESSAGE_PAGE_LIMITS,
    );
    if ("failure" in slice) return yield* failTool(slice.failure);
    return Schema.encodeSync(AgentControlMcpReadThreadResult)({
      thread: toThreadSummary(shell),
      messages: [slice.message],
      hasMoreBefore: false,
      nextCursor: null,
    });
  });

/**
 * One page of a thread's messages, oldest first: the newest `limit` of them, or those before
 * `cursor`. The caller has checked that its reader may see the thread.
 */
export const readThreadMessages = (
  projections: Pick<ThreadReadSource, "getThreadWindow" | "getThreadHistoryPage">,
  input: {
    readonly threadId: OrchestrationThreadShell["id"];
    readonly limit: number;
    readonly cursor: string | undefined;
  },
) =>
  Effect.gen(function* () {
    const getThreadWindow = projections.getThreadWindow;
    const getThreadHistoryPage = projections.getThreadHistoryPage;
    if (getThreadWindow === undefined || getThreadHistoryPage === undefined) {
      return yield* failTool("Thread history is unavailable.");
    }

    const mapHistoryError = (error: { readonly _tag: string; readonly reason?: string }) =>
      error._tag === "OrchestrationThreadHistoryError"
        ? error.reason === "thread-not-found"
          ? new ToolFailure("Thread not found.")
          : new ToolFailure("Invalid or stale cursor.")
        : new ToolFailure("Thread read failed.");

    let messages: ReadonlyArray<OrchestrationMessage>;
    let pageInfo: OrchestrationThreadHistoryPageInfo;
    let followUpQueue: ThreadFollowUpQueue | undefined;
    if (input.cursor === undefined) {
      const window = yield* getThreadWindow({
        threadId: input.threadId,
        limits: { messages: input.limit, proposedPlans: 1, activities: 1, checkpoints: 1 },
      }).pipe(Effect.mapError(mapHistoryError));
      messages = window.thread.messages;
      pageInfo = window.history.messages;
      followUpQueue = window.thread.followUpQueue;
    } else {
      const cursor = Schema.decodeUnknownOption(OrchestrationThreadHistoryCursor)(input.cursor);
      if (Option.isNone(cursor)) return yield* failTool("Invalid or stale cursor.");
      const historyPage = yield* getThreadHistoryPage({
        threadId: input.threadId,
        collection: "messages",
        mode: { kind: "before", cursor: cursor.value },
        limit: input.limit,
      }).pipe(Effect.mapError(mapHistoryError));
      if (historyPage.collection !== "messages") {
        return yield* failTool("Thread read failed.");
      }
      messages = historyPage.items;
      pageInfo = historyPage.page;
    }
    return { messages, pageInfo, followUpQueue };
  });

export const readThreadPage = (
  projections: ThreadReadSource,
  input: AgentControlMcpReadThreadInput,
  visible: ThreadVisibility = allThreadsVisible,
) =>
  Effect.gen(function* () {
    const limit = readThreadMessageLimit(input.messageLimit);
    const shell = yield* findVisibleThread(projections, input.threadId, visible);
    if (input.message !== undefined) {
      if (input.cursor !== undefined) {
        return yield* failTool("Pass either cursor or message, not both.");
      }
      return yield* readMessageContinuation(projections, shell, input.message);
    }

    const page = yield* readThreadMessages(projections, {
      threadId: input.threadId,
      limit,
      cursor: input.cursor,
    });
    return yield* toReadThreadResult({ shell, ...page });
  });

const WAIT_THREADS_TIMEOUT_MS_DEFAULT = 30_000;
const WAIT_THREADS_TIMEOUT_MS_MAX = 45_000;

export const threadSettled = (thread: OrchestrationThreadShell): boolean =>
  thread.hasPendingApprovals ||
  thread.hasPendingUserInput ||
  (thread.session?.status !== "running" &&
    thread.session?.status !== "starting" &&
    !thread.backgroundLiveness &&
    thread.latestTurn?.state !== "running");

/** What can end a thread wait before its next safety-net re-check. */
export interface ThreadWaitWake {
  /**
   * The node's live orchestration events: a waited thread settling wakes the wait at once.
   * Absent for a linked node's threads, which are re-read every `recheckMs` instead.
   */
  readonly domainEvents?: Pick<OrchestrationEngineShape, "subscribeDomainEvents">;
  /** More change feeds that can end the wait (the external integration's grant changes). */
  readonly extra?: ReadonlyArray<WaitWakeSource>;
  /** How often the threads are re-read without a wake; the wait's default otherwise. */
  readonly recheckMs?: number;
}

/**
 * Wait until any of the threads is `settled`, or gone from the caller's sight. The wait wakes on
 * the threads' orchestration events that can settle them (and on `wake.extra`),
 * and re-checks at least every 5 seconds otherwise. `access` runs before every
 * check and yields the caller's current visibility, so a revoked grant or
 * disabled policy ends the wait instead of leaking later state.
 */
export const waitForThreads = <E>(
  projections: Pick<ThreadReadSource, "getThreadShellById">,
  input: {
    readonly ids: ReadonlyArray<OrchestrationThreadShell["id"]>;
    readonly timeoutMs: number;
    readonly settled: (thread: OrchestrationThreadShell) => boolean;
  },
  access: Effect.Effect<ThreadVisibility, E>,
  wake: ThreadWaitWake,
) =>
  waitUntil({
    sources: [
      ...(wake.domainEvents === undefined
        ? []
        : [threadWakeSource(wake.domainEvents, input.ids, isThreadWaitWakeEvent)]),
      ...(wake.extra ?? []),
    ],
    timeoutMs: input.timeoutMs,
    ...(wake.recheckMs === undefined ? {} : { recheckMs: wake.recheckMs }),
    check: Effect.gen(function* () {
      const visible = yield* access;
      const states = yield* Effect.forEach(input.ids, (id) => projections.getThreadShellById(id), {
        concurrency: 4,
      });
      const done = states.some(
        (state) => Option.isNone(state) || !visible(state.value) || input.settled(state.value),
      );
      return { done, value: visible };
    }),
  }).pipe(Effect.map(({ value: visible, timedOut }) => ({ visible, timedOut })));

/** Wait until any requested thread settles or needs attention, then read what each said last. */
export const waitThreads = <E>(
  projections: ThreadReadSource,
  input: typeof AgentControlWaitThreadsInput.Type,
  access: Effect.Effect<ThreadVisibility, E>,
  wake: ThreadWaitWake,
) =>
  Effect.gen(function* () {
    const ids = [...new Set(input.threadIds)];
    const { visible, timedOut } = yield* waitForThreads(
      projections,
      {
        ids,
        timeoutMs: Math.min(
          input.timeoutMs ?? WAIT_THREADS_TIMEOUT_MS_DEFAULT,
          WAIT_THREADS_TIMEOUT_MS_MAX,
        ),
        settled: threadSettled,
      },
      access,
      wake,
    );
    const messageLimit = input.messageLimit ?? AGENT_CONTROL_WAIT_THREADS_MESSAGE_LIMIT_MAX;
    const threads = yield* Effect.forEach(
      ids,
      (threadId) =>
        // A thread window holds at least one message, so "none" reads one and leaves it out;
        // hasMoreBefore then says whether ryco_read_thread has anything to show.
        readThreadPage(
          projections,
          { threadId, messageLimit: Math.max(1, messageLimit) },
          visible,
        ).pipe(
          Effect.map((result) =>
            messageLimit > 0
              ? result
              : {
                  ...result,
                  messages: [],
                  hasMoreBefore: result.hasMoreBefore || result.messages.length > 0,
                  nextCursor: null,
                },
          ),
          Effect.match({
            onFailure: (failure) => ({
              threadId,
              error: [{ type: "text" as const, text: failure.reason }],
            }),
            onSuccess: (result) => ({ threadId, result }),
          }),
        ),
      { concurrency: 4 },
    );
    return { timedOut, threads };
  });

export interface InspectThreadDeps {
  readonly projections: ThreadReadSource;
  readonly terminals?: TerminalManagerShape;
}

export const inspectThread = (
  deps: InspectThreadDeps,
  input: typeof AgentControlInspectThreadInput.Type,
  visible: ThreadVisibility = allThreadsVisible,
) =>
  Effect.gen(function* () {
    const thread = yield* findVisibleThread(deps.projections, input.threadId, visible);
    if (input.section === "info")
      return {
        threadId: thread.id,
        projectId: thread.projectId,
        title: thread.title,
        modelSelection: thread.modelSelection,
        runtimeMode: thread.runtimeMode,
        interactionMode: thread.interactionMode,
        tokenMode: thread.tokenMode,
        envMode: thread.worktreeId ? "worktree" : "local",
        worktreeId: thread.worktreeId,
        branch: thread.branch,
        latestTurn: thread.latestTurn,
        goal: thread.goal,
        status: thread.session?.status ?? "idle",
        hasPendingApprovals: thread.hasPendingApprovals,
        hasPendingUserInput: thread.hasPendingUserInput,
        backgroundLiveness: thread.backgroundLiveness,
        archivedAt: thread.archivedAt,
        updatedAt: thread.updatedAt,
      };
    if (input.section === "terminals") {
      if (!deps.terminals) return yield* failTool("Terminal inspection unavailable.");
      return yield* inspectThreadTerminals(deps.terminals, input.threadId);
    }
    const collection =
      input.section === "plans"
        ? "proposedPlans"
        : input.section === "review"
          ? "checkpoints"
          : "activities";
    const limit = input.limit ?? 50;
    if (!deps.projections.getThreadWindow || !deps.projections.getThreadHistoryPage)
      return yield* failTool("History unavailable.");
    const page = input.cursor
      ? yield* deps.projections.getThreadHistoryPage({
          threadId: input.threadId,
          collection,
          mode: { kind: "before", cursor: input.cursor },
          limit,
        })
      : yield* deps.projections
          .getThreadWindow({
            threadId: input.threadId,
            limits: {
              messages: 1,
              proposedPlans: collection === "proposedPlans" ? limit : 1,
              checkpoints: collection === "checkpoints" ? limit : 1,
              activities: collection === "activities" ? limit : 1,
            },
          })
          .pipe(
            Effect.map((window) => ({
              collection,
              items: window.thread[collection],
              page: window.history[collection],
            })),
          );
    const items =
      input.section === "agents"
        ? deriveThreadSubagents(
            // The selected collection is always activities for agent inspection.
            Schema.decodeUnknownSync(Schema.Array(OrchestrationThreadActivity))(page.items),
            {
              sessionLive: thread.session?.status === "running",
              parentTurnState: thread.latestTurn?.state ?? null,
            },
          )
        : page.items;
    return {
      section: input.section,
      items,
      hasMoreBefore: page.page.hasMoreBefore,
      nextCursor: page.page.hasMoreBefore ? page.page.oldestCursor : null,
      partial: page.page.hasMoreBefore || input.cursor !== undefined,
    };
  });

export const readThreadDiff = (
  deps: {
    readonly projections: ProjectionSnapshotQueryShape;
    readonly diffs?: CheckpointDiffQueryShape;
  },
  input: typeof AgentControlReadDiffInput.Type,
  visible: ThreadVisibility = allThreadsVisible,
) =>
  Effect.gen(function* () {
    if (!deps.diffs) return yield* failTool("Review service unavailable.");
    yield* findVisibleThread(deps.projections, input.threadId, visible);
    return yield* deps.diffs.getFullThreadDiff(input);
  });

export const readThreadFile = (
  deps: {
    readonly projections: ProjectionSnapshotQueryShape;
    readonly files?: WorkspaceFileSystemShape;
    readonly workspaceAccess?: WorkspaceAccessPolicyShape;
  },
  input: { readonly threadId: OrchestrationThreadShell["id"]; readonly relativePath: string },
  visible: ThreadVisibility = allThreadsVisible,
) =>
  Effect.gen(function* () {
    if (!deps.files || !deps.workspaceAccess) return yield* failTool("File service unavailable.");
    const thread = yield* findVisibleThread(deps.projections, input.threadId, visible);
    const project = yield* deps.projections.getProjectShellById(thread.projectId);
    if (Option.isNone(project)) return yield* failTool("Project not found.");
    const cwd = yield* deps.workspaceAccess.assertExistingPath({
      path: thread.worktreePath ?? project.value.workspaceRoot,
      operation: "Agent Control file read",
    });
    return yield* deps.files.readFile({ cwd, relativePath: input.relativePath });
  });

/** Project preferences and revision. Workspace paths and credentials are omitted. */
export const toProjectPreferences = (project: OrchestrationProjectShell) => ({
  projectId: project.id,
  title: project.title,
  updatedAt: project.updatedAt,
  customSystemPrompt: project.customSystemPrompt,
  scripts: project.scripts,
  preferredRemoteName: project.preferredRemoteName,
});
