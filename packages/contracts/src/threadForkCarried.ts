import * as Schema from "effect/Schema";

import {
  EnvironmentId,
  NonNegativeInt,
  ThreadId,
  TrimmedNonEmptyString,
  PositiveInt,
  TurnId,
  UuidV4,
} from "./baseSchemas.ts";
import { GitCommitOid } from "./git.ts";
import {
  AgentTokenMode,
  ChatFileAttachment,
  ChatImageAttachment,
  FollowUpQueueEntryFailure,
  FollowUpQueueHoldInput,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
  ProviderInteractionMode,
  ThreadSettlementOverride,
} from "./orchestration.ts";
import { ProviderDriverKind } from "./providerInstance.ts";
import { RuntimeMode } from "./runtimeMode.ts";
import {
  THREAD_FORK_ORIGIN_MAX_TASKS,
  ThreadForkBaseRef,
  ThreadForkCarriedArriveRequest,
  ThreadForkCarriedRequest,
  ThreadForkOriginTask,
} from "./threadFork.ts";
import {
  THREAD_GOAL_LAST_CHECK_MAX_CHARS,
  ThreadGoalObjective,
  ThreadGoalStatus,
} from "./threadGoal.ts";
import { THREAD_TAGS_MAX_PER_THREAD, ThreadTag } from "./threadTags.ts";
import { StatusBucket } from "./worktree.ts";

/**
 * Continue a thread on another machine (`threads.forkCarried`, docs/thread-forks.md).
 *
 * The client reads a thread's conversation from its own node (A) and carries it to another node
 * (B), which creates a fork from it. B never contacts A: nothing here is a credential, a URL or a
 * path, and the source fields are display-only. B continues the fork by context handoff, built
 * from the carried messages on B.
 *
 * Only clients and the node's lazily loaded carried fork module read these schemas; the RPC
 * payload itself (`ThreadForkCarriedRequest`, threadFork.ts) carries the conversation undecoded.
 */

/** The largest carried conversation, as UTF-8 JSON: under the relay's 4 MiB RPC frame. */
export const CARRIED_THREAD_HISTORY_MAX_BYTES = 3.5 * 1_024 * 1_024;
/** Messages a carried conversation holds at most (the fork publication's own limit). */
export const CARRIED_THREAD_HISTORY_MAX_MESSAGES = 2_000;
export const CARRIED_THREAD_HISTORY_MAX_PLANS = 200;
export const CARRIED_THREAD_HISTORY_MAX_TURN_OUTCOMES = 2_000;
/** One message or plan text. A longer one is shortened by the client before it is carried. */
export const CARRIED_THREAD_TEXT_MAX_CHARS = 200_000;

/** A UTC ISO time as `Date#toISOString` writes it. */
export const CarriedThreadTime = Schema.String.check(
  Schema.isPattern(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?Z$/),
);

/** Where the conversation comes from. Display-only provenance. */
export const CarriedThreadSource = Schema.Struct({
  machineLabel: TrimmedNonEmptyString.check(Schema.isMaxLength(120)),
  threadTitle: TrimmedNonEmptyString.check(Schema.isMaxLength(200)),
  threadId: ThreadId.check(Schema.isMaxLength(128)),
  environmentId: EnvironmentId.check(Schema.isMaxLength(128)),
  /** The machine it moves to, as the client names it (the destination's divider). Optional. */
  targetMachineLabel: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(120))),
  /**
   * A move only: the source machine's Tasks that link the thread or started it, shown on the
   * destination's divider as living on the source machine. Send it only to a node that
   * advertises `threadForkCarriedTasks`: older nodes refuse the key.
   */
  tasks: Schema.optionalKey(
    Schema.Array(ThreadForkOriginTask).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(THREAD_FORK_ORIGIN_MAX_TASKS),
    ),
  ),
});
export type CarriedThreadSource = typeof CarriedThreadSource.Type;

/** Attachments the carried messages and queued follow-ups hold, together, at most. */
export const CARRIED_THREAD_MAX_ATTACHMENTS = 1_000;

/**
 * A stored attachment of a carried message or queued follow-up, with its id on the source node.
 * Its bytes travel in the move's `thread-attachments` archive (`ThreadForkCarriedWorkspace`); the
 * target stores them under an id of its own (`inheritedAttachmentId`). Images, files, agent pages
 * (`htmlRender`) and handed-over artifacts (`handoff`, provenance only) all travel as they are.
 */
