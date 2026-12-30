/**
 * "Continue on another computer" (docs/thread-forks.md#continue-on-another-computer): moves a
 * thread that is at rest, with its checkout's unpushed commits and uncommitted changes, to another
 * of the user's machines, where it continues in a new worktree.
 *
 * The client is the only carrier, as for every cross-node flow; the nodes never talk to each other:
 *
 * 1. read the conversation on the source (`readCarriedForkSource`), ending at its last reply;
 * 2. export the thread's checkout on the source and upload the commits bundle and changes patch to
 *    the target as project copy transfers (`startProjectCopy` with `deliver`: the same export,
 *    chunked upload, relay budget and lease checks as a project copy);
 * 3. `threads.forkCarried` with a `workspace` start: the target claims the files, pins the commit
 *    and a checkpoint of the changes, creates the worktree and publishes the thread, in
 *    approval-required mode, all before it answers;
 * 4. only then `thread.continuation.record` on the source: a "Moved to …" marker, and the original
 *    is archived (so every client drops it from its lists, even while this one is offline).
 *
 * Nothing on the source changes before step 4, and a refusal on the target leaves nothing there
 * but expiring transfers. So a move that fails or is interrupted at any point leaves the original
 * fully usable; "Try again" resends the very same request when the target may have recorded it
 * (the target answers with the fork it already made), else starts afresh.
 *
 * A target that advertises `threadForkCarriedArriving` takes the same move in two steps, so the
 * user is on the thread at once: step 3 first publishes the conversation alone (`arriving` start;
 * the thread opens there with its files still arriving and sends nothing), then the export and
 * upload run and `threads.forkCarriedArrive` lays the files into the new worktree. Step 4 still
 * waits for that answer. When the files can't arrive, the half-made thread there goes to Trash
 * and the original stays as it was.
 *
 * Loaded only with the move dialog (subpath `@ryco/client-runtime/state/threads/continueElsewhere`).
 */
import type { ProjectToolsTranslator } from "../../i18n/catalogs/en/mobileProjectTools.ts";
import type {
  EnvironmentId,
  ProjectId,
  ThreadContinuationRecordCommand,
  ThreadForkKey,
  ThreadForkResult,
  ThreadId,
} from "@ryco/contracts";
import { CommandId } from "@ryco/contracts/base-schemas";
import {
  FOLLOW_UP_QUEUE_CAUSE_KEY_MAX_CHARS,
  FOLLOW_UP_QUEUE_HOLD_DETAIL_MAX_CHARS,
  FOLLOW_UP_QUEUE_MAX_CAUSE_KEYS,
  PROVIDER_SEND_TURN_MAX_ATTACHMENTS,
  PROVIDER_SEND_TURN_MAX_INPUT_CHARS,
} from "@ryco/contracts/orchestration";
import {
  PROJECT_COPY_RELAY_MAX_ARTIFACT_BYTES,
  PROJECT_EXPORT_SKIPPED_LFS_PREFIX,
  type ProjectExportArtifactEstimate,
  type ProjectExportInspection,
} from "@ryco/contracts/project-copy";
import type { ThreadForkCarriedArriveResult } from "@ryco/contracts/thread-fork";
import {
  CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS,
  type CarriedQueuedFollowUp,
  type CarriedThreadAttachment,
  type CarriedThreadHistory,
  type CarriedThreadState,
  ThreadForkCarriedArriveInput,
  ThreadForkCarriedInput,
  type ThreadForkCarriedWorkspace,
} from "@ryco/contracts/thread-fork-carried";
import { THREAD_TAGS_MAX_PER_THREAD, ThreadTag } from "@ryco/contracts/thread-tags";
import * as Schema from "effect/Schema";

import type { ProjectCopyIo } from "../../projectCopy/io.ts";
import {
  type ProjectCopyDelivery,
  ProjectCopyDeliveryError,
  type ProjectCopyProgress,
  startProjectCopy,
} from "../../projectCopy/run.ts";
import { carriedThreadAttachments } from "@ryco/shared/carriedFork";
import { relayTooLargeMessage } from "../../projectCopy/plan.ts";
import {
  buildCarriedThreadHistory,
  carriedForkModel,
  carriedMessageAttachments,
  type CarriedForkSourceRead,
  type CarriedForkTarget,
  type CarriedForkTargetCandidate,
  carriedForkSource,
  listCarriedForkTargets,
} from "./carriedFork.ts";
import { describeThreadForkFailure, type ThreadForkOutcome } from "./threadFork.ts";

