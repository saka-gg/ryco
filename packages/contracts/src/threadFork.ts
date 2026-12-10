import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  MessageId,
  NonNegativeInt,
  ProjectId,
  ThreadId,
  TrimmedNonEmptyString,
  TurnId,
} from "./baseSchemas.ts";
import { WorktreeId } from "./worktree.ts";

/**
 * Chat forking: branch an existing thread at a completed turn into a new thread.
 *
 * One server operation (`threads.fork`) serves every client. The boundary is the selected
 * assistant reply of a completed turn; the fork's visible history and its provider context
 * both end there (see docs/thread-forks.md).
 */

/** Client-chosen idempotency key. Retries reuse it; a different request needs a new key. */
export const ThreadForkKey = TrimmedNonEmptyString.check(
  Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._:-]{15,127}$/),
);
export type ThreadForkKey = typeof ThreadForkKey.Type;

/** A branch, tag or commit the user typed. Validated by Git on the node. */
export const ThreadForkBaseRef = TrimmedNonEmptyString.check(Schema.isMaxLength(256));
export type ThreadForkBaseRef = typeof ThreadForkBaseRef.Type;

/**
 * Where a new worktree starts:
 * - `checkpoint`: the selected turn's saved checkpoint, overlaid on the source checkout's
 *   current commit. Refused with `checkpoint-unavailable` when it cannot be materialized.
 * - `base-ref`: an explicit branch or commit; its files may differ from the conversation point.
 */
export const ThreadForkWorktreeStart = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("checkpoint") }),
  Schema.Struct({ kind: Schema.Literal("base-ref"), baseRef: ThreadForkBaseRef }),
]);
export type ThreadForkWorktreeStart = typeof ThreadForkWorktreeStart.Type;

/**
 * - `current-checkout`: share the source's checkout. Files are never rewound or copied.
 * - `new-worktree`: a new managed worktree (Git projects only, never chats).
 * - `new-chat`: a new chat with an empty folder (projectless chats only).
 */
export const ThreadForkDestination = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("current-checkout") }),
  Schema.Struct({ kind: Schema.Literal("new-worktree"), start: ThreadForkWorktreeStart }),
  Schema.Struct({ kind: Schema.Literal("new-chat") }),
]);
export type ThreadForkDestination = typeof ThreadForkDestination.Type;

export const ThreadForkInput = Schema.Struct({
  forkKey: ThreadForkKey,
  sourceThreadId: ThreadId,
  /** The terminal assistant reply of a completed turn; the boundary is inclusive. */
  sourceMessageId: MessageId,
  destination: ThreadForkDestination,
});
export type ThreadForkInput = typeof ThreadForkInput.Type;

/**
 * The `threads.forkCarried` payload as it travels: only the key and the target project are read
 * before the node has checked the caller's access and the payload's size. It then decodes
 * `destination` and `history` as `ThreadForkCarriedInput` (threadForkCarried.ts), refusing
 * unknown keys.
 */
export const ThreadForkCarriedRequest = Schema.Struct({
  forkKey: ThreadForkKey,
  /** This node's own project (`new-worktree`); null for `new-chat`. */
  projectId: Schema.NullOr(ProjectId),
  destination: Schema.Unknown,
  history: Schema.Unknown,
});
export type ThreadForkCarriedRequest = typeof ThreadForkCarriedRequest.Type;

/**
 * The `threads.forkCarriedArrive` payload as it travels: the files of a thread moved with an
 * `arriving` start. Decoded by the fork service as `ThreadForkCarriedArriveInput`
 * (threadForkCarried.ts) after the caller's access was checked.
 */
export const ThreadForkCarriedArriveRequest = Schema.Struct({
  forkKey: ThreadForkKey,
  workspace: Schema.Unknown,
  attachments: Schema.Unknown,
});
export type ThreadForkCarriedArriveRequest = typeof ThreadForkCarriedArriveRequest.Type;