export const CarriedThreadAttachment = Schema.Union([ChatImageAttachment, ChatFileAttachment]);
export type CarriedThreadAttachment = typeof CarriedThreadAttachment.Type;

export const CarriedThreadMessage = Schema.Struct({
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String.check(Schema.isMaxLength(CARRIED_THREAD_TEXT_MAX_CHARS)),
  createdAt: CarriedThreadTime,
  /** The turn the message belongs to (a prompt: the turn it started). Every reply has one. */
  turnId: Schema.NullOr(TurnId.check(Schema.isMaxLength(128))),
  /** Its stored attachments (a move only); absent when it has none. */
  attachments: Schema.optional(
    Schema.Array(CarriedThreadAttachment).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
    ),
  ),
});
export type CarriedThreadMessage = typeof CarriedThreadMessage.Type;

export const CarriedThreadPlan = Schema.Struct({
  turnId: Schema.NullOr(TurnId.check(Schema.isMaxLength(128))),
  planMarkdown: TrimmedNonEmptyString.check(Schema.isMaxLength(CARRIED_THREAD_TEXT_MAX_CHARS)),
  createdAt: CarriedThreadTime,
  /** When it was carried out, if that was before the picked reply. */
  implementedAt: Schema.NullOr(CarriedThreadTime),
});
export type CarriedThreadPlan = typeof CarriedThreadPlan.Type;

/** A carried turn that did not complete, so a fork of the fork refuses it as a boundary. */
export const CarriedThreadTurnOutcome = Schema.Struct({
  turnId: TurnId.check(Schema.isMaxLength(128)),
  state: Schema.Literals(["interrupted", "error"]),
});
export type CarriedThreadTurnOutcome = typeof CarriedThreadTurnOutcome.Type;

/**
 * The source's model by driver: provider instance ids are machine-local, so the node picks its
 * own instance of that driver (`@ryco/shared/carriedFork`).
 */
export const CarriedThreadModel = Schema.Struct({
  driver: ProviderDriverKind,
  model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
});
export type CarriedThreadModel = typeof CarriedThreadModel.Type;

/** The persistent goal of a moved thread, with what it used so far. */
export const CarriedThreadGoal = Schema.Struct({
  objective: ThreadGoalObjective,
  status: ThreadGoalStatus,
  tokenBudget: Schema.NullOr(PositiveInt),
  tokensUsed: NonNegativeInt,
  timeUsedSeconds: NonNegativeInt,
  createdAt: CarriedThreadTime,
  checks: Schema.optional(NonNegativeInt),
  lastCheck: Schema.optional(
    Schema.String.check(Schema.isMaxLength(THREAD_GOAL_LAST_CHECK_MAX_CHARS)),
  ),
});
export type CarriedThreadGoal = typeof CarriedThreadGoal.Type;

/** Queued follow-ups a moved thread holds at most (the node's own queue limit). */
export const CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS = 20;

/**
 * One queued follow-up of a moved thread. Its model is carried by driver, like the thread's; the
 * target queues it in approval-required mode. Mentions of other threads stay behind: they name
 * threads of the source node.
 */
export const CarriedQueuedFollowUp = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_INPUT_CHARS)),
  model: Schema.Struct({
    driver: ProviderDriverKind,
    model: TrimmedNonEmptyString.check(Schema.isMaxLength(256)),
  }),
  interactionMode: ProviderInteractionMode,
  tokenMode: Schema.optional(AgentTokenMode),
  attachments: Schema.Array(CarriedThreadAttachment).check(
    Schema.isMaxLength(PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
  ),
  createdAt: CarriedThreadTime,
  /** Waiting for the user on the source (its start failed, or a steer may have landed). */
  failure: Schema.optional(FollowUpQueueEntryFailure),
});
export type CarriedQueuedFollowUp = typeof CarriedQueuedFollowUp.Type;

/**
 * What else of a thread a move carries ("Continue on another computer"), applied by the target
 * with the publication itself, so the moved thread never shows without it. Every field is optional:
 * an absent one is the thread's default. Kept out: anything that names the source node's own
 * resources (provider sessions, checkpoints, command watches, usage limits, MCP server and skill
 * switches, guest links, servers the thread started).
 */