export const CONTINUE_ELSEWHERE_COPY = {
  menuLabel: "Continue on another computer…",
  title: "Continue on another computer",
  description:
    "Move this thread, its unpushed commits and its uncommitted changes to another of your machines. It continues there in a new worktree.",
  targetHeading: "Machine",
  noTargets: "None of your other machines is connected.",
  travels:
    "Moves the conversation with its attachments, the title, the model and modes, the goal, tags, queued follow-ups (held until you resume them), a prompt that got no reply yet (waiting for you to send it again there), the draft, pin, snooze and sidebar place, linked pull requests and their watches, linked Tasks, unpushed commits, and staged and unstaged changes (each kept as it was). The new session starts in approval-required mode.",
  stays:
    "This machine keeps the original, archived and marked as moved, with its checkout and branch.",
  notMoving:
    "Doesn't move: the agent's own session (the new one starts from the carried conversation), tool activity and checkpoints, command watches, the thread's MCP server and skill switches, guest links, and servers it started.",
  submit: "Move thread",
  retry: "Try again",
  cancel: "Cancel",
  phases: {
    reading: "Reading the conversation…",
    packing: (machine: string) => `Packing the work on ${machine}…`,
    uploading: (sent: string, total: string) => `Sending ${sent} of ${total}…`,
    creating: (machine: string) => `Creating the thread on ${machine}…`,
    arriving: (machine: string) => `Laying the files into the new worktree on ${machine}…`,
    marking: (machine: string) => `Marking the original as moved to ${machine}…`,
  },
  /** The files of a thread already opened there could not follow (two steps). */
  arrivalFailed: (machine: string) =>
    `Its files couldn't follow, so the thread there went to Trash. The original stays usable on ${machine}.`,
  target: {
    model: (instance: string, model: string) => `Continues with ${model} on ${instance}.`,
    offline: "Not connected right now.",
    notAllowed: "This session can't make changes there.",
    outdated: (machine: string) => `Update Ryco on ${machine} to move threads there.`,
    noProject: (machine: string) =>
      `${machine} doesn't have this project yet. Copy the project there first.`,
    ambiguousProject: (machine: string) =>
      `${machine} has this project more than once. Remove the extra copy first.`,
  },
  blocked: {
    chat: "Only threads of a project can move to another computer for now.",
    sourceOutdated: "Update Ryco on this machine to move threads.",
    noReply: "Nothing to move yet: this thread has no reply.",
    conflicts: "Resolve the merge conflicts first: they can't be carried.",
    detachedUnborn: "This checkout has no commit yet. Commit once, then move the thread.",
    /** Changed Git LFS files can't travel uncommitted (docs/thread-forks.md#git-lfs). */
    lfsUncommitted: (paths: string) =>
      `Files stored with Git LFS have changes that aren't pushed: ${paths}. Their contents can't travel uncommitted. Commit and push them (a push uploads their contents), then move the thread.`,
    lfsUnpushed: (paths: string) =>
      `Unpushed commits change files stored with Git LFS: ${paths}. Push them first (a push uploads their contents), then move the thread.`,
    tooManyFollowUps: (max: number) =>
      `This thread has more queued follow-ups and unanswered prompts than a move carries (${max}). Send or remove some, then move it.`,
    promptTooLong:
      "A prompt that got no reply is too long to carry. Shorten or remove it, then move the thread.",
  },
  /** The failure an unanswered prompt arrives with: it waits for Retry, never sends by itself. */
  unansweredPrompt: (machine: string) =>
    `Sent on ${machine}, where it got no reply. It wasn't sent here yet: retry to send it, or remove it.`,
  notMarked: (machine: string, reason: string) =>
    `The thread now continues on ${machine}, but the original here couldn't be marked as moved (${reason}). It stays usable; archive it once you are done with it.`,
  failedNothingChanged: "Nothing changed on this machine; the thread stays usable here.",
  unsendable:
    "This checkout's branch or commit can't be described to the other machine. Check out a branch, then try again.",
} as const;

// ── Targets ────────────────────────────────────────────────────────────

/** What a client knows about one other machine, for a move. */
export interface ContinueElsewhereCandidate extends CarriedForkTargetCandidate {
  /** Connected now (a disconnected machine is listed, disabled). */
  readonly connected: boolean;
  /** The node advertises `threadForkCarriedWorkspace` and `projectCopy`. */
  readonly workspaceSupported: boolean;
}

export interface ContinueElsewhereTarget extends Omit<CarriedForkTarget, "projectId"> {
  readonly projectId: ProjectId | null;
}

/**
 * Every other machine, each enabled only when it can take this thread now, else with the reason
 * (#51168: no provider of the thread's driver; an older node; no copy of the project). Shares the
 * project and provider rules with "Continue on another machine" (`listCarriedForkTargets`).
 */
export function listContinueElsewhereTargets(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly source: {
    readonly projectId: ProjectId;
    readonly cwd: string;
    readonly repositoryIdentity: CarriedForkTargetCandidate["projects"][number]["repositoryIdentity"];
  };
  readonly driver: string | null;
  readonly candidates: ReadonlyArray<ContinueElsewhereCandidate>;
}): ReadonlyArray<ContinueElsewhereTarget> {
  const eligible = listCarriedForkTargets({
    sourceEnvironmentId: input.sourceEnvironmentId,
    source: { isChat: false, ...input.source },
    driver: input.driver,
    candidates: input.candidates.map((candidate) => ({
      ...candidate,
      supported: candidate.supported && candidate.workspaceSupported,
    })),
  });
  const byId = new Map(eligible.map((target) => [target.environmentId, target]));
  const targets: ContinueElsewhereTarget[] = [];
  for (const candidate of input.candidates) {
    if (candidate.environmentId === input.sourceEnvironmentId) continue;
    const listed = byId.get(candidate.environmentId);
    if (listed !== undefined) {
      targets.push(listed);
      continue;
    }
    const disabledReason = !candidate.connected
      ? CONTINUE_ELSEWHERE_COPY.target.offline
      : !(candidate.supported && candidate.workspaceSupported)
        ? CONTINUE_ELSEWHERE_COPY.target.outdated(candidate.label)
        : !allowedForMove(candidate)
          ? CONTINUE_ELSEWHERE_COPY.target.notAllowed
          : projectCopies(input, candidate) > 1
            ? CONTINUE_ELSEWHERE_COPY.target.ambiguousProject(candidate.label)
            : CONTINUE_ELSEWHERE_COPY.target.noProject(candidate.label);
    targets.push({
      environmentId: candidate.environmentId,
      label: candidate.label,
      projectId: null,
      instance: null,
      enabled: false,
      disabledReason,
    });
  }
  return targets.toSorted(
    (left, right) =>
      Number(right.enabled) - Number(left.enabled) ||
      left.label.localeCompare(right.label) ||
      left.environmentId.localeCompare(right.environmentId),
  );
}

function allowedForMove(candidate: ContinueElsewhereCandidate): boolean {
  // Listed by `listCarriedForkTargets` only when allowed; probe it alone with a stand-in project.
  return (
    listCarriedForkTargets({
      sourceEnvironmentId: "" as EnvironmentId,
      source: { isChat: true },
      driver: null,
      candidates: [{ ...candidate, supported: true, chatsAvailable: true }],
    }).length === 1
  );
}

function projectCopies(
  input: Parameters<typeof listContinueElsewhereTargets>[0],
  candidate: ContinueElsewhereCandidate,
): number {
  let copies = 0;
  for (const project of candidate.projects) {
    if (project.isChat) continue;
    const probe = listCarriedForkTargets({
      sourceEnvironmentId: input.sourceEnvironmentId,
      source: { isChat: false, ...input.source },
      driver: null,
      candidates: [{ ...candidate, supported: true, projects: [project] }],
    });
    if (probe.length === 1) copies += 1;
  }
  return copies;
}

// ── The move ───────────────────────────────────────────────────────────