/** The moved thread, now in its new worktree. */
export const ThreadForkCarriedArriveResult = Schema.Struct({
  threadId: ThreadId,
  worktreeId: WorktreeId,
  worktreePath: TrimmedNonEmptyString,
  branch: TrimmedNonEmptyString,
});
export type ThreadForkCarriedArriveResult = typeof ThreadForkCarriedArriveResult.Type;

/**
 * How the fork's provider continues:
 * - `native`: an independent provider-native copy that ends at the boundary.
 * - `handoff`: the next message starts a fresh session that receives the inherited
 *   conversation as a context document. Native tool and reasoning state is not carried.
 */
export const ThreadForkProviderContext = Schema.Literals(["native", "handoff"]);
export type ThreadForkProviderContext = typeof ThreadForkProviderContext.Type;

/** Why a fork uses a context handoff instead of a native copy. */
export const ThreadForkHandoffReason = Schema.Literals([
  /** The provider has no native fork that can stop at a selected turn. */
  "provider-unsupported",
  /** The source has no resumable native session for this provider instance. */
  "no-native-session",
  /** The selected turn is not part of the source's current native session. */
  "turn-not-in-native-session",
  /** The provider refused the native fork. */
  "native-fork-failed",
  /** The native fork's outcome is unknown; Ryco did not repeat it and does not use any copy. */
  "native-fork-uncertain",
]);
export type ThreadForkHandoffReason = typeof ThreadForkHandoffReason.Type;

export const ThreadForkCheckout = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("current-checkout"),
    worktreePath: Schema.NullOr(TrimmedNonEmptyString),
    branch: Schema.NullOr(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    kind: Schema.Literal("new-worktree"),
    worktreeId: WorktreeId,
    worktreePath: TrimmedNonEmptyString,
    branch: TrimmedNonEmptyString,
    start: Schema.Literals(["checkpoint", "base-ref"]),
    /** The ref the user chose (`base-ref`), or the source commit the checkpoint was laid on. */
    baseRef: TrimmedNonEmptyString,
  }),
  Schema.Struct({
    kind: Schema.Literal("new-chat"),
    folder: TrimmedNonEmptyString,
  }),
]);
export type ThreadForkCheckout = typeof ThreadForkCheckout.Type;

const ThreadForkNotices = Schema.Array(TrimmedNonEmptyString.check(Schema.isMaxLength(500))).check(
  Schema.isMaxLength(8),
);

export const ThreadForkResult = Schema.Struct({
  threadId: ThreadId,
  projectId: ProjectId,
  /** The key was already completed; nothing new was created. */
  replayed: Schema.Boolean,
  providerContext: ThreadForkProviderContext,
  checkout: ThreadForkCheckout,
  notices: ThreadForkNotices,
});
export type ThreadForkResult = typeof ThreadForkResult.Type;

export const ThreadForkErrorReason = Schema.Literals([
  /** Forking is unavailable on this server or for this thread. */
  "unavailable",
  /** The source thread is missing, deleted or in Trash. */
  "source-unavailable",
  /** The message is not the reply of a completed turn. */
  "boundary-unsupported",
  /** The message no longer exists or its turn changed. Refresh and pick again. */
  "boundary-stale",
  /** The source is reverting or otherwise cannot be read consistently right now. */
  "source-busy",
  /** The destination cannot be used for this thread (no Git, chats unavailable, removed checkout). */
  "destination-unavailable",
  /** The selected turn has no checkpoint that can start a new worktree. Choose a base ref. */
  "checkpoint-unavailable",
  /** Git could not resolve the base ref. */
  "base-ref-invalid",
  /** The key was used for a different request. */
  "idempotency-conflict",
  /**
   * Preparing or publishing the fork failed. `attempt` tells whether the node released what the
   * attempt created (`stopped`) or still holds an unfinished attempt it keeps driving (`running`).
   */
  "preparation-failed",
  /** The fork completed earlier but its thread was deleted since. */
  "deleted",
  /**
   * `threads.forkCarried` only: the carried conversation is over the size or count limits. Fork
   * from an earlier reply.
   */
  "history-too-large",
  /** `threads.forkCarried` only: the carried conversation is malformed (nothing was written). */
  "history-invalid",
  /**
   * `threads.forkCarried` only: this node could not fetch the branch from its own remote (it is
   * not pushed, or this node cannot reach the remote), or the branch it fetched does not hold the
   * commit the source checkout is at (another repository, or a rewritten branch).
   */
  "base-ref-unavailable",
]);
export type ThreadForkErrorReason = typeof ThreadForkErrorReason.Type;