export const CarriedThreadState = Schema.Struct({
  goal: Schema.optional(CarriedThreadGoal),
  /** The thread's tags, as spelled there. */
  tags: Schema.optional(
    Schema.Array(ThreadTag).check(
      Schema.isMinLength(1),
      Schema.isMaxLength(THREAD_TAGS_MAX_PER_THREAD),
    ),
  ),
  /** Still snoozed: the target snoozes it until then (a time already past is dropped). */
  snooze: Schema.optional(Schema.Struct({ until: CarriedThreadTime, at: CarriedThreadTime })),
  /** The user's settle (`settled`, since `settledAt`) or auto-settle opt-out (`active`). */
  settlement: Schema.optional(
    Schema.Struct({
      override: ThreadSettlementOverride,
      settledAt: Schema.NullOr(CarriedThreadTime),
    }),
  ),
  /** On the Hidden shelf since then. */
  hiddenAt: Schema.optional(CarriedThreadTime),
  manualPosition: Schema.optional(Schema.Finite),
  manualStatusBucket: Schema.optional(StatusBucket),
  /**
   * The follow-up queue, head first. The target always holds it (`hold`, else a `paused` hold),
   * so nothing is sent on a machine the user has not looked at yet.
   */
  followUpQueue: Schema.optional(
    Schema.Struct({
      entries: Schema.Array(CarriedQueuedFollowUp).check(
        Schema.isMinLength(1),
        Schema.isMaxLength(CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS),
      ),
      hold: Schema.NullOr(FollowUpQueueHoldInput),
    }),
  ),
});
export type CarriedThreadState = typeof CarriedThreadState.Type;

/**
 * A thread's conversation up to and including the picked reply: the last message is that reply.
 * Not carried: tool activity, checkpoints, approvals, provider sessions and files. A move also
 * carries attachments and `state`.
 */
export const CarriedThreadHistory = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  source: CarriedThreadSource,
  messages: Schema.Array(CarriedThreadMessage).check(
    Schema.isMinLength(1),
    Schema.isMaxLength(CARRIED_THREAD_HISTORY_MAX_MESSAGES),
  ),
  proposedPlans: Schema.Array(CarriedThreadPlan).check(
    Schema.isMaxLength(CARRIED_THREAD_HISTORY_MAX_PLANS),
  ),
  turnOutcomes: Schema.Array(CarriedThreadTurnOutcome).check(
    Schema.isMaxLength(CARRIED_THREAD_HISTORY_MAX_TURN_OUTCOMES),
  ),
  model: CarriedThreadModel,
  runtimeMode: RuntimeMode,
  interactionMode: ProviderInteractionMode,
  tokenMode: Schema.optional(AgentTokenMode),
  /** A move only ("Continue on another computer"); absent for a carried fork. */
  state: Schema.optional(CarriedThreadState),
});
export type CarriedThreadHistory = typeof CarriedThreadHistory.Type;

/**
 * The source checkout's workspace, carried with the conversation ("Continue on another
 * computer", docs/thread-forks.md#continue-on-another-computer). The client exported it from the
 * source node (`projects.exportStart` of the thread's checkout) and uploaded its artifacts to the
 * target as project copy transfers (`projects.transferBegin`/`Append`/`Commit`); the target
 * claims them by id. Nothing here is a path or a credential of the source.
 *
 * The target starts the new worktree at `commit`: from the commits bundle when one was sent (its
 * prerequisites are commits the target's own `origin` has, fetched when missing), else from its
 * own repository or `origin`. The changes patch (staged, unstaged and untracked files, against
 * `commit`) is laid over it, so the worktree holds the source's files with the changes uncommitted.
 */