export type ContinueElsewherePhase =
  | "reading"
  | "packing"
  | "uploading"
  | "creating"
  | "arriving"
  | "marking"
  | "done"
  | "failed"
  | "cancelled";

export interface ContinueElsewhereProgress {
  readonly phase: ContinueElsewherePhase;
  readonly uploadedBytes: number;
  readonly totalBytes: number;
}

/** How a failed move goes on, kept by the caller for "Try again". */
export interface ContinueElsewhereRetry {
  readonly forkKey: ThreadForkKey;
  /** The request that may have reached the target: sent again as it is. Null: start afresh. */
  readonly sent: ThreadForkCarriedInput | null;
}

export type ContinueElsewhereOutcome =
  | {
      readonly status: "moved";
      readonly result: ThreadForkResult;
      /** Null when the original was marked; else why not (it stays usable). */
      readonly notMarkedReason: string | null;
      readonly warnings: ReadonlyArray<string>;
    }
  | {
      readonly status: "failed";
      readonly message: string;
      readonly detail: string | null;
      /** Null when trying again can't help (the same refusal would come back). */
      readonly retry: ContinueElsewhereRetry | null;
      /**
       * The thread had opened on the target (two steps) when its files failed to arrive: it was
       * put in Trash there (`discarded` false: that failed too) and the original stays usable.
       */
      readonly afterSwitch?: { readonly threadId: ThreadId; readonly discarded: boolean };
    }
  | { readonly status: "cancelled" };

export interface StartContinueElsewhereInput {
  /** Optional words for local notices. The carried chat itself is unchanged. */
  readonly translate?: () => ProjectToolsTranslator;
  readonly source: {
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly threadId: ThreadId;
    readonly projectId: ProjectId;
    /** The thread's checkout: its worktree, else the project root. */
    readonly checkoutPath: string | null;
  };
  readonly target: {
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly projectId: ProjectId;
  };
  /** Holds both nodes and checks their leases for the export and upload (`ProjectCopyIo`). */
  readonly io: ProjectCopyIo;
  readonly readSource: (signal: AbortSignal) => Promise<CarriedForkSourceRead>;
  /** The source's provider instances and their drivers: models travel by driver. */
  readonly sourceProviders: () => ReadonlyArray<ContinueElsewhereSourceProvider>;
  /**
   * Whether the move fits the way it goes (`continueElsewhereSizeCheck`): asked after the read,
   * before anything is packed. Resolves with the message to show, or null.
   */
  readonly checkSize?:
    | ((input: { readonly attachmentBytes: number }) => Promise<string | null>)
    | undefined;
  /**
   * What travels besides the thread and lives elsewhere on the nodes (pull requests and their
   * watches, linked Tasks, the pin and the draft; `carryOverContinueElsewhere`): moved once the
   * target made the thread and the original was marked (or failed to be). Resolves with warnings
   * for what could not move.
   */
  readonly carryOver?:
    | ((
        result: ThreadForkResult,
        context: { readonly sourceMarked: boolean },
      ) => Promise<ReadonlyArray<string>>)
    | undefined;
  /** `runCarriedFork` against the target, behind its reviewed send readiness. */
  readonly forkCarried: (input: ThreadForkCarriedInput) => Promise<ThreadForkOutcome>;
  /**
   * `threads.forkCarriedArrive` against the target. Given when the target advertises
   * `threadForkCarriedArriving`: the move then opens the thread there before its files are sent.
   */
  readonly forkCarriedArrive?:
    | ((input: ThreadForkCarriedArriveInput) => Promise<ContinueElsewhereArrival>)
    | undefined;
  /** Puts the target's half-made thread in Trash after its files failed to arrive. */
  readonly discardOnTarget?: ((threadId: ThreadId) => Promise<void>) | undefined;
  /**
   * The source's Tasks that link the thread or started it (`listContinueElsewhereLinkedTasks`),
   * named on the moved thread's divider there. Give it only when the target advertises
   * `threadForkCarriedTasks`; a failure moves the thread without them.
   */
  readonly linkedTasks?:
    | (() => Promise<ReadonlyArray<{ readonly taskId: string; readonly title: string }>>)
    | undefined;
  /** Dispatches on the source, behind its reviewed send readiness; rejects when refused. */
  readonly recordOnSource: (command: ThreadContinuationRecordCommand) => Promise<void>;
  readonly mintForkKey: () => ThreadForkKey;
  readonly uuid: () => string;
  readonly now: () => Date;
  /** A failed attempt's retry: its key, and the request to send again when it may have landed. */
  readonly retry?: ContinueElsewhereRetry | null | undefined;
  readonly onProgress?: ((progress: ContinueElsewhereProgress) => void) | undefined;
  /**
   * The target made the thread (its worktree and files included): the client can switch to it
   * now, while the original is marked as moved behind it.
   */
  readonly onCreated?: ((result: ThreadForkResult) => void) | undefined;
}

/** How `threads.forkCarriedArrive` ended. */
export type ContinueElsewhereArrival =
  | { readonly status: "arrived"; readonly result: ThreadForkCarriedArriveResult }
  | { readonly status: "failed"; readonly message: string; readonly detail: string | null };

export interface ContinueElsewhereRun {
  readonly done: Promise<ContinueElsewhereOutcome>;
  /** Stops before the request goes to the target; ignored after. */
  readonly cancel: () => void;
}

const isCarriedInput = Schema.is(ThreadForkCarriedInput);
const isArriveInput = Schema.is(ThreadForkCarriedArriveInput);

class MoveFailure extends Error {
  readonly detail: string | null;
  readonly retry: ContinueElsewhereRetry | null;
  afterSwitch: { readonly threadId: ThreadId; readonly discarded: boolean } | null = null;

  constructor(message: string, detail: string | null, retry: ContinueElsewhereRetry | null) {
    super(message);
    this.detail = detail;
    this.retry = retry;
  }
}

type WorkspaceStart = Extract<
  Extract<ThreadForkCarriedInput["destination"], { kind: "new-worktree" }>["start"],
  { kind: "workspace" }
>;

const errorMessage = (error: unknown, fallback: string): string =>
  error instanceof Error && error.message.trim().length > 0 ? error.message : fallback;

/** A provider instance of the source and its driver (instance ids are machine-local). */
export interface ContinueElsewhereSourceProvider {
  readonly instanceId: string;
  readonly driver: string;
}

