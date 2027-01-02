/**
 * ProjectionSnapshotQuery - Read-model snapshot query service interface.
 *
 * Exposes the current orchestration projection snapshot for read-only API
 * access.
 *
 * @module ProjectionSnapshotQuery
 */
import type {
  CheckpointRevertActivityPayload,
  OrchestrationArchivedThreadStub,
  EventId,
  MessageId,
  OrchestrationCheckpointSummary,
  OrchestrationEvent,
  OrchestrationMessage,
  OrchestrationProject,
  OrchestrationProposedPlan,
  OrchestrationProjectShell,
  OrchestrationReadModel,
  OrchestrationShellSnapshot,
  OrchestrationShellStreamEvent,
  OrchestrationThread,
  OrchestrationSearchThreadMessagesInput,
  OrchestrationThreadMessageSearchResult,
  OrchestrationGetThreadHistoryPageInput,
  OrchestrationGetThreadWindowInput,
  OrchestrationThreadHistoryError,
  OrchestrationThreadHistoryPage,
  OrchestrationThreadActivity,
  OrchestrationThreadShell,
  OrchestrationThreadWindowSnapshot,
  OrchestrationWorktreeShell,
  ProjectId,
  ThreadGoal,
  ThreadId,
  TurnId,
  WorktreeId,
} from "@ryco/contracts";
import { Context, Effect } from "effect";
import type { Option } from "effect";

import type { ThreadRun, ThreadRunInput } from "../../persistence/exactThreadRun.ts";
import type { ProjectionRepositoryError } from "../../persistence/Errors.ts";

/**
 * A shell snapshot for subscribers that take archived threads as stubs
 * (`archivedThreads: "stub"`): `threads` holds every unarchived thread and
 * `archivedThreadStubs` every archived one.
 */
export type ProjectionStubbedShellSnapshot = OrchestrationShellSnapshot & {
  readonly archivedThreadStubs: ReadonlyArray<OrchestrationArchivedThreadStub>;
};

/** The stub an archived shell is listed as; see `OrchestrationArchivedThreadStub`. */
export const toArchivedThreadStub = (
  thread: OrchestrationThreadShell & { readonly archivedAt: string },
): OrchestrationArchivedThreadStub => ({
  id: thread.id,
  projectId: thread.projectId,
  title: thread.title,
  branch: thread.branch,
  worktreePath: thread.worktreePath,
  worktreeId: thread.worktreeId ?? null,
  createdAt: thread.createdAt,
  updatedAt: thread.updatedAt,
  archivedAt: thread.archivedAt,
  latestUserMessageAt: thread.latestUserMessageAt,
  lineage: thread.lineage ?? null,
  ...(thread.workGroup ? { workGroup: thread.workGroup } : {}),
  ...(thread.temporary ? { temporary: thread.temporary } : {}),
  ...(thread.withBot ? { withBot: thread.withBot } : {}),
});

/** Splits a full shell snapshot into the stubbed form; the fallback for test doubles. */
export const stubArchivedThreads = (
  snapshot: OrchestrationShellSnapshot,
): ProjectionStubbedShellSnapshot => {
  const threads: Array<OrchestrationThreadShell> = [];
  const archivedThreadStubs: Array<OrchestrationArchivedThreadStub> = [];
  for (const thread of snapshot.threads) {
    if (thread.archivedAt === null) threads.push(thread);
    else
      archivedThreadStubs.push(toArchivedThreadStub({ ...thread, archivedAt: thread.archivedAt }));
  }
  return { ...snapshot, threads, archivedThreadStubs };
};

export interface ProjectionSnapshotCounts {
  readonly projectCount: number;
  readonly threadCount: number;
}

export interface ProjectionSnapshotSequence {
  readonly snapshotSequence: number;
}

export interface ProjectionProjectWorkspaceRows {
  readonly worktrees: ReadonlyArray<OrchestrationWorktreeShell>;
  readonly threads: ReadonlyArray<
    Pick<OrchestrationThreadShell, "id" | "projectId" | "branch" | "worktreePath" | "worktreeId">
  >;
}