/**
 * What the node holds for the request's key when it reports an error. Clients decide from this
 * whether a different request may use a new key without risking a second fork:
 * - `none`: nothing was recorded for the key.
 * - `stopped`: a recorded attempt ended and released what it created; it never resumes on its own.
 *   Retrying the same request restarts it when `retryable`; a different request needs a new key.
 * - `running`: a recorded attempt is unfinished. The node keeps driving it, also after a restart,
 *   until it completes. When its runs keep stopping (for about an hour), the node instead removes
 *   what it created and records a failure, and the key then reports `stopped`; a removal that
 *   fails keeps the key `running` while the node retries it. Retry the same request to learn its
 *   outcome; never start another fork meanwhile.
 */
export const ThreadForkAttemptState = Schema.Literals(["none", "stopped", "running"]);
export type ThreadForkAttemptState = typeof ThreadForkAttemptState.Type;

export class ThreadForkError extends Schema.TaggedError<ThreadForkError>()("ThreadForkError", {
  message: Schema.String,
  reason: ThreadForkErrorReason,
  /** Retrying with the same key can succeed. */
  retryable: Schema.Boolean,
  attempt: ThreadForkAttemptState,
}) {}

/** Tasks of its source machine a moved thread names at most. */
export const THREAD_FORK_ORIGIN_MAX_TASKS = 10;

/**
 * A Task of the source machine that links a moved thread or started it ("Continue on another
 * computer"). The Task stays on that machine: a client connected to it opens it there, any other
 * says where it lives. Display-only, like the rest of `ThreadForkOrigin`.
 */
export const ThreadForkOriginTask = Schema.Struct({
  /** The Task's id on the source node (`LocalTaskId`'s shape). */
  taskId: Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,128}$/)),
  title: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
});
export type ThreadForkOriginTask = typeof ThreadForkOriginTask.Type;

/**
 * Where a fork carried from another node came from (`threads.forkCarried`). Display-only
 * provenance the client sent: the node never looks anything up, authorizes or connects with it.
 * Absent on a fork made on its source's own node.
 */
export const ThreadForkOrigin = Schema.Struct({
  kind: Schema.Literal("other-machine"),
  /** The source machine's name as the client showed it (bounded when it was carried). */
  machineLabel: TrimmedNonEmptyString,
  /** The source node's environment id, so a client connected to it can link back. */
  sourceEnvironmentId: EnvironmentId,
  /** The source thread's id on its own node. Never an id of this node. */
  sourceThreadId: ThreadId,
  sourceThreadTitle: TrimmedNonEmptyString,
  /**
   * This machine's name as the moving client showed it, set only on a move ("Continue on another
   * computer"), so its divider reads "Moved from <source> to <this machine>". Absent on a
   * conversation-only fork, or when the client did not name it.
   */
  targetMachineLabel: Schema.optionalKey(TrimmedNonEmptyString),
  /**
   * A move only: the source machine's Tasks that link the thread or started it. Absent when none
   * does, or when the moving client predates it.
   */
  tasks: Schema.optionalKey(
    Schema.Array(ThreadForkOriginTask).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(THREAD_FORK_ORIGIN_MAX_TASKS),
    ),
  ),
});
export type ThreadForkOrigin = typeof ThreadForkOrigin.Type;