/** A source time in the carried form (UTC, milliseconds); null when absent or unreadable. */
function carriedTime(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/**
 * What else of the thread travels with it: goal, tags, snooze, the user's settle or auto-settle opt-out,
 * the Hidden shelf, its sidebar position and the follow-up queue (#48622). Undefined when the
 * thread has none of it. A queued follow-up keeps its model by driver; its mentions of other
 * threads stay behind (they name threads of this machine). The queue arrives held: the source's
 * own pause as it is, any other hold (a usage limit, an error here) as a pause of the target's.
 */
export function buildContinueElsewhereState(input: {
  readonly thread: CarriedForkSourceRead["thread"];
  readonly sourceProviders: ReadonlyArray<ContinueElsewhereSourceProvider>;
  readonly now: Date;
}): CarriedThreadState | undefined {
  const { thread } = input;
  const state: {
    -readonly [Key in keyof CarriedThreadState]: CarriedThreadState[Key];
  } = {};
  const goal = thread.goal;
  const goalCreatedAt = carriedTime(goal?.createdAt);
  if (goal && goalCreatedAt !== null) {
    state.goal = {
      objective: goal.objective,
      status: goal.status,
      tokenBudget: goal.tokenBudget,
      tokensUsed: goal.tokensUsed,
      timeUsedSeconds: goal.timeUsedSeconds,
      createdAt: goalCreatedAt,
      ...(goal.checks !== undefined ? { checks: goal.checks } : {}),
      ...(goal.lastCheck !== undefined ? { lastCheck: goal.lastCheck } : {}),
    };
  }
  // A stored tag the current rules refuse stays behind rather than failing the move.
  const tags = (thread.tags ?? [])
    .filter((tag) => Schema.is(ThreadTag)(tag))
    .slice(0, THREAD_TAGS_MAX_PER_THREAD);
  if (tags.length > 0) state.tags = tags;
  const snoozedUntil = carriedTime(thread.snoozedUntil);
  const snoozedAt = carriedTime(thread.snoozedAt);
  if (
    snoozedUntil !== null &&
    snoozedAt !== null &&
    Date.parse(snoozedUntil) > input.now.getTime()
  ) {
    state.snooze = { until: snoozedUntil, at: snoozedAt };
  }
  if (thread.settledOverride === "settled" || thread.settledOverride === "active") {
    state.settlement = {
      override: thread.settledOverride,
      settledAt: carriedTime(thread.settledAt),
    };
  }
  const hiddenAt = carriedTime(thread.hiddenAt);
  if (hiddenAt !== null) state.hiddenAt = hiddenAt;
  if (thread.manualPosition !== undefined && Number.isFinite(thread.manualPosition)) {
    state.manualPosition = thread.manualPosition;
  }
  if (thread.manualStatusBucket !== undefined && thread.manualStatusBucket !== null) {
    state.manualStatusBucket = thread.manualStatusBucket;
  }
  const queue = thread.followUpQueue;
  const threadModel = carriedForkModel(thread.modelSelection, input.sourceProviders);
  if (queue && queue.entries.length > 0 && threadModel !== null) {
    const entries = queue.entries
      .slice(0, CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS)
      .map((entry): CarriedQueuedFollowUp => {
        const failure =
          entry.status === "steering"
            ? { reason: "steer-uncertain" as const, detail: null }
            : entry.status === "failed"
              ? (entry.failure ?? { reason: "start-failed" as const, detail: null })
              : undefined;
        return {
          text: entry.text,
          model: carriedForkModel(entry.modelSelection, input.sourceProviders) ?? threadModel,
          interactionMode: entry.interactionMode,
          ...(entry.tokenMode !== undefined ? { tokenMode: entry.tokenMode } : {}),
          attachments: carriedMessageAttachments(entry.attachments),
          createdAt: carriedTime(entry.createdAt) ?? input.now.toISOString(),
          ...(failure !== undefined ? { failure } : {}),
        };
      });
    const hold = queue.hold;
    const causeKeys = (hold?.causeKeys ?? [])
      .map((key) => key.trim())
      .filter((key) => key.length > 0 && key.length <= FOLLOW_UP_QUEUE_CAUSE_KEY_MAX_CHARS)
      .slice(0, FOLLOW_UP_QUEUE_MAX_CAUSE_KEYS);
    state.followUpQueue = {
      entries,
      hold:
        hold?.reason === "paused" && causeKeys.length > 0
          ? {
              reason: "paused",
              detail: hold.detail?.slice(0, FOLLOW_UP_QUEUE_HOLD_DETAIL_MAX_CHARS) ?? null,
              causeKeys,
            }
          : null,
    };
  }
  return Object.keys(state).length === 0 ? undefined : state;
}

/** The attachments a move carries, and the bytes of their files (as this machine stores them). */
export function continueElsewhereAttachments(
  history: Pick<CarriedThreadHistory, "messages" | "state">,
): {
  readonly attachments: ReadonlyArray<CarriedThreadAttachment>;
  readonly bytes: number;
} {
  const attachments = carriedThreadAttachments(history);
  return {
    attachments,
    bytes: attachments.reduce((sum, attachment) => sum + attachment.sizeBytes, 0),
  };
}

/**
 * Whether a move fits through the Hub, from the export's estimates and the attachments' bytes:
 * the message to show before anything is packed, or null. A direct connection has no cap.
 */
export function continueElsewhereSizeCheck(
  input: {
    readonly relayed: boolean;
    readonly estimates: ReadonlyArray<ProjectExportArtifactEstimate> | null;
    readonly attachmentBytes: number;
  },
  t?: ProjectToolsTranslator,
): string | null {
  if (!input.relayed) return null;
  let bytes = input.attachmentBytes;
  for (const estimate of input.estimates ?? []) {
    if (estimate.skippedReason !== null) continue;
    if (estimate.kind === "commits-bundle" || estimate.kind === "changes-patch") {
      bytes += estimate.estimatedBytes;
    }
  }
  return bytes > PROJECT_COPY_RELAY_MAX_ARTIFACT_BYTES ? relayTooLargeMessage(bytes, t) : null;
}

/** The newest reply a move ends at: its turn's last finished assistant message. */
function continueElsewhereBoundary(read: CarriedForkSourceRead) {
  return read.messages
    .filter((message) => message.role === "assistant" && !message.streaming && message.turnId)
    .toSorted(byMessageOrder)
    .at(-1);
}

const byMessageOrder = (
  left: { readonly createdAt: string; readonly id: string },
  right: { readonly createdAt: string; readonly id: string },
) =>
  left.createdAt === right.createdAt
    ? left.id.localeCompare(right.id)
    : left.createdAt.localeCompare(right.createdAt);

/**
 * The prompts after the newest finished reply (#item: "a prompt sent after it"): a turn that was
 * interrupted or failed before it replied, or ended without a reply. The carried conversation
 * ends at the reply, so they can't be messages there; each travels as a queued follow-up at the
 * head of the queue, with the thread's model and a `start-failed` failure, so it waits for the
 * user's Retry on the target and is never sent by itself, and never twice. The original keeps
 * them as they were. Null when one can't be carried (too long).
 */
export function continueElsewhereUnansweredPrompts(input: {
  readonly read: Pick<CarriedForkSourceRead, "messages" | "thread">;
  readonly model: CarriedThreadHistory["model"];
  readonly sourceLabel: string;
  readonly now: Date;
}): ReadonlyArray<CarriedQueuedFollowUp> | null {
  const boundary = continueElsewhereBoundary(input.read as CarriedForkSourceRead);
  if (boundary === undefined) return [];
  const after = input.read.messages
    .filter(
      (message) =>
        message.role === "user" && !message.streaming && byMessageOrder(message, boundary) > 0,
    )
    .toSorted(byMessageOrder);
  const prompts: CarriedQueuedFollowUp[] = [];
  for (const message of after) {
    const attachments = carriedMessageAttachments(message.attachments);
    if (message.text.trim().length === 0 && attachments.length === 0) continue;
    if (message.text.length > PROVIDER_SEND_TURN_MAX_INPUT_CHARS) return null;
    prompts.push({
      text: message.text,
      model: input.model,
      interactionMode: input.read.thread.interactionMode,
      ...(input.read.thread.tokenMode !== undefined
        ? { tokenMode: input.read.thread.tokenMode }
        : {}),
      attachments: attachments.slice(0, PROVIDER_SEND_TURN_MAX_ATTACHMENTS),
      createdAt: carriedTime(message.createdAt) ?? input.now.toISOString(),
      failure: {
        reason: "start-failed",
        detail: CONTINUE_ELSEWHERE_COPY.unansweredPrompt(input.sourceLabel),
      },
    });
  }
  return prompts;
}

/** "a.psd, b.bin and 3 more": the paths an inspection lists, with what it left out. */
function listedLfsPaths(
  paths: ReadonlyArray<string>,
  count: number,
  t?: ProjectToolsTranslator,
): string {
  const shown = paths.slice(0, 5);
  const more = Math.max(count, paths.length) - shown.length;
  const listed = shown.join(", ");
  return more > 0
    ? (t?.("move.morePaths", { paths: listed, count: more }) ?? `${listed} and ${more} more`)
    : listed;
}

/**
 * Whether the checkout can move, from the source's export inspection (`projects.exportInspect`),
 * asked before anything is packed or sent: the message to show, or null. Changed Git LFS files
 * stop it (their contents can't travel; docs/thread-forks.md#git-lfs), then the Hub's cap when
 * the move goes through it. An inspection from a node that predates `lfsChanges` passes the
 * LFS check; the export's own refusal (`continueElsewhereWorkspace`) still stops it.
 */
export function continueElsewhereExportCheck(
  input: {
    readonly relayed: boolean;
    readonly inspection: Pick<ProjectExportInspection, "estimates" | "lfsChanges"> | null;
    readonly attachmentBytes: number;
  },
  t?: ProjectToolsTranslator,
): string | null {
  const lfs = input.inspection?.lfsChanges;
  if (lfs !== undefined && (lfs.uncommittedCount > 0 || lfs.uncommittedPaths.length > 0)) {
    const paths = listedLfsPaths(lfs.uncommittedPaths, lfs.uncommittedCount, t);
    return (
      t?.("move.lfsUncommitted", { paths }) ?? CONTINUE_ELSEWHERE_COPY.blocked.lfsUncommitted(paths)
    );
  }
  if (lfs !== undefined && (lfs.unpushedCount > 0 || lfs.unpushedPaths.length > 0)) {
    const paths = listedLfsPaths(lfs.unpushedPaths, lfs.unpushedCount, t);
    return t?.("move.lfsUnpushed", { paths }) ?? CONTINUE_ELSEWHERE_COPY.blocked.lfsUnpushed(paths);
  }
  return continueElsewhereSizeCheck(
    {
      relayed: input.relayed,
      estimates: input.inspection?.estimates ?? null,
      attachmentBytes: input.attachmentBytes,
    },
    t,
  );
}

/** The carried conversation: every message up to the newest settled reply, approval-required. */
export function buildContinueElsewhereHistory(
  input: {
    readonly read: CarriedForkSourceRead;
    readonly source: StartContinueElsewhereInput["source"];
    /** The machine it moves to, named on its divider there. */
    readonly targetLabel?: string;
    readonly model: CarriedThreadHistory["model"];
    readonly state: CarriedThreadState | undefined;
    /** The source's Tasks the thread belongs to, for a target that takes them. */
    readonly tasks?: ReadonlyArray<{ readonly taskId: string; readonly title: string }> | undefined;
    /** For the unanswered prompts' `createdAt` when the source's is unreadable. */
    readonly now?: Date | undefined;
  },
  t?: ProjectToolsTranslator,
):
  | { readonly ok: true; readonly history: CarriedThreadHistory }
  | { readonly ok: false; readonly message: string } {
  const { read } = input;
  const boundary = continueElsewhereBoundary(read);
  if (boundary === undefined)
    return { ok: false, message: t?.("move.noReply") ?? CONTINUE_ELSEWHERE_COPY.blocked.noReply };
  const unanswered = continueElsewhereUnansweredPrompts({
    read,
    model: input.model,
    sourceLabel: input.source.label,
    now: input.now ?? new Date(),
  });
  if (unanswered === null)
    return {
      ok: false,
      message: t?.("move.promptTooLong") ?? CONTINUE_ELSEWHERE_COPY.blocked.promptTooLong,
    };
  const state = withUnansweredPrompts(input.state, unanswered);
  if (state === "too-many") {
    return {
      ok: false,
      message:
        t?.("move.tooMany", { max: CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS }) ??
        CONTINUE_ELSEWHERE_COPY.blocked.tooManyFollowUps(CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS),
    };
  }
  const built = buildCarriedThreadHistory({
    messages: read.messages,
    proposedPlans: read.proposedPlans,
    turnOutcomes: read.turnOutcomes,
    boundaryMessageId: boundary.id,
    source: carriedForkSource({
      machineLabel: input.source.label,
      threadTitle: read.thread.title,
      threadId: input.source.threadId,
      environmentId: input.source.environmentId,
      targetMachineLabel: input.targetLabel,
      tasks: input.tasks,
    }),
    model: input.model,
    // The brief: a moved thread starts asking before it acts (the target enforces it too).
    runtimeMode: "approval-required",
    interactionMode: read.thread.interactionMode,
    ...(read.thread.tokenMode !== undefined ? { tokenMode: read.thread.tokenMode } : {}),
    move: { state },
  });
  return built.ok ? built : { ok: false, message: built.message };
}

/** The queue with the unanswered prompts first: they were sent before anything queued now. */
function withUnansweredPrompts(
  state: CarriedThreadState | undefined,
  prompts: ReadonlyArray<CarriedQueuedFollowUp>,
): CarriedThreadState | undefined | "too-many" {
  if (prompts.length === 0) return state;
  const queued = state?.followUpQueue?.entries ?? [];
  if (prompts.length + queued.length > CARRIED_THREAD_MAX_QUEUED_FOLLOW_UPS) return "too-many";
  return {
    ...state,
    followUpQueue: {
      entries: [...prompts, ...queued] as never,
      hold: state?.followUpQueue?.hold ?? null,
    },
  };
}

/** The `workspace` start for an export, or why the checkout can't travel. */
export function continueElsewhereWorkspace(
  delivery: Pick<ProjectCopyDelivery, "result" | "transfers">,
  t?: ProjectToolsTranslator,
): WorkspaceStart | string {
  const { result, transfers } = delivery;
  if (result.workingTree.hasConflicts)
    return t?.("move.conflicts") ?? CONTINUE_ELSEWHERE_COPY.blocked.conflicts;
  // The export leaves changed LFS files out of the patch; a move must not arrive without them.
  const lfsLeftOut = (result.skipped ?? []).flatMap((entry) =>
    entry.kind === "changes-patch" && entry.reason.startsWith(PROJECT_EXPORT_SKIPPED_LFS_PREFIX)
      ? [entry.reason.slice(PROJECT_EXPORT_SKIPPED_LFS_PREFIX.length)]
      : [],
  );
  if (lfsLeftOut.length > 0) {
    const paths = lfsLeftOut.slice(0, 5).join(", ");
    return (
      t?.("move.lfsUncommitted", { paths }) ?? CONTINUE_ELSEWHERE_COPY.blocked.lfsUncommitted(paths)
    );
  }
  const commit = result.repository.headOid;
  if (!result.repository.isGitRepository || commit === null) {
    return t?.("move.noCommit") ?? CONTINUE_ELSEWHERE_COPY.blocked.detachedUnborn;
  }
  const commitsTransferId = transfers["commits-bundle"] ?? null;
  return {
    kind: "workspace",
    workspace: {
      commit: commit as never,
      branch:
        result.repository.isDetached || result.repository.branch === null
          ? null
          : (result.repository.branch as never),
      commitsTransferId: commitsTransferId as never,
      unpushedCommitCount: commitsTransferId === null ? 0 : result.pushedState.unpushedCommitCount,
      changesTransferId: (transfers["changes-patch"] ?? null) as never,
      attachmentsTransferId: (transfers["thread-attachments"] ?? null) as never,
      stagedTransferId: (transfers["staged-patch"] ?? null) as never,
    },
  };
}

export {
  carryOverContinueElsewhere,
  type ContinueElsewhereCarryOverInput,
  type ContinueElsewherePullRequest,
  type ContinueElsewhereWatch,
  listContinueElsewhereLinkedTasks,
  movedTaskLinks,
} from "./continueElsewhereCarryOver.ts";

export function startContinueElsewhere(input: StartContinueElsewhereInput): ContinueElsewhereRun {
  const { source, target, translate } = input;
  const cancelController = new AbortController();
  let progress: ContinueElsewhereProgress = { phase: "reading", uploadedBytes: 0, totalBytes: 0 };
  let sentToTarget = false;
  let cancelCopy: (() => void) | null = null;
  const emit = (patch: Partial<ContinueElsewhereProgress>) => {
    progress = { ...progress, ...patch };
    try {
      input.onProgress?.(progress);
    } catch {
      // A listener's failure must not stop the move.
    }
  };
  const forkKey = input.retry?.forkKey ?? input.mintForkKey();

  /** One request to the target; an outcome that may have landed keeps it for "Try again". */
  const create = async (request: ThreadForkCarriedInput): Promise<ThreadForkResult> => {
    emit({ phase: "creating" });
    sentToTarget = true;
    const outcome = await input.forkCarried(request);
    if (outcome.status === "succeeded") return outcome.result;
    const described = describeThreadForkFailure(outcome);
    // The target may hold this request (an answer that never came, a connection not ready yet,
    // an attempt still running there): send it again as it is, so the target answers with what
    // it made. Any other retryable refusal starts afresh under a new key.
    const mayHaveLanded =
      outcome.status === "uncertain" ||
      (outcome.status === "refused" && outcome.awaiting) ||
      (outcome.status === "failed" &&
        outcome.reason !== "idempotency-conflict" &&
        outcome.attempt === "running");
    throw new MoveFailure(
      described.message,
      outcome.status === "failed" ? outcome.detail : null,
      mayHaveLanded
        ? { forkKey, sent: request }
        : described.canRetry
          ? { forkKey: input.mintForkKey(), sent: null }
          : null,
    );
  };

  /**
   * Exports the thread's checkout on the source and uploads it to the target (`startProjectCopy`
   * with `deliver`), then hands the `workspace` start to `send`, the step that consumes the
   * transfers on the target.
   */
  const exportAndDeliver = async <T>(
    history: CarriedThreadHistory,
    attachmentIds: ReadonlyArray<string>,
    send: (start: WorkspaceStart) => Promise<T>,
  ): Promise<{ readonly value: T; readonly warnings: ReadonlyArray<string> }> => {
    let delivered: { readonly value: T } | null = null;
    let failure: MoveFailure | null = null;
    let warnings: ReadonlyArray<string> = [];
    const copy = startProjectCopy({
      io: input.io,
      plan: {
        title: history.source.threadTitle,
        source: {
          kind: "export",
          environmentId: source.environmentId,
          label: source.label,
          projectId: source.projectId,
          checkoutPath: source.checkoutPath,
          // Staged and unstaged changes arrive apart.
          stagedChanges: true,
          ...(attachmentIds.length === 0
            ? {}
            : {
                threadAttachments: {
                  threadId: source.threadId,
                  attachmentIds: attachmentIds as never,
                },
              }),
        },
        // Not imported: the fork claims the transfers (`deliver`); path and separator are unused.
        target: { environmentId: target.environmentId, label: target.label, pathSeparator: "/" },
        destinationPath: "/",
        choices: {
          mode: "clone",
          bringCommits: true,
          bringChanges: true,
          ignoredPaths: [],
          copySettings: false,
          copyAvatar: false,
        },
        expectedCanonicalKey: null,
        setup: null,
        followUpThread: null,
        origin: { kind: "user", sourceLabel: null, proposalId: null },
        sendFilesFallback: false,
      },
      onProgress: (copyProgress: ProjectCopyProgress) => {
        if (copyProgress.phase === "upload") {
          emit({
            phase: "uploading",
            uploadedBytes: copyProgress.uploadedBytes,
            totalBytes: copyProgress.totalBytes,
          });
        } else if (copyProgress.phase === "acquire" || copyProgress.phase === "export") {
          if (progress.phase !== "uploading") emit({ phase: "packing" });
        }
      },
      deliver: async (delivery) => {
        warnings = delivery.warnings;
        const start = continueElsewhereWorkspace(delivery, translate?.());
        if (typeof start === "string") {
          failure = new MoveFailure(start, null, null);
          throw new ProjectCopyDeliveryError("export-failed", start);
        }
        try {
          delivered = { value: await send(start) };
        } catch (error) {
          failure =
            error instanceof MoveFailure
              ? error
              : new MoveFailure(
                  errorMessage(error, translate?.()("move.failed") ?? "The move failed."),
                  null,
                  null,
                );
          throw new ProjectCopyDeliveryError("import-rejected", failure.message);
        }
      },
    });
    cancelCopy = copy.cancel;
    const outcome = await copy.done;
    cancelCopy = null;
    const sent = delivered as { readonly value: T } | null;
    if (sent !== null) return { value: sent.value, warnings };
    if (failure !== null) throw failure;
    if (outcome.progress.phase === "cancelled") throw new MoveCancelled();
    const error = outcome.progress.error;
    throw new MoveFailure(
      error?.message ?? translate?.()("move.notSent") ?? "The work couldn't be sent.",
      null,
      error?.code === "too-large" ? null : { forkKey, sent: null },
    );
  };

  /** One step: the thread is made with its files, in one request. */
  const exportAndCreate = (history: CarriedThreadHistory, attachmentIds: ReadonlyArray<string>) =>
    exportAndDeliver(history, attachmentIds, async (start) => {
      const request: ThreadForkCarriedInput = {
        forkKey,
        projectId: target.projectId,
        destination: { kind: "new-worktree", start },
        history,
      };
      // The export's own strings, checked against the target's schema before anything goes.
      if (!isCarriedInput(request)) {
        throw new MoveFailure(
          translate?.()("move.unsendable") ?? CONTINUE_ELSEWHERE_COPY.unsendable,
          null,
          null,
        );
      }
      return { result: await create(request), workspace: start.workspace };
    });

  /**
   * Two steps, the second: the files of a thread the target already opened. Any failure puts
   * that thread in Trash there; the original was never touched.
   */
  const exportAndArrive = async (
    history: CarriedThreadHistory,
    attachments: ReadonlyArray<CarriedThreadAttachment>,
    opened: ThreadForkResult,
    arrive: NonNullable<StartContinueElsewhereInput["forkCarriedArrive"]>,
  ) => {
    try {
      return await exportAndDeliver(
        history,
        attachments.map((attachment) => attachment.id),
        async (start) => {
          const request = { forkKey, workspace: start.workspace, attachments };
          if (!isArriveInput(request)) {
            throw new MoveFailure(
              translate?.()("move.unsendable") ?? CONTINUE_ELSEWHERE_COPY.unsendable,
              null,
              null,
            );
          }
          emit({ phase: "arriving" });
          const arrived = await arrive(request);
          if (arrived.status === "failed") {
            throw new MoveFailure(arrived.message, arrived.detail, null);
          }
          // The thread as it is now: in its new worktree.
          const result: ThreadForkResult = {
            ...opened,
            checkout: {
              kind: "new-worktree",
              worktreeId: arrived.result.worktreeId,
              worktreePath: arrived.result.worktreePath,
              branch: arrived.result.branch,
              start: "base-ref",
              baseRef: start.workspace.branch ?? start.workspace.commit,
            },
          };
          return { result, workspace: start.workspace };
        },
      );
    } catch (error) {
      const failure =
        error instanceof MoveFailure
          ? error
          : error instanceof MoveCancelled
            ? new MoveFailure(translate?.()("move.stopped") ?? "The move was stopped.", null, null)
            : new MoveFailure(
                errorMessage(
                  error,
                  translate?.()("move.filesNotSent") ?? "The files couldn't be sent.",
                ),
                null,
                null,
              );
      let discarded = false;
      try {
        await input.discardOnTarget?.(opened.threadId);
        discarded = input.discardOnTarget !== undefined;
      } catch {
        // Left there, blocked: the user can discard it themselves.
      }
      // A new move starts afresh from the original: this one's thread there is gone.
      const afterSwitch = new MoveFailure(failure.message, failure.detail, null);
      afterSwitch.afterSwitch = { threadId: opened.threadId, discarded };
      throw afterSwitch;
    }
  };

  const run = async (): Promise<ContinueElsewhereOutcome> => {
    emit({ phase: "reading" });
    let read: CarriedForkSourceRead;
    try {
      read = await input.readSource(cancelController.signal);
    } catch (error) {
      if (cancelController.signal.aborted) throw new MoveCancelled();
      throw new MoveFailure(
        errorMessage(
          error,
          translate?.()("move.failedRead") ?? "The conversation couldn't be read.",
        ),
        null,
        {
          forkKey,
          sent: input.retry?.sent ?? null,
        },
      );
    }
    if (cancelController.signal.aborted) throw new MoveCancelled();
    const arrive = input.forkCarriedArrive;
    let created: {
      readonly value: {
        readonly result: ThreadForkResult;
        readonly workspace: ThreadForkCarriedWorkspace | null;
      };
      readonly warnings: ReadonlyArray<string>;
    };
    const retried = input.retry?.sent ?? null;
    const retriedArriving =
      retried?.destination.kind === "new-worktree" && retried.destination.start.kind === "arriving";
    if (retried !== null && !retriedArriving) {
      // The target may hold this exact request: it answers with the thread it made, if any.
      const start = retried.destination.kind === "new-worktree" ? retried.destination.start : null;
      created = {
        value: {
          result: await create(retried),
          workspace: start?.kind === "workspace" ? start.workspace : null,
        },
        warnings: [],
      };
    } else {
      let history: CarriedThreadHistory;
      if (retried !== null) {
        history = retried.history;
      } else {
        const sourceProviders = input.sourceProviders();
        const model = carriedForkModel(read.thread.modelSelection, sourceProviders);
        if (model === null) {
          throw new MoveFailure(
            translate?.()("move.providerOff") ?? "This thread's provider is not turned on here.",
            null,
            null,
          );
        }
        const state = buildContinueElsewhereState({
          thread: read.thread,
          sourceProviders,
          now: input.now(),
        });
        const tasks = await (input.linkedTasks?.() ?? Promise.resolve([])).catch(() => []);
        if (cancelController.signal.aborted) throw new MoveCancelled();
        const built = buildContinueElsewhereHistory(
          {
            read,
            source,
            targetLabel: target.label,
            model,
            state,
            tasks,
            now: input.now(),
          },
          translate?.(),
        );
        if (!built.ok) throw new MoveFailure(built.message, null, null);
        history = built.history;
      }
      const carried = continueElsewhereAttachments(history);
      // Too large for the way it goes: said now, before anything is packed or sent.
      const tooLarge = await input
        .checkSize?.({ attachmentBytes: carried.bytes })
        .catch(() => null);
      if (cancelController.signal.aborted) throw new MoveCancelled();
      if (tooLarge) throw new MoveFailure(tooLarge, null, null);
      if (arrive === undefined) {
        created = await exportAndCreate(
          history,
          carried.attachments.map((attachment) => attachment.id),
        );
      } else {
        // Two steps: the conversation first, so the user is on the thread at once.
        const opening: ThreadForkCarriedInput = {
          forkKey,
          projectId: target.projectId,
          destination: { kind: "new-worktree", start: { kind: "arriving" } },
          history,
        };
        if (!isCarriedInput(opening)) {
          throw new MoveFailure(
            translate?.()("move.unsendable") ?? CONTINUE_ELSEWHERE_COPY.unsendable,
            null,
            null,
          );
        }
        const opened = await create(opening);
        try {
          input.onCreated?.(opened);
        } catch {
          // Opening the thread is the caller's; its files still follow.
        }
        created = await exportAndArrive(history, carried.attachments, opened, arrive);
      }
    }
    const { result, workspace } = created.value;
    // The target answered with the thread, its worktree and its files: the move is verified.
    // Only now is the original marked as moved (and archived).
    if (arrive === undefined || (retried !== null && !retriedArriving)) {
      try {
        input.onCreated?.(result);
      } catch {
        // Opening the thread is the caller's; the original is still marked.
      }
    }
    emit({ phase: "marking" });
    let notMarkedReason: string | null = null;
    try {
      await input.recordOnSource({
        type: "thread.continuation.record",
        commandId: CommandId.make(input.uuid()),
        threadId: source.threadId,
        continuation: {
          schemaVersion: 1,
          machineLabel: target.label.slice(0, 120) || "Another machine",
          targetEnvironmentId: target.environmentId,
          targetThreadId: result.threadId,
          workspace:
            workspace === null
              ? null
              : {
                  commit: workspace.commit,
                  branch: workspace.branch,
                  unpushedCommitCount: workspace.unpushedCommitCount,
                  changes: workspace.changesTransferId !== null,
                },
        },
        createdAt: input.now().toISOString(),
      } as ThreadContinuationRecordCommand);
    } catch (error) {
      notMarkedReason = errorMessage(
        error,
        translate?.()("move.connectionChanged") ?? "the connection changed",
      );
    }
    const carriedOver = await (
      input.carryOver?.(result, { sourceMarked: notMarkedReason === null }) ?? Promise.resolve([])
    ).catch((error: unknown) => [
      errorMessage(
        error,
        translate?.()("move.someLinks") ?? "Some links of the thread stayed on this machine.",
      ),
    ]);
    emit({ phase: "done" });
    return {
      status: "moved",
      result,
      notMarkedReason,
      warnings: [...created.warnings, ...carriedOver],
    };
  };

  const done = run().catch((error: unknown): ContinueElsewhereOutcome => {
    if (error instanceof MoveCancelled) {
      emit({ phase: "cancelled" });
      return { status: "cancelled" };
    }
    emit({ phase: "failed" });
    if (error instanceof MoveFailure) {
      return {
        status: "failed",
        message: error.message,
        detail: error.detail,
        retry: error.retry,
        ...(error.afterSwitch === null ? {} : { afterSwitch: error.afterSwitch }),
      };
    }
    return {
      status: "failed",
      message: errorMessage(error, translate?.()("move.failed") ?? "The move failed."),
      detail: null,
      retry: { forkKey, sent: null },
    };
  });

  return {
    done,
    cancel: () => {
      if (sentToTarget) return;
      cancelController.abort();
      cancelCopy?.();
    },
  };
}

class MoveCancelled extends Error {}