/**
 * Where every live project, workspace and thread lives on disk: the shell snapshot's projects
 * and workspaces, and a five-column placement of each live thread. For server code that checks
 * paths or ids against current workspaces, it costs three plain reads instead of a whole shell
 * snapshot (thread summaries, sessions, latest turns, priorities).
 */
export interface ProjectionWorkspacePlacement {
  readonly projects: ReadonlyArray<OrchestrationProjectShell>;
  /** Workspaces of live projects, archived ones included, as in the shell snapshot. */
  readonly worktrees: ReadonlyArray<OrchestrationWorktreeShell>;
  readonly threads: ProjectionProjectWorkspaceRows["threads"];
}

/** The same placement derived from a shell snapshot, for callers given a narrow test double. */
export function workspacePlacementOf(
  snapshot: OrchestrationShellSnapshot,
): ProjectionWorkspacePlacement {
  return {
    projects: snapshot.projects,
    worktrees: snapshot.worktrees ?? [],
    threads: snapshot.threads.map((thread) => ({
      id: thread.id,
      projectId: thread.projectId,
      branch: thread.branch,
      worktreePath: thread.worktreePath,
      worktreeId: thread.worktreeId ?? null,
    })),
  };
}

export interface ProjectionPendingGoalSyncThreads {
  readonly snapshotSequence: number;
  readonly threads: ReadonlyArray<{ readonly threadId: ThreadId; readonly goal: ThreadGoal }>;
}

/** The same answer derived from a shell snapshot, for callers given a narrow test double. */
export function pendingGoalSyncThreadsOf(
  snapshot: OrchestrationShellSnapshot,
): ProjectionPendingGoalSyncThreads {
  return {
    snapshotSequence: snapshot.snapshotSequence,
    threads: snapshot.threads.flatMap((thread) =>
      thread.goal?.synchronization?.state === "pending"
        ? [{ threadId: thread.id, goal: thread.goal }]
        : [],
    ),
  };
}

/**
 * Narrows a shell snapshot. `projectIds` keeps those live projects, their workspaces and their
 * live threads; `threadIds` keeps those live threads (and their projects and workspaces); both
 * together keep their intersection. Sequence and `updatedAt` stay those of the whole shell.
 */
export interface ProjectionShellScope {
  readonly projectIds?: ReadonlyArray<ProjectId>;
  readonly threadIds?: ReadonlyArray<ThreadId>;
}

/** A live thread's position in the shell's `(createdAt, id)` ascending order. */
export interface ProjectionThreadOrderKey {
  readonly createdAt: string;
  readonly threadId: ThreadId;
}

/** One keyset page of live threads in shell order, strictly after `after`. */
export interface ProjectionThreadKeyPageInput {
  readonly after: { readonly createdAt: string; readonly threadId: string } | null;
  readonly includeArchived: boolean;
  readonly limit: number;
}

const compareThreadOrder = (
  left: { readonly createdAt: string; readonly threadId: string },
  right: { readonly createdAt: string; readonly threadId: string },
): number =>
  left.createdAt < right.createdAt
    ? -1
    : left.createdAt > right.createdAt
      ? 1
      : left.threadId < right.threadId
        ? -1
        : left.threadId > right.threadId
          ? 1
          : 0;

/** The key page derived from a whole snapshot, for callers given a narrow test double. */
export function threadKeyPageOf(
  snapshot: OrchestrationShellSnapshot,
  input: ProjectionThreadKeyPageInput,
): ReadonlyArray<ProjectionThreadOrderKey> {
  const after = input.after;
  return snapshot.threads
    .filter((thread) => input.includeArchived || thread.archivedAt === null)
    .map((thread) => ({ createdAt: thread.createdAt, threadId: thread.id }))
    .filter((key) => after === null || compareThreadOrder(key, after) > 0)
    .toSorted(compareThreadOrder)
    .slice(0, input.limit);
}