/** Provenance activity appended once to a fork, after its inherited history. */
export const THREAD_FORKED_ACTIVITY_KIND = "thread.forked";

/**
 * A thread moved from another machine that is published before its files are here
 * ("Continue on another computer", docs/thread-forks.md): until `thread.files-arrived` follows,
 * it runs no turn and works in no checkout of its own. Both are recorded once per thread, under
 * ids of its inherited history, so no checkpoint revert ever removes them.
 */
export const THREAD_FILES_ARRIVING_ACTIVITY_KIND = "thread.files-arriving";
/** The moved thread's worktree is ready and attached: it may run turns. */
export const THREAD_FILES_ARRIVED_ACTIVITY_KIND = "thread.files-arrived";

export const ThreadFilesArrivingActivityPayload = Schema.Struct({
  /** The machine the files come from, as the client named it. Display-only. */
  machineLabel: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
});
export type ThreadFilesArrivingActivityPayload = typeof ThreadFilesArrivingActivityPayload.Type;

export const ThreadForkedActivityPayload = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  sourceThreadId: ThreadId,
  sourceMessageId: MessageId,
  sourceTurnId: TurnId,
  /** The source title when the fork was created, for display after the source is deleted. */
  sourceTitle: TrimmedNonEmptyString,
  inheritedMessageCount: NonNegativeInt,
  /**
   * Inherited turns that did not complete in the source. Their rows in the fork keep this
   * outcome, so a fork of the fork refuses them as boundaries. Absent when every turn completed.
   */
  inheritedTurnOutcomes: Schema.optional(
    Schema.Array(
      Schema.Struct({ turnId: TurnId, state: Schema.Literals(["interrupted", "error"]) }),
    ).check(Schema.isMaxLength(2000)),
  ),
  providerContext: ThreadForkProviderContext,
  handoffReason: Schema.optional(ThreadForkHandoffReason),
  checkout: ThreadForkCheckout,
  notices: ThreadForkNotices,
  /**
   * Set when the conversation was carried from another node. An optional key, so older clients
   * decode the payload and show a plain divider whose link finds no thread here. A carried fork
   * always continues by `handoff` and has no `handoffReason`.
   */
  origin: Schema.optional(ThreadForkOrigin),
});
export type ThreadForkedActivityPayload = typeof ThreadForkedActivityPayload.Type;

/**
 * "Continue on another computer" (docs/thread-forks.md#continue-on-another-computer): recorded on
 * the original thread, on its own node, once the other machine created the continuation. The same
 * command archives the original, so every client drops it from its lists while it stays
 * restorable (nothing is deleted or rewound, its checkout and branch stay); its timeline names
 * where the conversation continues. Display-only: the node never contacts the other machine.
 */
export const THREAD_CONTINUED_ELSEWHERE_ACTIVITY_KIND = "thread.continued-elsewhere";

export const ThreadContinuedElsewherePayload = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  /** The other machine's name as the client showed it. */
  machineLabel: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  /** The other machine's environment id, so a client connected to it can open the thread. */
  targetEnvironmentId: EnvironmentId.check(Schema.isMaxLength(128)),
  /** The continuation's thread id on the other machine. Never an id of this node. */
  targetThreadId: ThreadId.check(Schema.isMaxLength(128)),
  /** What travelled with the conversation; null when only the conversation did. */
  workspace: Schema.NullOr(
    Schema.Struct({
      /** The commit the checkout was at. */
      commit: Schema.String.check(Schema.isPattern(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/)),
      branch: Schema.NullOr(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
      unpushedCommitCount: NonNegativeInt,
      /** Uncommitted changes travelled too. */
      changes: Schema.Boolean,
    }),
  ),
});
export type ThreadContinuedElsewherePayload = typeof ThreadContinuedElsewherePayload.Type;