export const ThreadForkCarriedWorkspace = Schema.Struct({
  /** The commit the source checkout is at (HEAD). */
  commit: GitCommitOid,
  /** The source checkout's branch when it is on one; display only. */
  branch: Schema.NullOr(ThreadForkBaseRef),
  /** The committed `commits-bundle` transfer: the commits the source's clone remote lacks. */
  commitsTransferId: Schema.NullOr(UuidV4),
  /** How many commits the bundle carries; display only. */
  unpushedCommitCount: NonNegativeInt,
  /** The committed `changes-patch` transfer: staged, unstaged and untracked changes. */
  changesTransferId: Schema.NullOr(UuidV4),
  /**
   * The committed `thread-attachments` transfer: the files of the carried messages' and queued
   * follow-ups' attachments. Absent or null when none has a file to carry.
   */
  attachmentsTransferId: Schema.optional(Schema.NullOr(UuidV4)),
  /**
   * The committed `staged-patch` transfer: what the source's index held against `commit`. The
   * target lays it over the new worktree's index, so a staged change arrives staged and the rest
   * of `changesTransferId` unstaged. Absent or null: nothing was staged (everything arrives
   * unstaged, as from a source that predates it).
   */
  stagedTransferId: Schema.optional(Schema.NullOr(UuidV4)),
});
export type ThreadForkCarriedWorkspace = typeof ThreadForkCarriedWorkspace.Type;

/**
 * Where a fork carried from another node works:
 * - `new-worktree`, start `base-ref`: a new worktree of the target's own project, from the
 *   source's published branch (`baseRef` is `origin/<branch>`), which the target fetches with its
 *   own remote and credentials. `commit` is the commit the source checkout is at (with nothing
 *   left to push it is on that branch): the target starts the worktree from exactly that commit,
 *   and refuses unless its own fresh `origin/<branch>` is that commit or descends from it.
 * - `new-worktree`, start `workspace`: a new worktree of the target's own project holding the
 *   source checkout's commit, unpushed commits and uncommitted changes, carried as transfers
 *   (`ThreadForkCarriedWorkspace`). The fork starts in `approval-required` mode whatever the
 *   source's mode was. Nodes advertise it with `capabilities.threadForkCarriedWorkspace`.
 * - `new-worktree`, start `arriving`: the same move in two steps, so the user is on the thread at
 *   once. This call publishes the thread (its conversation, attachments' references and state)
 *   at the project's root with its files still arriving: it runs no turn and its queue stays held.
 *   `threads.forkCarriedArrive` then brings the workspace (`ThreadForkCarriedArriveInput`) and
 *   moves the thread into its new worktree. Nodes advertise it with
 *   `capabilities.threadForkCarriedArriving`.
 * - `new-chat`: a new chat with an empty folder, for a chat without a project.
 */
export const ThreadForkCarriedDestination = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("new-worktree"),
    start: Schema.Union([
      Schema.Struct({
        kind: Schema.Literal("base-ref"),
        baseRef: ThreadForkBaseRef,
        commit: GitCommitOid,
      }),
      Schema.Struct({
        kind: Schema.Literal("workspace"),
        workspace: ThreadForkCarriedWorkspace,
      }),
      Schema.Struct({ kind: Schema.Literal("arriving") }),
    ]),
  }),
  Schema.Struct({ kind: Schema.Literal("new-chat") }),
]);
export type ThreadForkCarriedDestination = typeof ThreadForkCarriedDestination.Type;

/** `threads.forkCarried`'s input typed, as clients build it and the target node decodes it. */
export const ThreadForkCarriedInput = Schema.Struct({
  ...ThreadForkCarriedRequest.fields,
  destination: ThreadForkCarriedDestination,
  history: CarriedThreadHistory,
});
export type ThreadForkCarriedInput = typeof ThreadForkCarriedInput.Type;

/**
 * `threads.forkCarriedArrive`: the files of a thread moved with an `arriving` start, under the
 * same key. The node lays them into a new worktree exactly as a `workspace` start would and then
 * moves the thread there in one step, after which it may run turns. `attachments` are the carried
 * attachments whose files the `thread-attachments` transfer holds: each must be one the moved
 * thread references. Calling it again once the files arrived answers with the same result. The
 * typed form of `ThreadForkCarriedArriveRequest` (threadFork.ts).
 */
export const ThreadForkCarriedArriveInput = Schema.Struct({
  ...ThreadForkCarriedArriveRequest.fields,
  workspace: ThreadForkCarriedWorkspace,
  attachments: Schema.Array(CarriedThreadAttachment).check(
    Schema.isMaxLength(CARRIED_THREAD_MAX_ATTACHMENTS),
  ),
});
export type ThreadForkCarriedArriveInput = typeof ThreadForkCarriedArriveInput.Type;