/** The scoped snapshot derived from a whole one, for callers given a narrow test double. */
export function scopeShellSnapshot(
  snapshot: OrchestrationShellSnapshot,
  scope: ProjectionShellScope,
): OrchestrationShellSnapshot {
  const projectIds = scope.projectIds === undefined ? undefined : new Set<string>(scope.projectIds);
  const threadIds = scope.threadIds === undefined ? undefined : new Set<string>(scope.threadIds);
  const threads = snapshot.threads.filter(
    (thread) =>
      (projectIds === undefined || projectIds.has(thread.projectId)) &&
      (threadIds === undefined || threadIds.has(thread.id)),
  );
  const projectsInScope =
    projectIds ??
    (threadIds === undefined ? undefined : new Set<string>(threads.map((t) => t.projectId)));
  const inScope = (projectId: string) =>
    projectsInScope === undefined || projectsInScope.has(projectId);
  return {
    ...snapshot,
    projects: snapshot.projects.filter((project) => inScope(project.id)),
    worktrees: (snapshot.worktrees ?? []).filter((worktree) => inScope(worktree.projectId)),
    threads,
  };
}

/**
 * A checkpoint without its changed-file list. The list can be megabytes of JSON on a large
 * checkpoint, and no reader of the checkpoint context needs it.
 */
export type ProjectionThreadCheckpointHead = Omit<OrchestrationCheckpointSummary, "files">;

export interface ProjectionThreadCheckpointContext {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
  readonly workspaceRoot: string;
  readonly worktreePath: string | null;
  readonly checkpoints: ReadonlyArray<ProjectionThreadCheckpointHead>;
}

/**
 * ProjectionSnapshotQueryShape - Service API for read-model snapshots.
 */
export interface ThreadHistoryRepairContextInput {
  readonly threadId: ThreadId;
  readonly turnIds: ReadonlyArray<string>;
  readonly messageIds: ReadonlyArray<string>;
  readonly activityIds: ReadonlyArray<string>;
  /** Also key activities without a turn (a recovered activity has none). */
  readonly includeTurnlessActivities: boolean;
}

/** An activity's identity for history dedupe: `providerItemId` is its payload's, when a string. */
export interface ThreadHistoryActivityKey {
  readonly id: string;
  readonly turnId: TurnId | null;
  readonly kind: string;
  readonly providerItemId: string | null;
}

export interface ThreadHistoryRepairContext {
  readonly messages: ReadonlyArray<OrchestrationMessage>;
  readonly activityKeys: ReadonlyArray<ThreadHistoryActivityKey>;
  readonly requestActivities: ReadonlyArray<OrchestrationThreadActivity>;
}

/** Limits a user message count to the messages recorded by an instant. */
export interface ThreadUserMessageCountBound {
  /** Counts only messages created at or before this instant; one created at it counts. */
  readonly createdAtOrBefore: string;
  /** Leaves this message out, e.g. the turn start's own. */
  readonly excludingMessageId?: MessageId;
}

/**
 * What changed in the shell after a sequence, as the shell stream sends it: the current row of
 * every project, workspace and thread an event named since then, and the removal of each one
 * gone, ascending by the sequence of the last event that named it.
 */
export interface ShellChangesSince {
  /** The shell's sequence: every change up to it is in `items`, later ones are not. */
  readonly snapshotSequence: number;
  readonly items: ReadonlyArray<OrchestrationShellStreamEvent>;
  /** Threads in `items` (upserted or removed). */
  readonly threadCount: number;
  /** Unarchived threads in the shell, which a snapshot sends in full. */
  readonly liveThreadCount: number;
}

export interface ProjectionSnapshotQueryShape {
  /**
   * Read the lightweight command snapshot used to bootstrap the in-memory
   * orchestration engine without hydrating message/activity/checkpoint bodies.
   */
  readonly getCommandReadModel: () => Effect.Effect<
    OrchestrationReadModel,
    ProjectionRepositoryError
  >;

  /**
   * Read the latest orchestration projection snapshot.
   *
   * Rehydrates from projection tables and derives snapshot sequence from
   * projector cursor state.
   */
  readonly getSnapshot: () => Effect.Effect<OrchestrationReadModel, ProjectionRepositoryError>;

  /**
   * The shell snapshot narrowed to some projects or threads (see {@link ProjectionShellScope}),
   * for server code that needs thread summaries of a few threads only. Optional for test
   * doubles; read it through {@link readScopedShellSnapshot}.
   */
  readonly getScopedShellSnapshot?: (
    scope: ProjectionShellScope,
  ) => Effect.Effect<OrchestrationShellSnapshot, ProjectionRepositoryError>;

  /**
   * Read the latest orchestration shell snapshot.
   *
   * Returns only projects and thread shell summaries so clients can bootstrap
   * lightweight navigation state without hydrating every thread body.
   */
  readonly getShellSnapshot: () => Effect.Effect<
    OrchestrationShellSnapshot,
    ProjectionRepositoryError
  >;

  /**
   * The shell snapshot with archived threads as stubs, for shell subscribers that asked for
   * them: the same sequence and `updatedAt` as {@link getShellSnapshot}, without reading the
   * sessions and latest turns of archived threads. Concurrent callers share builds. Optional
   * for test doubles; read it through {@link readStubbedShellSnapshot}.
   */
  readonly getStubbedShellSnapshot?: () => Effect.Effect<
    ProjectionStubbedShellSnapshot,
    ProjectionRepositoryError
  >;

  /**
   * Live projects, as the shell snapshot lists them, from the project table alone. Absent only
   * in narrow test doubles: read through {@link readProjectShells}.
   */
  readonly listProjectShells?: () => Effect.Effect<
    ReadonlyArray<OrchestrationProjectShell>,
    ProjectionRepositoryError
  >;

  /**
   * Live projects, their workspaces and where each live thread works, read in one transaction.
   * Absent only in narrow test doubles: read through {@link readWorkspacePlacement}.
   */
  readonly getWorkspacePlacement?: () => Effect.Effect<
    ProjectionWorkspacePlacement,
    ProjectionRepositoryError
  >;

  /**
   * Live threads in the shell's `(createdAt, id)` order, one keyset page at a time, without
   * building a shell. Absent only in narrow test doubles: read through {@link readThreadKeyPage}.
   */
  readonly listThreadKeyPage?: (
    input: ProjectionThreadKeyPageInput,
  ) => Effect.Effect<ReadonlyArray<ProjectionThreadOrderKey>, ProjectionRepositoryError>;

  /**
   * Live threads whose goal synchronization still awaits its provider, with the projection
   * sequence they were read at. A narrow boot-time read instead of a whole shell snapshot.
   */
  readonly listPendingGoalSyncThreads?: () => Effect.Effect<
    ProjectionPendingGoalSyncThreads,
    ProjectionRepositoryError
  >;

  /**
   * Read the latest projection snapshot sequence without hydrating read-model
   * entities.
   */
  readonly getSnapshotSequence: () => Effect.Effect<
    ProjectionSnapshotSequence,
    ProjectionRepositoryError
  >;

  /**
   * Read aggregate projection counts without hydrating the full read model.
   */
  readonly getCounts: () => Effect.Effect<ProjectionSnapshotCounts, ProjectionRepositoryError>;

  /**
   * Read the active project for an exact workspace root match.
   */
  readonly getActiveProjectByWorkspaceRoot: (
    workspaceRoot: string,
  ) => Effect.Effect<Option.Option<OrchestrationProject>, ProjectionRepositoryError>;

  /**
   * Read a single active project shell row by id.
   */
  readonly getProjectShellById: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<OrchestrationProjectShell>, ProjectionRepositoryError>;

  /**
   * Read the earliest active thread for a project.
   */
  readonly getFirstActiveThreadIdByProjectId: (
    projectId: ProjectId,
  ) => Effect.Effect<Option.Option<ThreadId>, ProjectionRepositoryError>;

  /**
   * Read the checkpoint context needed to resolve a single thread diff.
   */
  readonly getThreadCheckpointContext: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<ProjectionThreadCheckpointContext>, ProjectionRepositoryError>;

  /**
   * Read a single active thread shell row by id.
   */
  readonly getThreadShellById: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, ProjectionRepositoryError>;

  /**
   * A thread's shell row from the node's shared thread list (`shellSnapshotCopy.ts`), for readers
   * that follow the event stream (shell subscriptions, push alerts): every reader of the same
   * change gets one shared read and the same row object. Absent in test doubles: read through
   * {@link readSharedThreadShell}.
   */
  readonly getSharedThreadShell?: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThreadShell>, ProjectionRepositoryError>;

  /**
   * Turns on the shared thread list and returns its feed. The orchestration engine calls it once
   * and hands it every committed event after `fromSequence`, ascending, before publishing it;
   * until then shells are built from the database. Absent in test doubles.
   */
  readonly trackShellChanges?: (
    fromSequence: number,
  ) => (events: ReadonlyArray<OrchestrationEvent>) => void;

  /**
   * The shell's changes after `sequence`, from the shared thread list's in-memory change index
   * (`shellSnapshotCopy.ts`): a resuming shell subscriber gets only those rows, however many
   * events happened since. None when the index does not reach back that far (the server started,
   * or a project was deleted or a workspace relocated, after it). Absent in test doubles.
   */
  readonly getShellChangesSince?: (
    sequence: number,
  ) => Effect.Effect<Option.Option<ShellChangesSince>, ProjectionRepositoryError>;

  /**
   * Read a single worktree shell row by id.
   */
  readonly getWorktreeShellById?: (
    worktreeId: WorktreeId,
  ) => Effect.Effect<Option.Option<OrchestrationWorktreeShell>, ProjectionRepositoryError>;

  /**
   * One project's workspaces (archived included) and the workspace placement of its live
   * threads: what worktree reconciliation needs, from two indexed reads instead of a whole
   * shell snapshot per project.
   */
  readonly getProjectWorkspaceRows?: (
    projectId: ProjectId,
  ) => Effect.Effect<ProjectionProjectWorkspaceRows, ProjectionRepositoryError>;

  /**
   * Read a single active thread detail snapshot by id.
   */
  readonly getThreadDetailById: (
    threadId: ThreadId,
  ) => Effect.Effect<Option.Option<OrchestrationThread>, ProjectionRepositoryError>;

  /** Bounded successful-turn context, excluding queued and live primary output. */
  readonly getCompletedSideQuestionContext?: (threadId: ThreadId) => Effect.Effect<
    {
      readonly messages: ReadonlyArray<{ readonly role: string; readonly text: string }>;
      readonly activities: ReadonlyArray<{ readonly kind: string; readonly summary: string }>;
    },
    ProjectionRepositoryError
  >;

  /** Read the newest bounded history window for one active thread. */
  readonly getThreadWindow?: (
    input: OrchestrationGetThreadWindowInput,
  ) => Effect.Effect<
    OrchestrationThreadWindowSnapshot,
    ProjectionRepositoryError | OrchestrationThreadHistoryError
  >;

  /** Read an older page or a page around a stable history anchor. */
  readonly getThreadHistoryPage?: (
    input: OrchestrationGetThreadHistoryPageInput,
  ) => Effect.Effect<
    OrchestrationThreadHistoryPage,
    ProjectionRepositoryError | OrchestrationThreadHistoryError
  >;

  /**
   * Read the whole text of one message of an active thread, for a client
   * showing a message a window or page sent as a preview. Optional so existing
   * test doubles stay valid; the RPC reports it unavailable.
   */
  readonly getMessageText?: (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  }) => Effect.Effect<Option.Option<{ readonly text: string }>, ProjectionRepositoryError>;

  /**
   * Read one stored activity payload of an active thread, with its encoded
   * size, for a client expanding a row the window sent as a preview.
   * Optional so existing test doubles stay valid; the RPC reports it
   * unavailable.
   */
  readonly getActivityPayload?: (input: {
    readonly threadId: ThreadId;
    readonly activityId: EventId;
  }) => Effect.Effect<
    Option.Option<{
      readonly kind: string;
      readonly payload: unknown;
      readonly payloadBytes: number;
    }>,
    ProjectionRepositoryError
  >;

  /**
   * Read only the file-path references carried by a thread's task activities
   * (workflow `runHandles.scriptPath` and task `outputFile`). Deliberately
   * narrow: the task-output RPC re-authorizes on every poll of a running
   * task, and that must not materialize the full thread detail each time.
   * Optional so existing test doubles stay valid; callers fall back to
   * `getThreadDetailById`.
   */
  readonly listThreadTaskPathRefs?: (threadId: ThreadId) => Effect.Effect<
    {
      readonly scriptPaths: ReadonlyArray<string>;
      readonly outputPaths: ReadonlyArray<string>;
    },
    ProjectionRepositoryError
  >;

  /**
   * The text of a thread's first user message and its latest ones, oldest first, without
   * hydrating the thread: what a regenerated title is named from. Optional so existing test
   * doubles stay valid; callers fall back to `getThreadDetailById`.
   */
  readonly getThreadTitleMessages?: (input: {
    readonly threadId: ThreadId;
    /** How many of the latest user messages, besides the first. */
    readonly latest: number;
    /** Each text is cut to this many characters. */
    readonly maxChars: number;
  }) => Effect.Effect<ReadonlyArray<string>, ProjectionRepositoryError>;

  /** Inspect an exact turn or start generation, without reading any messages. */
  readonly getThreadRun?: (
    input: ThreadRunInput,
  ) => Effect.Effect<ThreadRun, ProjectionRepositoryError>;

  /** The question each of these threads asked last, by its activity's id (`newestInputRequests.ts`). */
  readonly getNewestInputRequests?: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ReadonlyMap<ThreadId, string>, ProjectionRepositoryError>;

  /**
   * Read a single projected message by id without hydrating the thread.
   * Turn start validates the requested message with this instead of loading
   * every message, part, and activity. Optional so existing test doubles
   * stay valid; callers fall back to `getThreadDetailById`.
   */
  readonly getThreadMessageById?: (input: {
    readonly threadId: ThreadId;
    readonly messageId: MessageId;
  }) => Effect.Effect<Option.Option<OrchestrationMessage>, ProjectionRepositoryError>;

  /**
   * The text of a thread's newest finished assistant message created at or after `createdFrom`
   * and before `createdBefore`, without hydrating the thread: what a follow-up computer-use
   * request answers. Optional so existing test doubles stay valid; callers fall back to
   * `getThreadDetailById`.
   */
  readonly getThreadAssistantTextWithin?: (input: {
    readonly threadId: ThreadId;
    readonly createdFrom: string;
    readonly createdBefore: string;
  }) => Effect.Effect<Option.Option<string>, ProjectionRepositoryError>;

  /**
   * The newest messages of a thread that may carry artifacts (newest first, up to `limit`):
   * assistant messages with attachments and messages with handed-over attachments
   * (`@ryco/shared/threadArtifacts`). Optional so existing test doubles stay valid.
   */
  readonly listThreadArtifactMessages?: (input: {
    readonly threadId: ThreadId;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<OrchestrationMessage>, ProjectionRepositoryError>;

  /**
   * Read the newest bounded slice of one turn's messages (newest first, up to
   * `limit`). Turn completion and streaming boundaries use this so per-turn
   * finalization never triggers a full-thread read. Optional so existing test
   * doubles stay valid; callers fall back to `getThreadDetailById`.
   */
  readonly listThreadMessagesByTurn?: (input: {
    readonly threadId: ThreadId;
    readonly turnId: TurnId;
    readonly limit: number;
  }) => Effect.Effect<ReadonlyArray<OrchestrationMessage>, ProjectionRepositoryError>;

  /**
   * What provider history recovery compares a recovered transcript against, without hydrating
   * the thread: the messages of the given turns or ids, the identity keys (no payloads) of the
   * activities of the given turns or ids (and of turnless ones when asked), and every
   * pending-request lifecycle activity of the thread. Optional so existing test doubles stay
   * valid; callers fall back to `getThreadDetailById`.
   */
  readonly getThreadHistoryRepairContext?: (
    input: ThreadHistoryRepairContextInput,
  ) => Effect.Effect<ThreadHistoryRepairContext, ProjectionRepositoryError>;

  /**
   * Count projected user messages for one thread (aggregate only), or only
   * those within `bound`. Turn start uses this to detect the first user
   * message without reading them all. Optional so existing test doubles stay
   * valid; callers fall back to `getThreadDetailById`.
   */
  readonly countThreadUserMessages?: (
    threadId: ThreadId,
    bound?: ThreadUserMessageCountBound,
  ) => Effect.Effect<number, ProjectionRepositoryError>;

  /**
   * Read a single projected proposed plan by id. Plan finalization only needs
   * the plan it replaces, and marking a source plan implemented re-upserts it.
   * Optional so existing test doubles stay valid; callers fall back to
   * `getThreadDetailById`.
   */
  readonly getThreadProposedPlanById?: (input: {
    readonly threadId: ThreadId;
    readonly planId: string;
  }) => Effect.Effect<Option.Option<OrchestrationProposedPlan>, ProjectionRepositoryError>;

  /**
   * Whether one turn has an assistant message (only a streaming one with `streamingOnly`),
   * without reading message bodies. Event intake asks this at message ends and approvals.
   * Optional so existing test doubles stay valid; callers fall back to `getThreadDetailById`.
   */
  readonly hasThreadAssistantMessageForTurn?: (input: {
    readonly threadId: ThreadId;
    readonly turnId: TurnId;
    readonly streamingOnly: boolean;
  }) => Effect.Effect<boolean, ProjectionRepositoryError>;

  /**
   * The thread's pending-request lifecycle activities (`PENDING_REQUEST_ACTIVITY_KINDS`), in
   * thread order. Turn boundaries derive the requests to invalidate from these alone.
   * Optional so existing test doubles stay valid; callers fall back to `getThreadDetailById`.
   */
  readonly listThreadPendingRequestActivities?: (
    threadId: ThreadId,
  ) => Effect.Effect<ReadonlyArray<OrchestrationThreadActivity>, ProjectionRepositoryError>;

  /**
   * One task's `task.started`, `task.progress` and `task.updated` activities, in thread order,
   * for recovering a task's title. Optional so existing test doubles stay valid; callers fall
   * back to `getThreadDetailById`.
   */
  readonly listThreadTaskActivities?: (input: {
    readonly threadId: ThreadId;
    readonly taskId: string;
  }) => Effect.Effect<ReadonlyArray<OrchestrationThreadActivity>, ProjectionRepositoryError>;

  /**
   * Newest `checkpoint.revert` activity per live thread whose status is still
   * pending. Read once at startup so checkpoint revert recovery can finish or
   * terminalize interrupted reverts. Optional so hand-written fakes need no edits.
   */
  readonly listPendingCheckpointReverts?: () => Effect.Effect<
    ReadonlyArray<{
      readonly threadId: ThreadId;
      readonly activity: OrchestrationThreadActivity;
      readonly payload: CheckpointRevertActivityPayload;
    }>,
    ProjectionRepositoryError
  >;

  /**
   * One thread's newest `checkpoint.revert` activity (any status, or with `skipFailed`
   * any but "failed"), or null. Reads only that thread's journal through its thread
   * index, so per-delivery callers (the delegated-return worker) never scan every
   * thread's activities. Judge it with `isCheckpointRevertEntryPending`. Optional so
   * hand-written fakes need no edits.
   */
  readonly getLatestCheckpointRevert?: (
    threadId: ThreadId,
    options?: { readonly skipFailed?: boolean },
  ) => Effect.Effect<
    {
      readonly activity: OrchestrationThreadActivity;
      readonly payload: CheckpointRevertActivityPayload;
    } | null,
    ProjectionRepositoryError
  >;

  /**
   * Search active projected user/assistant messages across threads.
   */
  readonly searchThreadMessages: (
    input: OrchestrationSearchThreadMessagesInput,
  ) => Effect.Effect<
    ReadonlyArray<OrchestrationThreadMessageSearchResult>,
    ProjectionRepositoryError
  >;
}

type ShellSnapshotFallback<Narrow extends keyof ProjectionSnapshotQueryShape> = Pick<
  ProjectionSnapshotQueryShape,
  "getShellSnapshot" | Narrow
>;

/**
 * Live projects. Server code that needs projects only must not build a whole shell snapshot;
 * the architecture test in `ProjectionSnapshotQuery.callers.test.ts` keeps it that way.
 */
export const readProjectShells = (
  query: ShellSnapshotFallback<"listProjectShells">,
): Effect.Effect<ReadonlyArray<OrchestrationProjectShell>, ProjectionRepositoryError> =>
  query.listProjectShells?.() ??
  Effect.map(query.getShellSnapshot(), (snapshot) => snapshot.projects);

/** Live projects, workspaces and thread placement; see {@link readProjectShells}. */
export const readWorkspacePlacement = (
  query: ShellSnapshotFallback<"getWorkspacePlacement">,
): Effect.Effect<ProjectionWorkspacePlacement, ProjectionRepositoryError> =>
  query.getWorkspacePlacement?.() ?? Effect.map(query.getShellSnapshot(), workspacePlacementOf);

/** Thread summaries of some projects or threads; see {@link readProjectShells}. */
export const readScopedShellSnapshot = (
  query: ShellSnapshotFallback<"getScopedShellSnapshot">,
  scope: ProjectionShellScope,
): Effect.Effect<OrchestrationShellSnapshot, ProjectionRepositoryError> =>
  query.getScopedShellSnapshot?.(scope) ??
  Effect.map(query.getShellSnapshot(), (snapshot) => scopeShellSnapshot(snapshot, scope));

/** The shell snapshot with archived stubs; see {@link readProjectShells}. */
export const readStubbedShellSnapshot = (
  query: ShellSnapshotFallback<"getStubbedShellSnapshot">,
): Effect.Effect<ProjectionStubbedShellSnapshot, ProjectionRepositoryError> =>
  query.getStubbedShellSnapshot?.() ?? Effect.map(query.getShellSnapshot(), stubArchivedThreads);

/** One keyset page of live thread keys; see {@link readProjectShells}. */
export const readThreadKeyPage = (
  query: ShellSnapshotFallback<"listThreadKeyPage">,
  input: ProjectionThreadKeyPageInput,
): Effect.Effect<ReadonlyArray<ProjectionThreadOrderKey>, ProjectionRepositoryError> =>
  query.listThreadKeyPage?.(input) ??
  Effect.map(query.getShellSnapshot(), (snapshot) => threadKeyPageOf(snapshot, input));

/**
 * A thread's shell row from the shared thread list; see
 * {@link ProjectionSnapshotQueryShape.getSharedThreadShell}.
 */
export const readSharedThreadShell = (
  query: Pick<ProjectionSnapshotQueryShape, "getThreadShellById" | "getSharedThreadShell">,
  threadId: ThreadId,
): Effect.Effect<Option.Option<OrchestrationThreadShell>, ProjectionRepositoryError> =>
  query.getSharedThreadShell?.(threadId) ?? query.getThreadShellById(threadId);

/** Threads whose goal synchronization is pending; see {@link readProjectShells}. */
export const readPendingGoalSyncThreads = (
  query: ShellSnapshotFallback<"listPendingGoalSyncThreads">,
): Effect.Effect<ProjectionPendingGoalSyncThreads, ProjectionRepositoryError> =>
  query.listPendingGoalSyncThreads?.() ??
  Effect.map(query.getShellSnapshot(), pendingGoalSyncThreadsOf);

/**
 * ProjectionSnapshotQuery - Service tag for projection snapshot queries.
 */
export class ProjectionSnapshotQuery extends Context.Service<
  ProjectionSnapshotQuery,
  ProjectionSnapshotQueryShape
>()("ryco/orchestration/Services/ProjectionSnapshotQuery") {}
