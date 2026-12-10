/**
 * A fork carried from another node (`threads.forkCarried`, docs/thread-forks.md).
 *
 * The client read a thread's conversation from its own node and carries it here. This node never
 * contacts the source node and nothing carried grants anything: the caller's own role here was
 * checked before this module runs, and the source fields are display-only provenance (they land
 * in the fork's `origin` and title, never in a lookup, an authorization or a network request).
 *
 * The request is checked (size, counts, shape, times, turn structure) before anything is read or
 * written. Acceptance then fetches the branch fresh from this node's own `origin` and checks it
 * holds the commit the source checkout is at (before taking a fork permit), plans the destination
 * from that commit with this node's own rules (`planCheckout`: its worktree root, branch prefix
 * and workspace access policy), and records the fork in the `thread_forks` ledger with the
 * carried history in its plan, before the run starts. From there the fork runs and recovers like any other: it
 * skips the provider copy (a carried fork always continues by context handoff, built here from
 * the carried messages) and publishes through `thread.fork.create`, where the carried text enters
 * only as inherited user and assistant messages.
 *
 * Loaded through `import()` by `ThreadForkLive` with the first carried fork. Boot-path modules
 * are type-only imports here: the layer hands its services and helpers over (`CarriedForkDeps`),
 * so this chunk imports no module of the server's boot path.
 *
 * @module carriedFork
 */
import {
  CARRIED_THREAD_HISTORY_MAX_BYTES,
  CARRIED_THREAD_HISTORY_MAX_MESSAGES,
  CARRIED_THREAD_HISTORY_MAX_PLANS,
  CARRIED_THREAD_HISTORY_MAX_TURN_OUTCOMES,
  CARRIED_THREAD_MAX_ATTACHMENTS,
  type CarriedThreadAttachment,
  CarriedThreadHistory,
  type CarriedThreadState,
  type ChatAttachment,
  MessageId,
  type ModelSelection,
  type OrchestrationMessage,
  type OrchestrationProjectShell,
  type OrchestrationProposedPlan,
  type OrchestrationThread,
  type ProjectId,
  ProviderInstanceId,
  type ServerSettings,
  ThreadForkCarriedArriveInput,
  type ThreadForkCarriedArriveRequest,
  type ThreadForkCarriedArriveResult,
  ThreadForkCarriedDestination,
  type ThreadForkCarriedPublicationState,
  type ThreadForkCarriedWorkspace,
  type ThreadForkAttemptState,
  type ThreadForkCarriedRequest,
  type ThreadForkCreateCommand,
  type ThreadForkDestination,
  IsoDateTime,
  ThreadForkError,
  type ThreadForkErrorReason,
  type ThreadForkKey,
  type ThreadForkOrigin,
  type ThreadForkResult,
  ThreadId,
  TrimmedNonEmptyString,
  type TurnId,
  WorktreeId,
} from "@ryco/contracts";
import {
  carriedForkRemoteBranch,
  carriedThreadAttachments,
  pickCarriedForkInstance,
} from "@ryco/shared/carriedFork";
import { pausedCauseKey } from "@ryco/shared/queueHold";
import {
  carriedForkSourceThreadId,
  inheritedItemId,
  threadFilesArriving,
} from "@ryco/shared/threadFork";
import { Cause, Effect, Exit, Option, Schema } from "effect";

import type { GitWorkflowServiceShape } from "../git/GitWorkflowService.ts";
import type { ProjectionSnapshotQueryShape } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type {
  ProjectionRepositoryError,
  ThreadForkRepositoryError,
} from "../persistence/Errors.ts";
import type {
  ThreadForkArrivalRow,
  ThreadForkRepositoryShape,
} from "../persistence/Services/ThreadForks.ts";
import type { deriveProviderInstanceConfigMap } from "../provider/Layers/ProviderInstanceRegistryHydration.ts";
import type { ServerSettingsShape } from "../serverSettings.ts";
import type { canonicalJson, sha256Hex } from "../canonicalJson.ts";
import type { ChatFoldersShape } from "../project/chatFolders.ts";
import {
  GitCommitOid,
  type ThreadForkCheckoutPlan,
  type ThreadForkFailure,
  type threadForkIdentity,
  type ThreadForkLedgerRow,
} from "./forkLedger.ts";
import type { finalizeForkPublication, forkThreadTitle } from "./forkPlan.ts";
import type { plannedOutcome, ThreadForkRunError } from "./Layers/ThreadFork.ts";
import {
  carriedAttachmentCopy,
  publishCarriedAttachments,
  removeCarriedAttachments,
} from "./carriedAttachments.ts";
import {
  CARRIED_LFS_MISSING_MESSAGE,
  type CarriedWorkspaceGit,
  carriedWorkspaceClaimId,
  CarriedWorkspaceRefusal,
  commitUsesLfs,
  gitLfsAvailable,
  prepareCarriedWorkspace,
} from "./carriedWorkspace.ts";

/** How far ahead of this node's clock a carried time may be (another machine's clock). */
export const CARRIED_FORK_CLOCK_SKEW_MS = 5 * 60 * 1000;

/** What a carried fork needs from `ThreadForkLive`, handed over so this chunk imports no boot value. */
export interface CarriedForkDeps {
  /**
   * Joins or starts the attempt for a key, as `fork` does (`ThreadForkLive`). The acceptance's
   * outer effect runs before the attempt takes a fork permit; the effect it returns, under it.
   */
  readonly join: (
    forkKey: string,
    acceptance: (
      digest: string,
    ) => Effect.Effect<Effect.Effect<ThreadForkLedgerRow, ThreadForkRunError>, ThreadForkRunError>,
    digest: string,
  ) => Effect.Effect<ThreadForkResult, ThreadForkError>;
  readonly attemptState: (forkKey: ThreadForkKey) => Effect.Effect<ThreadForkAttemptState>;
  readonly now: () => Date;
  readonly forkError: (
    reason: ThreadForkErrorReason,
    message: string,
    retryable?: boolean,
  ) => ThreadForkRunError;
  readonly conflictError: () => ThreadForkRunError;
  /** The layer's destination planner, as a fork of a local thread uses it. */
  readonly planCheckout: (input: {
    readonly destination: ThreadForkDestination;
    readonly identity: ReturnType<typeof threadForkIdentity>;
    readonly settings: ServerSettings;
    readonly project: OrchestrationProjectShell;
    readonly source: {
      readonly id: ThreadId;
      readonly title: string;
      readonly worktreeId: WorktreeId | null;
      readonly worktreePath: string | null;
      readonly branch: string | null;
    };
    readonly boundary: null;
  }) => Effect.Effect<ThreadForkCheckoutPlan, ThreadForkRunError | ProjectionRepositoryError>;
  readonly deletePinRefs: (
    checkout: ThreadForkCheckoutPlan,
    forkThreadId: ThreadId,
  ) => Effect.Effect<void>;
  readonly readRow: (
    forkKey: string,
  ) => Effect.Effect<ThreadForkLedgerRow | undefined, ThreadForkRepositoryError>;
  readonly ledger: Pick<
    ThreadForkRepositoryShape,
    "insertIfAbsent" | "setArrival" | "listArrivals"
  >;
  readonly snapshots: Pick<ProjectionSnapshotQueryShape, "getProjectShellById">;
  readonly serverSettings: Pick<ServerSettingsShape, "getSettings">;
  /** Absent when this node offers no chats without a project. */
  readonly chatFolders: Pick<ChatFoldersShape, "capability"> | undefined;
  /**
   * `prefetchWorktreeBase` fetches `origin/<branch>` with this node's own remote and credentials;
   * `isAncestorCommit` checks the fetched branch holds the carried commit.
   */
  readonly gitWorkflow: Pick<GitWorkflowServiceShape, "prefetchWorktreeBase" | "isAncestorCommit">;
  /**
   * A carried workspace (`workspace` start): this node's project copy transfers and git. Absent
   * where the node cannot take one; such a request is refused before anything is written.
   */
  readonly workspace:
    | {
        readonly claimTransfers: (input: {
          readonly claimId: string;
          readonly transfers: ReadonlyArray<{
            readonly transferId: string;
            readonly purpose:
              | "commits-bundle"
              | "changes-patch"
              | "staged-patch"
              | "thread-attachments";
          }>;
        }) => Effect.Effect<
          ReadonlyArray<{ readonly transferId: string; readonly path: string }>,
          Error
        >;
        /** Deletes the claimed files; never fails. */
        readonly releaseTransfers: (claimId: string) => Effect.Effect<void>;
        /** Where this node stores chat attachments: a moved thread's arrive there. */
        readonly attachmentsDir: string;
        readonly git: CarriedWorkspaceGit;
        /** Fetches `origin` in `cwd` with this node's own remote and credentials. */
        readonly fetchOrigin: (cwd: string) => Effect.Effect<void, Error>;
        readonly pinRefs: (forkThreadId: ThreadId) => {
          readonly base: string;
          readonly checkpoint: string;
          readonly staged: string;
        };
        /** Deletes the fork's pin refs in `cwd`; never fails. */
        readonly deletePins: (cwd: string, forkThreadId: ThreadId) => Effect.Effect<void>;
      }
    | undefined;
  readonly nowIso: () => string;
  readonly helpers: {
    readonly threadForkIdentity: typeof threadForkIdentity;
    readonly canonicalJson: typeof canonicalJson;
    readonly sha256Hex: typeof sha256Hex;
    readonly deriveProviderInstanceConfigMap: typeof deriveProviderInstanceConfigMap;
    readonly finalizeForkPublication: typeof finalizeForkPublication;
    readonly forkThreadTitle: typeof forkThreadTitle;
    readonly plannedOutcome: typeof plannedOutcome;
    readonly isChatProject: (project: OrchestrationProjectShell) => boolean;
  };
}

/**
 * `ThreadFork.forkCarried`: checks the request, answers a refusal with what the ledger holds for
 * its key, and otherwise joins or starts the attempt with the carried acceptance.
 */
export const forkCarried = (
  input: ThreadForkCarriedRequest,
  deps: CarriedForkDeps,
): Effect.Effect<ThreadForkResult, ThreadForkError> => {
  const checked = checkCarriedForkRequest(input, deps.now().getTime(), deps);
  if (checked.kind === "refused") {
    return Effect.flatMap(deps.attemptState(input.forkKey), (attempt) =>
      Effect.fail(new ThreadForkError({ ...checked.failure, attempt })),
    );
  }
  return deps.join(
    input.forkKey,
    (digest) => acceptCarriedFork(deps, checked.request, digest),
    checked.digest,
  );
};

/** A carried fork request that passed every check, its times clamped to this node's clock. */
export interface CarriedForkRequest {
  readonly forkKey: ThreadForkKey;
  readonly projectId: ProjectId | null;
  readonly destination: ThreadForkCarriedDestination;
  /** The branch on `origin` a `new-worktree` starts from; null for `new-chat`. */
  readonly remoteBranch: string | null;
  /** The commit on that branch a `new-worktree` starts from; null for `new-chat`. */
  readonly commit: string | null;
  /** The carried workspace of a `workspace` start; null otherwise. */
  readonly workspace: ThreadForkCarriedWorkspace | null;
  /** An `arriving` start: a move whose files follow (`arriveCarriedFork`). */
  readonly arriving: boolean;
  readonly history: CarriedThreadHistory;
}

type CarriedRefusal = Pick<ThreadForkFailure, "reason" | "message" | "retryable">;

export type CarriedForkCheck =
  | { readonly kind: "accepted"; readonly request: CarriedForkRequest; readonly digest: string }
  | { readonly kind: "refused"; readonly failure: CarriedRefusal };

const refuse = (reason: ThreadForkErrorReason, message: string): CarriedForkCheck => ({
  kind: "refused",
  failure: { reason, message, retryable: false },
});

const TOO_LARGE_MESSAGE =
  "This conversation is too long to continue on another machine. Fork from an earlier reply.";

/** UTF-8 bytes of `value` as JSON, or null when it cannot be written as JSON. */
function encodedJsonBytes(value: unknown): number | null {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? null : Buffer.byteLength(json, "utf8");
  } catch {
    return null;
  }
}

/** The length of `value[key]` when it is an array; checked before the history is decoded. */
function arrayLength(value: unknown, key: string): number {
  if (typeof value !== "object" || value === null) return 0;
  const entry = (value as Record<string, unknown>)[key];
  return Array.isArray(entry) ? entry.length : 0;
}

const decodeDestination = Schema.decodeUnknownExit(ThreadForkCarriedDestination, {
  onExcessProperty: "error",
});

const decodeHistory = Schema.decodeUnknownExit(CarriedThreadHistory, {
  onExcessProperty: "error",
});

/** The first lines of a decode failure, for the error message. */
function decodeDetail(cause: unknown): string {
  const text = String(cause).split("\n").slice(0, 3).join(" ").trim();
  return text.length > 300 ? `${text.slice(0, 297)}...` : text;
}

/**
 * Checks a carried fork request before anything is read or written: the destination's shape,
 * the payload's size and counts, then the history's shape (unknown keys refused) and structure.
 * Times at most `CARRIED_FORK_CLOCK_SKEW_MS` ahead of `nowMs` are clamped to it; later ones are
 * refused. Pure apart from the digest helper.
 */
export function checkCarriedForkRequest(
  input: ThreadForkCarriedRequest,
  nowMs: number,
  deps: Pick<CarriedForkDeps, "helpers" | "workspace">,
): CarriedForkCheck {
  // The destination is the size of a few words: its shape is checked before anything else.
  const decodedDestination = decodeDestination(input.destination);
  if (Exit.isFailure(decodedDestination)) {
    return refuse("destination-unavailable", "The fork's destination is not valid.");
  }
  const destination = decodedDestination.value;
  let remoteBranch: string | null = null;
  let commit: string | null = null;
  let workspace: ThreadForkCarriedWorkspace | null = null;
  let arriving = false;
  if (destination.kind === "new-worktree" && destination.start.kind === "workspace") {
    if (input.projectId === null) {
      return refuse("destination-unavailable", "Pick a project on this machine for the thread.");
    }
    if (deps.workspace === undefined) {
      return refuse("unavailable", "This machine can't take a thread with its files. Update it.");
    }
    workspace = destination.start.workspace;
    commit = workspace.commit;
  } else if (destination.kind === "new-worktree" && destination.start.kind === "arriving") {
    if (input.projectId === null) {
      return refuse("destination-unavailable", "Pick a project on this machine for the thread.");
    }
    if (deps.workspace === undefined) {
      return refuse("unavailable", "This machine can't take a thread with its files. Update it.");
    }
    arriving = true;
  } else if (destination.kind === "new-worktree") {
    const start = destination.start;
    if (start.kind !== "base-ref") return refuse("destination-unavailable", "Unknown start.");
    commit = start.commit;
    if (input.projectId === null) {
      return refuse("destination-unavailable", "Pick a project on this machine for the fork.");
    }
    remoteBranch = carriedForkRemoteBranch(start.baseRef);
    if (remoteBranch === null) {
      return refuse(
        "base-ref-invalid",
        "Only a branch pushed to origin can start the fork's worktree on another machine.",
      );
    }
  } else if (input.projectId !== null) {
    return refuse("destination-unavailable", "A chat without a project forks into a new chat.");
  }

  const bytes = encodedJsonBytes(input.history);
  if (bytes === null) return refuse("history-invalid", "The carried conversation is not valid.");
  if (bytes > CARRIED_THREAD_HISTORY_MAX_BYTES)
    return refuse("history-too-large", TOO_LARGE_MESSAGE);
  if (
    arrayLength(input.history, "messages") > CARRIED_THREAD_HISTORY_MAX_MESSAGES ||
    arrayLength(input.history, "proposedPlans") > CARRIED_THREAD_HISTORY_MAX_PLANS ||
    arrayLength(input.history, "turnOutcomes") > CARRIED_THREAD_HISTORY_MAX_TURN_OUTCOMES
  ) {
    return refuse("history-too-large", TOO_LARGE_MESSAGE);
  }
  const decoded = decodeHistory(input.history);
  if (Exit.isFailure(decoded)) {
    return refuse(
      "history-invalid",
      `The carried conversation is not valid: ${decodeDetail(decoded.cause)}`,
    );
  }
  const history = decoded.value;
  const attachmentCount = carriedThreadAttachments(history).length;
  if (workspace === null && !arriving && (history.state !== undefined || attachmentCount > 0)) {
    return refuse(
      "history-invalid",
      "Only a thread moved with its files carries its attachments and state.",
    );
  }
  if (attachmentCount > CARRIED_THREAD_MAX_ATTACHMENTS) {
    return refuse("history-too-large", TOO_LARGE_MESSAGE);
  }
  const structure = checkHistoryStructure(history, nowMs);
  if (structure.kind === "refused") return structure;
  return {
    kind: "accepted",
    request: {
      forkKey: input.forkKey,
      projectId: input.projectId,
      destination,
      remoteBranch,
      commit,
      workspace,
      arriving,
      history: structure.history,
    },
    // The history as sent, before its times were clamped: a retry of the same request matches.
    // A key used for a local fork never matches it, nor the same key with another conversation.
    digest: deps.helpers.sha256Hex(
      deps.helpers.canonicalJson({
        kind: "carried",
        projectId: input.projectId,
        destination,
        history,
      }),
    ),
  };
}

/**
 * The carried conversation's structure: it ends at a reply of a turn that completed, every reply
 * names its turn, a turn's messages are contiguous, times never go backwards, and outcomes and
 * plans name carried turns. Returns the history with its times clamped to `nowMs`.
 */
function checkHistoryStructure(
  history: CarriedThreadHistory,
  nowMs: number,
):
  | { readonly kind: "accepted"; readonly history: CarriedThreadHistory }
  | Extract<CarriedForkCheck, { readonly kind: "refused" }> {
  const invalid = (detail: string) =>
    refuse("history-invalid", `The carried conversation is not valid: ${detail}`) as Extract<
      CarriedForkCheck,
      { readonly kind: "refused" }
    >;
  const latest = nowMs + CARRIED_FORK_CLOCK_SKEW_MS;
  let tooLate: string | null = null;
  const clamp = (time: string): string => {
    const ms = Date.parse(time);
    if (!Number.isFinite(ms)) {
      tooLate ??= `'${time}' is not a time`;
      return time;
    }
    if (ms > latest) tooLate ??= `'${time}' is in the future`;
    return new Date(Math.min(ms, nowMs)).toISOString();
  };

  const messages = history.messages.map((message) => ({
    ...message,
    createdAt: clamp(message.createdAt),
  }));
  const proposedPlans = history.proposedPlans.map((plan) => ({
    ...plan,
    createdAt: clamp(plan.createdAt),
    implementedAt: plan.implementedAt === null ? null : clamp(plan.implementedAt),
  }));
  const state = history.state === undefined ? undefined : clampCarriedState(history.state, clamp);
  if (tooLate !== null) return invalid(tooLate);

  const boundary = messages.at(-1);
  if (boundary === undefined || boundary.role !== "assistant" || boundary.turnId === null) {
    return invalid("it must end with a reply of the agent.");
  }
  const repliedTurns = new Set<string>();
  const leftTurns = new Set<string>();
  let currentTurn: string | null = null;
  let previousTime = "";
  for (const message of messages) {
    if (message.createdAt < previousTime) return invalid("its messages are out of order.");
    previousTime = message.createdAt;
    if (message.role === "assistant") {
      if (message.turnId === null) return invalid("a reply names no turn.");
      repliedTurns.add(message.turnId);
    }
    if (message.turnId === null) continue;
    if (message.turnId !== currentTurn) {
      if (leftTurns.has(message.turnId)) return invalid("a turn's messages are not together.");
      if (currentTurn !== null) leftTurns.add(currentTurn);
      currentTurn = message.turnId;
    }
  }
  const outcomeTurns = new Set<string>();
  for (const outcome of history.turnOutcomes) {
    if (!repliedTurns.has(outcome.turnId) || outcomeTurns.has(outcome.turnId)) {
      return invalid("a turn outcome names no carried turn, or one twice.");
    }
    if (outcome.turnId === boundary.turnId) {
      return invalid("the picked reply's turn did not complete.");
    }
    outcomeTurns.add(outcome.turnId);
  }
  const carriedTurns = new Set(
    messages.flatMap((message) => (message.turnId === null ? [] : [message.turnId])),
  );
  for (const plan of proposedPlans) {
    if (
      plan.turnId !== null ? !carriedTurns.has(plan.turnId) : plan.createdAt > boundary.createdAt
    ) {
      return invalid("a proposed plan is not part of the carried turns.");
    }
  }
  return {
    kind: "accepted",
    history: { ...history, messages, proposedPlans, ...(state === undefined ? {} : { state }) },
  };
}

/** A moved thread's state with its past times clamped (a snooze's wake time stays ahead). */
function clampCarriedState(
  state: CarriedThreadState,
  clamp: (time: string) => string,
): CarriedThreadState {
  return {
    ...state,
    ...(state.goal === undefined
      ? {}
      : { goal: { ...state.goal, createdAt: clamp(state.goal.createdAt) } }),
    ...(state.snooze === undefined
      ? {}
      : { snooze: { until: state.snooze.until, at: clamp(state.snooze.at) } }),
    ...(state.settlement === undefined
      ? {}
      : {
          settlement: {
            override: state.settlement.override,
            settledAt:
              state.settlement.settledAt === null ? null : clamp(state.settlement.settledAt),
          },
        }),
    ...(state.hiddenAt === undefined ? {} : { hiddenAt: clamp(state.hiddenAt) }),
    ...(state.followUpQueue === undefined
      ? {}
      : {
          followUpQueue: {
            ...state.followUpQueue,
            entries: state.followUpQueue.entries.map((entry) => ({
              ...entry,
              createdAt: clamp(entry.createdAt),
            })),
          },
        }),
  };
}

/** The four-digit position of a carried item: ids sort like the carried order. */
const position = (index: number) => String(index).padStart(4, "0");

/** The `thread.fork.create` draft of a carried conversation, before its outcome is final. */
function carriedPublication(input: {
  readonly deps: CarriedForkDeps;
  readonly request: CarriedForkRequest;
  readonly forkThreadId: ThreadId;
  readonly commandId: ThreadForkCreateCommand["commandId"];
  readonly projectId: ProjectId;
  readonly createdAt: string;
  readonly modelSelection: ModelSelection;
  readonly instanceByDriver: ReadonlyMap<string, string>;
  readonly checkout: ThreadForkCheckoutPlan;
  readonly origin: ThreadForkOrigin;
}) {
  const { history } = input.request;
  const { forkThreadId } = input;
  // A placeholder in a namespace no thread of this node can take (the decider refuses both a
  // thread created with such an id and a carried publication whose source is a thread here).
  // The source's own id stays in `origin`, display-only.
  const sourceThreadId = ThreadId.make(carriedForkSourceThreadId(forkThreadId));
  const inheritedId = (sourceItemId: string) =>
    inheritedItemId({ forkThreadId, sourceThreadId, sourceItemId });
  const copies = (attachments: ReadonlyArray<CarriedThreadAttachment>) =>
    attachments.flatMap((attachment) => {
      const copy = carriedAttachmentCopy(attachment, forkThreadId);
      return copy === null ? [] : [copy];
    });
  const messages = history.messages.map((message, index): OrchestrationMessage => ({
    id: MessageId.make(inheritedId(`carried-${position(index)}`)),
    role: message.role,
    text: message.text,
    ...(message.attachments === undefined ? {} : { attachments: copies(message.attachments) }),
    turnId: message.turnId,
    streaming: false,
    createdAt: message.createdAt,
    updatedAt: message.createdAt,
  }));
  const boundaryIndex = history.messages.length - 1;
  const boundary = history.messages[boundaryIndex]!;
  const sourceMessageId = MessageId.make(`carried-${position(boundaryIndex)}`);
  const sourceTurnId = boundary.turnId as TurnId;
  const proposedPlans = history.proposedPlans.map((plan, index): OrchestrationProposedPlan => ({
    id: inheritedId(`carried-plan-${position(index)}`),
    turnId: plan.turnId,
    planMarkdown: plan.planMarkdown,
    // A plan carried out after the picked reply counts as not carried out in the fork.
    implementedAt:
      plan.implementedAt !== null && plan.implementedAt <= boundary.createdAt
        ? plan.implementedAt
        : null,
    implementationThreadId: null,
    createdAt: plan.createdAt,
    updatedAt: plan.createdAt,
  }));
  const sourceTitle = history.source.threadTitle;
  // A move ("Continue on another computer"), its files with it or following.
  const move = input.request.workspace !== null || input.request.arriving;
  const outcome = input.deps.helpers.plannedOutcome(input.checkout, {
    kind: "handoff",
    reason: "no-native-session",
  });
  const draft: ThreadForkCreateCommand = {
    type: "thread.fork.create",
    commandId: input.commandId,
    threadId: forkThreadId,
    projectId: input.projectId,
    // A moved thread keeps its title (a user's rename included); a fork is named as one.
    title: move ? sourceTitle : input.deps.helpers.forkThreadTitle(sourceTitle),
    modelSelection: input.modelSelection,
    // A thread that arrives with its files continues in a fresh session that asks first.
    runtimeMode: move ? "approval-required" : history.runtimeMode,
    interactionMode: history.interactionMode,
    ...(history.tokenMode !== undefined ? { tokenMode: history.tokenMode } : {}),
    branch: null,
    worktreePath: null,
    createdAt: input.createdAt,
    sourceThreadId,
    sourceMessageId,
    sourceTurnId,
    worktreeId: null,
    newWorktree: null,
    messages,
    proposedPlans,
    activities: [],
    ...(history.state === undefined && !input.request.arriving
      ? {}
      : {
          carried: carriedPublicationState({
            state: history.state ?? {},
            filesArriving: input.request.arriving,
            machineLabel: history.source.machineLabel,
            threadModel: history.model,
            modelSelection: input.modelSelection,
            instanceByDriver: input.instanceByDriver,
            commandId: input.commandId,
            createdAt: input.createdAt,
            queuedMessageId: (index) =>
              MessageId.make(inheritedId(`carried-queue-${position(index)}`)),
            copies,
          }),
        }),
    forked: {
      schemaVersion: 1,
      sourceThreadId,
      sourceMessageId,
      sourceTurnId,
      sourceTitle,
      inheritedMessageCount: messages.length,
      ...(history.turnOutcomes.length > 0 ? { inheritedTurnOutcomes: history.turnOutcomes } : {}),
      providerContext: "handoff",
      checkout: outcome.checkout,
      notices: [],
      origin: input.origin,
    },
  };
  // A carried fork names no handoff reason: older clients could not decode a new one.
  const { handoffReason: _reason, ...withoutReason } = outcome;
  return {
    command: input.deps.helpers.finalizeForkPublication(draft, withoutReason, []),
    sourceThreadId,
    sourceMessageId,
    sourceTurnId,
    sourceTitle,
  };
}

/**
 * A moved thread's carried state as its publication records it. The goal is synchronized to the
 * new session as a person's update would be; a snooze already over is dropped; the queue arrives
 * held (the source's hold, else a pause naming the source machine), its entries asking first like
 * the thread, on this node's instance of the thread's driver (an entry of another driver takes the
 * thread's model).
 */
function carriedPublicationState(input: {
  readonly state: CarriedThreadState;
  /** Published before its files (`arriving` start): no turn until they are here. */
  readonly filesArriving: boolean;
  readonly machineLabel: string;
  readonly threadModel: CarriedThreadHistory["model"];
  readonly modelSelection: ModelSelection;
  readonly instanceByDriver: ReadonlyMap<string, string>;
  readonly commandId: ThreadForkCreateCommand["commandId"];
  readonly createdAt: string;
  readonly queuedMessageId: (index: number) => MessageId;
  readonly copies: (
    attachments: ReadonlyArray<CarriedThreadAttachment>,
  ) => ReadonlyArray<ChatAttachment>;
}): ThreadForkCarriedPublicationState {
  const { state, createdAt } = input;
  const queuedModelSelection = (model: CarriedThreadHistory["model"]): ModelSelection => {
    const instanceId =
      model.driver === input.threadModel.driver
        ? input.modelSelection.instanceId
        : input.instanceByDriver.get(model.driver);
    return instanceId === undefined
      ? input.modelSelection
      : { instanceId: ProviderInstanceId.make(instanceId), model: model.model };
  };
  const goal = state.goal;
  const queue = state.followUpQueue;
  return {
    ...(input.filesArriving ? { filesArriving: { machineLabel: input.machineLabel } } : {}),
    ...(goal === undefined
      ? {}
      : {
          goal: {
            objective: goal.objective,
            status: goal.status,
            tokenBudget: goal.tokenBudget,
            tokensUsed: goal.tokensUsed,
            timeUsedSeconds: goal.timeUsedSeconds,
            createdAt: goal.createdAt,
            updatedAt: createdAt,
            ...(goal.checks === undefined ? {} : { checks: goal.checks }),
            ...(goal.lastCheck === undefined ? {} : { lastCheck: goal.lastCheck }),
            synchronization: {
              requestId: input.commandId,
              state: "pending",
              action: "set",
              fields: ["objective", "status", "tokenBudget"],
            },
          },
        }),
    ...(state.tags === undefined ? {} : { tags: state.tags }),
    ...(state.snooze === undefined || state.snooze.until <= createdAt
      ? {}
      : { snooze: { snoozedUntil: state.snooze.until, snoozedAt: state.snooze.at } }),
    ...(state.settlement === undefined ? {} : { settlement: state.settlement }),
    ...(state.hiddenAt === undefined ? {} : { hiddenAt: state.hiddenAt }),
    ...(state.manualPosition === undefined ? {} : { manualPosition: state.manualPosition }),
    ...(state.manualStatusBucket === undefined
      ? {}
      : { manualStatusBucket: state.manualStatusBucket }),
    ...(queue === undefined
      ? {}
      : {
          followUpQueue: {
            entries: queue.entries.map((entry, index) => ({
              messageId: input.queuedMessageId(index),
              text: entry.text,
              // This node's instance of the follow-up's own driver; the thread's model when it
              // has none (the follow-up then runs as the thread would).
              modelSelection: queuedModelSelection(entry.model),
              runtimeMode: "approval-required" as const,
              interactionMode: entry.interactionMode,
              ...(entry.tokenMode === undefined ? {} : { tokenMode: entry.tokenMode }),
              attachments: input.copies(entry.attachments),
              createdAt: entry.createdAt,
              updatedAt: entry.createdAt,
              revision: 1,
              status: entry.failure === undefined ? ("queued" as const) : ("failed" as const),
              ...(entry.failure === undefined ? {} : { failure: entry.failure }),
              author: "user" as const,
            })),
            hold:
              queue.hold === null
                ? {
                    reason: "paused" as const,
                    detail: `Moved from ${input.machineLabel}. Resume to send.`,
                    causeKeys: [pausedCauseKey(createdAt)],
                    heldAt: createdAt,
                  }
                : { ...queue.hold, causeKeys: [...queue.hold.causeKeys], heldAt: createdAt },
          },
        }),
  };
}

/** What a carried fork's acceptance found before it took a fork permit. */
type PreparedCarriedFork = {
  readonly settings: ServerSettings;
  readonly modelSelection: ModelSelection;
  /** This node's instance of each queued follow-up's driver (a move); absent: the thread's. */
  readonly instanceByDriver: ReadonlyMap<string, string>;
} & (
  | { readonly kind: "new-chat"; readonly projectId: ProjectId }
  | {
      readonly kind: "new-worktree";
      readonly project: OrchestrationProjectShell;
      readonly branch: string;
      readonly commit: string;
    }
  | {
      readonly kind: "workspace";
      readonly project: OrchestrationProjectShell;
      readonly workspace: ThreadForkCarriedWorkspace;
      readonly checkpointCommit: string | null;
      readonly stagedCommit: string | null;
    }
  | { readonly kind: "arriving"; readonly project: OrchestrationProjectShell }
);

/** Any failure that is not a refusal: retryable, logged with its cause. */
const asRunError =
  (deps: CarriedForkDeps) =>
  <A, E>(effect: Effect.Effect<A, E>): Effect.Effect<A, ThreadForkRunError> =>
    effect.pipe(
      Effect.catch((error) =>
        isRunError(error)
          ? Effect.fail(error)
          : Effect.logWarning("carried thread fork acceptance failed", { cause: error }).pipe(
              Effect.andThen(
                Effect.fail(
                  deps.forkError(
                    "preparation-failed",
                    "This machine could not prepare the fork right now. Try again in a moment.",
                    true,
                  ),
                ),
              ),
            ),
      ),
    );

/**
 * Accepts a checked carried fork in two steps. The first runs before the attempt takes a fork
 * permit, so a slow remote holds up no other fork: it picks this node's provider instance for the
 * source's driver and, for a worktree, fetches the branch fresh and checks that it holds the
 * carried commit. The second runs under the permit: it plans the destination from that commit
 * and records the row with the carried history in its plan, last, so a refused request leaves
 * nothing behind but a fetched remote branch. A key recorded meanwhile continues with its row
 * when the digest matches.
 */
export const acceptCarriedFork = (
  deps: CarriedForkDeps,
  request: CarriedForkRequest,
  digest: string,
): Effect.Effect<Effect.Effect<ThreadForkLedgerRow, ThreadForkRunError>, ThreadForkRunError> =>
  prepareCarriedFork(deps, request).pipe(
    Effect.map((prepared) => recordCarriedFork(deps, request, digest, prepared)),
    asRunError(deps),
  );

const prepareCarriedFork = (deps: CarriedForkDeps, request: CarriedForkRequest) =>
  Effect.gen(function* () {
    const { helpers } = deps;
    const { history } = request;
    const settings = yield* deps.serverSettings.getSettings;
    const instances = Object.entries(helpers.deriveProviderInstanceConfigMap(settings)).map(
      ([instanceId, config]) => ({
        instanceId,
        driver: config.driver as string,
        enabled: config.enabled !== false,
      }),
    );
    const instance = pickCarriedForkInstance(instances, history.model.driver);
    if (instance === null) {
      return yield* deps.forkError(
        "destination-unavailable",
        `This machine has no enabled ${history.model.driver} provider. Turn one on, then try again.`,
      );
    }
    const modelSelection: ModelSelection = {
      instanceId: ProviderInstanceId.make(instance.instanceId),
      model: history.model.model,
    };
    const instanceByDriver = new Map<string, string>();
    for (const entry of history.state?.followUpQueue?.entries ?? []) {
      const driver = entry.model.driver as string;
      if (instanceByDriver.has(driver)) continue;
      const picked = pickCarriedForkInstance(instances, driver);
      if (picked !== null) instanceByDriver.set(driver, picked.instanceId);
    }

    if (request.arriving && request.projectId !== null) {
      // Nothing of the files yet: they follow with `arriveCarriedFork`.
      const project = Option.getOrUndefined(
        yield* deps.snapshots.getProjectShellById(request.projectId),
      );
      if (project === undefined || helpers.isChatProject(project)) {
        return yield* deps.forkError(
          "destination-unavailable",
          "This project is not on this machine anymore.",
        );
      }
      // Said before the thread opens here: its files could never arrive without git-lfs. The
      // arrival checks the carried commit itself again.
      const git = deps.workspace?.git;
      if (
        git !== undefined &&
        (yield* commitUsesLfs(git, project.workspaceRoot, "HEAD")) &&
        !(yield* gitLfsAvailable(git, project.workspaceRoot))
      ) {
        return yield* deps.forkError("destination-unavailable", CARRIED_LFS_MISSING_MESSAGE);
      }
      return {
        settings,
        modelSelection,
        instanceByDriver,
        kind: "arriving",
        project,
      } satisfies PreparedCarriedFork;
    }
    if (
      request.destination.kind === "new-chat" ||
      request.projectId === null ||
      request.commit === null ||
      (request.remoteBranch === null && request.workspace === null)
    ) {
      const chats = deps.chatFolders === undefined ? null : yield* deps.chatFolders.capability;
      if (chats?.available !== true) {
        return yield* deps.forkError(
          "destination-unavailable",
          "Chats without a project are not available on this machine.",
        );
      }
      return {
        settings,
        modelSelection,
        instanceByDriver,
        kind: "new-chat",
        projectId: helpers.threadForkIdentity(request.forkKey).chatProjectId,
      } satisfies PreparedCarriedFork;
    }
    const project = Option.getOrUndefined(
      yield* deps.snapshots.getProjectShellById(request.projectId),
    );
    if (project === undefined || helpers.isChatProject(project)) {
      return yield* deps.forkError(
        "destination-unavailable",
        "This project is not on this machine anymore.",
      );
    }
    if (request.workspace !== null) {
      const pinned = yield* pinCarriedWorkspace(deps, {
        forkKey: request.forkKey,
        workspace: request.workspace,
        project,
        attachments: carriedThreadAttachments(request.history),
        sourceLabel: request.history.source.machineLabel,
      });
      return {
        settings,
        modelSelection,
        instanceByDriver,
        kind: "workspace",
        project,
        workspace: request.workspace,
        ...pinned,
      } satisfies PreparedCarriedFork;
    }
    const branch = request.remoteBranch;
    const commit = request.commit;
    if (branch === null) {
      return yield* deps.forkError("base-ref-invalid", "The fork names no branch to start from.");
    }
    const remoteRef = `refs/remotes/origin/${branch}`;
    // This node's own remote and credentials; the client sent a branch name, never a path. Always
    // a new fetch: one from a moment ago may predate the push the source machine just made.
    yield* deps.gitWorkflow
      .prefetchWorktreeBase({
        cwd: project.workspaceRoot,
        refName: `origin/${branch}`,
        fresh: true,
      })
      .pipe(
        Effect.mapError((cause) =>
          deps.forkError(
            "base-ref-unavailable",
            `This machine could not fetch 'origin/${branch}'${
              cause instanceof Error && cause.message.trim().length > 0
                ? ` (${cause.message.trim().slice(0, 300)})`
                : ""
            }. Push the branch and check this machine can reach the remote, then try again.`,
            true,
          ),
        ),
      );
    // The fork starts from the commit the source checkout is at, and only when this node's
    // origin holds it: another remote named origin, or a branch rewritten since, never gives the
    // fork code the user did not have.
    const contained = yield* deps.gitWorkflow.isAncestorCommit({
      cwd: project.workspaceRoot,
      ancestor: commit,
      descendant: remoteRef,
    });
    if (contained !== true) {
      return yield* deps.forkError(
        "base-ref-unavailable",
        `'origin/${branch}' on this machine does not contain ${commit.slice(0, 12)}, the commit the original checkout is at. Check both machines use the same origin, push the branch from the original machine (or pull there if it was rewritten), then try again.`,
        true,
      );
    }
    return {
      settings,
      modelSelection,
      instanceByDriver,
      kind: "new-worktree",
      project,
      branch,
      commit,
    } satisfies PreparedCarriedFork;
  });

/**
 * A carried workspace (a `workspace` start, or the files of an `arriving` one): claims the
 * transfers and pins the source's commit and its changes in this project's repository
 * (`prepareCarriedWorkspace`), and stores the attachments' files under the moved thread's ids.
 * The claimed files are released once the pins exist (or the preparation failed); a refusal
 * deletes the pins and those files too, so nothing else was written on this machine, and the
 * source was never touched.
 */
const pinCarriedWorkspace = (
  deps: CarriedForkDeps,
  input: {
    readonly forkKey: string;
    readonly workspace: ThreadForkCarriedWorkspace;
    readonly project: OrchestrationProjectShell;
    readonly attachments: ReadonlyArray<CarriedThreadAttachment>;
    readonly sourceLabel: string;
  },
) =>
  Effect.gen(function* () {
    const { workspace, project, attachments } = input;
    const carried = deps.workspace;
    if (carried === undefined) {
      return yield* deps.forkError(
        "unavailable",
        "This machine can't take a thread with its files.",
      );
    }
    const identity = deps.helpers.threadForkIdentity(input.forkKey);
    const claimId = carriedWorkspaceClaimId(identity.keyHash);
    const wanted = [
      ...(workspace.commitsTransferId === null
        ? []
        : [{ transferId: workspace.commitsTransferId, purpose: "commits-bundle" as const }]),
      ...(workspace.changesTransferId === null
        ? []
        : [{ transferId: workspace.changesTransferId, purpose: "changes-patch" as const }]),
      ...(workspace.attachmentsTransferId == null
        ? []
        : [
            {
              transferId: workspace.attachmentsTransferId,
              purpose: "thread-attachments" as const,
            },
          ]),
      // What was staged is part of the changes: it only comes with them.
      ...(workspace.stagedTransferId == null || workspace.changesTransferId === null
        ? []
        : [{ transferId: workspace.stagedTransferId, purpose: "staged-patch" as const }]),
    ];
    const attachmentIds = attachments.flatMap((attachment) => {
      const copy = carriedAttachmentCopy(attachment, identity.forkThreadId);
      return copy?.id === undefined ? [] : [copy.id];
    });
    const removeAttachments = removeCarriedAttachments({
      attachmentsDir: carried.attachmentsDir,
      forkThreadId: identity.forkThreadId,
      attachmentIds,
    });
    const claimed =
      wanted.length === 0
        ? []
        : yield* carried
            .claimTransfers({ claimId, transfers: wanted })
            .pipe(
              Effect.mapError((cause) =>
                deps.forkError(
                  "preparation-failed",
                  `This machine no longer holds the files sent for the thread (${cause.message.slice(0, 200)}). Try again to send them anew.`,
                ),
              ),
            );
    const pathOf = (transferId: string | null) =>
      transferId === null
        ? null
        : (claimed.find((entry) => entry.transferId === transferId)?.path ?? null);
    const pins = carried.pinRefs(identity.forkThreadId);
    const prepared = yield* Effect.gen(function* () {
      const pinned = yield* prepareCarriedWorkspace({
        git: carried.git,
        repositoryRoot: project.workspaceRoot,
        commit: workspace.commit,
        bundlePath: pathOf(workspace.commitsTransferId),
        patchPath: pathOf(workspace.changesTransferId),
        stagedPatchPath:
          workspace.changesTransferId === null ? null : pathOf(workspace.stagedTransferId ?? null),
        pins,
        fetchOrigin: () => carried.fetchOrigin(project.workspaceRoot),
        sourceLabel: input.sourceLabel,
      });
      // Stored under the moved thread's own ids (before it exists, for a `workspace` start).
      yield* publishCarriedAttachments({
        attachmentsDir: carried.attachmentsDir,
        forkThreadId: identity.forkThreadId,
        archivePath: pathOf(workspace.attachmentsTransferId ?? null),
        attachments,
      }).pipe(
        Effect.mapError((error) =>
          deps.forkError(
            "preparation-failed",
            `The thread's attachments could not be stored here (${error.message.slice(0, 200)}). Try again.`,
            true,
          ),
        ),
      );
      return pinned;
    }).pipe(
      Effect.onError(() =>
        Effect.andThen(
          carried.deletePins(project.workspaceRoot, identity.forkThreadId),
          removeAttachments,
        ),
      ),
      // The files are in the pinned commits now, or of no use: either way they go. A retry of
      // the same key that still needs them is refused and the client sends them anew.
      Effect.ensuring(wanted.length === 0 ? Effect.void : carried.releaseTransfers(claimId)),
      Effect.mapError((error) =>
        error instanceof CarriedWorkspaceRefusal
          ? deps.forkError(
              error.reason === "base-unavailable"
                ? "base-ref-unavailable"
                : error.reason === "lfs-unavailable"
                  ? "destination-unavailable"
                  : "preparation-failed",
              error.message,
              error.reason === "base-unavailable",
            )
          : error,
      ),
    );
    return { checkpointCommit: prepared.checkpointCommit, stagedCommit: prepared.stagedCommit };
  });

/**
 * The new worktree of a carried workspace, planned with this node's own rules from the source's
 * commit: the carried changes laid over it like a turn's checkpoint, then what was staged read
 * into its index.
 */
const planCarriedWorkspaceCheckout = (
  deps: CarriedForkDeps,
  input: {
    readonly identity: ReturnType<CarriedForkDeps["helpers"]["threadForkIdentity"]>;
    readonly settings: ServerSettings;
    readonly project: OrchestrationProjectShell;
    readonly workspace: ThreadForkCarriedWorkspace;
    readonly sourceTitle: string;
    readonly checkpointCommit: string | null;
    readonly stagedCommit: string | null;
  },
) =>
  Effect.gen(function* () {
    const { identity, workspace } = input;
    const planned = yield* deps.planCheckout({
      destination: {
        kind: "new-worktree",
        start: { kind: "base-ref", baseRef: workspace.commit },
      },
      identity,
      settings: input.settings,
      project: input.project,
      source: {
        id: ThreadId.make(carriedForkSourceThreadId(identity.forkThreadId)),
        title: input.sourceTitle,
        worktreeId: null,
        worktreePath: null,
        branch: null,
      },
      boundary: null,
    });
    if (planned.kind !== "new-worktree") return planned;
    const pins = deps.workspace!.pinRefs(identity.forkThreadId);
    return {
      ...planned,
      baseRef: workspace.branch ?? workspace.commit,
      // The carried changes, laid over the new worktree like a turn's checkpoint.
      ...(input.checkpointCommit === null
        ? {}
        : {
            checkpointCommit: input.checkpointCommit,
            checkpointCommitRef: pins.checkpoint as typeof planned.baseCommitRef,
          }),
      // What was staged, read into the new worktree's index after the changes.
      ...(input.checkpointCommit === null || input.stagedCommit === null
        ? {}
        : { stagedCommitRef: pins.staged as typeof planned.baseCommitRef }),
    } satisfies ThreadForkCheckoutPlan;
  });

const recordCarriedFork = (
  deps: CarriedForkDeps,
  request: CarriedForkRequest,
  digest: string,
  prepared: PreparedCarriedFork,
) =>
  Effect.gen(function* () {
    const { helpers } = deps;
    const { history } = request;
    const identity = helpers.threadForkIdentity(request.forkKey);
    const createdAt = deps.nowIso();

    let checkout: ThreadForkCheckoutPlan;
    let projectId: ProjectId;
    if (prepared.kind === "workspace") {
      checkout = yield* planCarriedWorkspaceCheckout(deps, {
        identity,
        settings: prepared.settings,
        project: prepared.project,
        workspace: prepared.workspace,
        sourceTitle: history.source.threadTitle,
        checkpointCommit: prepared.checkpointCommit,
        stagedCommit: prepared.stagedCommit,
      });
      projectId = prepared.project.id;
    } else if (prepared.kind === "arriving") {
      // At the project's root, with no checkout of its own: it runs no turn until its files
      // arrive and `arriveCarriedFork` moves it into its new worktree.
      checkout = { kind: "current-checkout", worktreeId: null, worktreePath: null, branch: null };
      projectId = prepared.project.id;
    } else if (prepared.kind === "new-chat") {
      projectId = prepared.projectId;
      checkout = {
        kind: "new-chat",
        projectId,
        titleSeed: helpers.forkThreadTitle(history.source.threadTitle),
      };
    } else {
      const { branch, project } = prepared;
      const planned = yield* deps.planCheckout({
        // The carried commit itself (checked to be on origin/<branch>), which planning pins.
        destination: {
          kind: "new-worktree",
          start: { kind: "base-ref", baseRef: prepared.commit },
        },
        identity,
        settings: prepared.settings,
        project,
        source: {
          id: ThreadId.make(carriedForkSourceThreadId(identity.forkThreadId)),
          title: history.source.threadTitle,
          worktreeId: null,
          worktreePath: null,
          branch: null,
        },
        boundary: null,
      });
      checkout =
        planned.kind === "new-worktree" ? { ...planned, baseRef: `origin/${branch}` } : planned;
      projectId = project.id;
    }

    const origin: ThreadForkOrigin = {
      kind: "other-machine",
      machineLabel: history.source.machineLabel,
      sourceEnvironmentId: history.source.environmentId,
      sourceThreadId: history.source.threadId,
      sourceThreadTitle: history.source.threadTitle,
      // Only a move names where it went: its divider reads "Moved from A to B". A conversation-only
      // fork (no workspace) stays "Forked from" whatever the client sent.
      ...(history.source.targetMachineLabel && (request.workspace !== null || request.arriving)
        ? { targetMachineLabel: history.source.targetMachineLabel }
        : {}),
      // A move's Tasks stay on the source: the divider names them, a client connected there
      // opens them. A conversation-only fork belongs to no Task here.
      ...(history.source.tasks !== undefined && (request.workspace !== null || request.arriving)
        ? { tasks: history.source.tasks }
        : {}),
    };
    const destination: ThreadForkDestination =
      prepared.kind === "new-worktree"
        ? {
            kind: "new-worktree",
            start: { kind: "base-ref", baseRef: `origin/${prepared.branch}` },
          }
        : prepared.kind === "workspace"
          ? {
              kind: "new-worktree",
              start: { kind: "base-ref", baseRef: prepared.workspace.commit },
            }
          : prepared.kind === "arriving"
            ? { kind: "current-checkout" }
            : { kind: "new-chat" };
    const row = yield* Effect.sync(() => {
      const publication = carriedPublication({
        deps,
        request,
        forkThreadId: identity.forkThreadId,
        commandId: identity.commandId("publish"),
        projectId,
        createdAt,
        modelSelection: prepared.modelSelection,
        instanceByDriver: prepared.instanceByDriver,
        checkout,
        origin,
      });
      return {
        forkKey: request.forkKey,
        requestDigest: digest,
        forkThreadId: identity.forkThreadId,
        sourceThreadId: publication.sourceThreadId,
        sourceMessageId: publication.sourceMessageId,
        destinationKind: destination.kind,
        phase: "accepted",
        plan: {
          schemaVersion: 1,
          forkThreadId: identity.forkThreadId,
          projectId,
          sourceProjectId: projectId,
          sourceThreadId: publication.sourceThreadId,
          sourceMessageId: publication.sourceMessageId,
          sourceTurnId: publication.sourceTurnId,
          sourceTitle: publication.sourceTitle,
          destination,
          checkout,
          // Nothing to copy natively here: the run hands off without a provider call.
          provider: { kind: "handoff", reason: "no-native-session" },
          attachments: [],
          command: publication.command,
          notices: [],
        },
        checkout: null,
        provider: null,
        attachments: null,
        result: null,
        error: null,
        origin,
        createdAt,
        updatedAt: createdAt,
      } satisfies ThreadForkLedgerRow;
    });
    const dropPins = () => deps.deletePinRefs(checkout, identity.forkThreadId);
    if (yield* deps.ledger.insertIfAbsent(row).pipe(Effect.onError(dropPins))) {
      return row;
    }
    // The key was recorded meanwhile: continue with its row when it asks for the same.
    const existing = yield* deps.readRow(request.forkKey);
    if (existing === undefined) {
      return yield* deps.forkError(
        "preparation-failed",
        "The fork could not finish. Retry to resume it where it stopped.",
        true,
      );
    }
    if (existing.requestDigest !== digest) return yield* deps.conflictError();
    return existing;
  }).pipe(asRunError(deps));

const isRunError = (error: unknown): error is ThreadForkRunError =>
  typeof error === "object" &&
  error !== null &&
  (error as { readonly _tag?: unknown })._tag === "ForkRunError";

/** What `arriveCarriedFork` needs besides `CarriedForkDeps`, from `ThreadForkLive`. */
export interface CarriedArrivalDeps extends CarriedForkDeps {
  readonly readThread: (
    threadId: ThreadId,
  ) => Effect.Effect<OrchestrationThread | undefined, ProjectionRepositoryError>;
  /**
   * Creates the planned worktree like a fork's (its folder reserved under this node's rules, the
   * carried changes and index restored), removing what it made when that fails. `onReserved`
   * runs with the folder before Git does; its failure creates nothing.
   */
  readonly createWorktree: (input: {
    readonly row: ThreadForkLedgerRow;
    readonly plan: Extract<ThreadForkCheckoutPlan, { readonly kind: "new-worktree" }>;
    readonly onReserved: (worktreePath: string) => Effect.Effect<void, ThreadForkRunError>;
  }) => Effect.Effect<{ readonly worktreePath: string }, ThreadForkRunError>;
  /**
   * Removes the worktree and branch an interrupted arrival recorded, unless the folder holds
   * commits of its own (`kept`): the folder only while it is a linked worktree still at the
   * arrival's base commit (or missing), the branch only while it points there.
   */
  readonly removeStrayWorktree: (
    arrival: ThreadForkArrivalRecord,
  ) => Effect.Effect<"removed" | "kept", ThreadForkRunError>;
  /** Removes a worktree `createWorktree` made; never fails. */
  readonly removeWorktree: (input: {
    readonly plan: Extract<ThreadForkCheckoutPlan, { readonly kind: "new-worktree" }>;
    readonly worktreePath: string;
  }) => Effect.Effect<void>;
  readonly dispatchArrival: (command: {
    readonly type: "thread.carried-files.arrive";
    readonly commandId: ThreadForkCreateCommand["commandId"];
    readonly threadId: ThreadId;
    readonly worktreeId: WorktreeId;
    readonly branch: string;
    readonly worktreePath: string;
    readonly createdAt: string;
  }) => Effect.Effect<void, ThreadForkRunError>;
  readonly reportError: (
    forkKey: string,
    error: ThreadForkRunError,
  ) => Effect.Effect<ThreadForkError>;
}

const decodeArrival = Schema.decodeUnknownExit(ThreadForkCarriedArriveInput, {
  onExcessProperty: "error",
});

/** Every attachment id a thread references: its messages' and its queued follow-ups'. */
function referencedAttachmentIds(thread: OrchestrationThread): ReadonlySet<string> {
  const ids = new Set<string>();
  for (const message of thread.messages) {
    for (const attachment of message.attachments ?? []) {
      if ("id" in attachment && attachment.id !== undefined) ids.add(attachment.id);
    }
  }
  for (const entry of thread.followUpQueue?.entries ?? []) {
    for (const attachment of entry.attachments) {
      if ("id" in attachment && attachment.id !== undefined) ids.add(attachment.id);
    }
  }
  return ids;
}

/**
 * What an arrival records (`thread_forks.arrival_json`) before Git runs, so a crash leaves
 * exactly this to settle (`settleInterruptedArrival`); cleared once the thread moved in.
 */
export const ThreadForkArrivalRecord = Schema.Struct({
  worktreeId: WorktreeId,
  branch: TrimmedNonEmptyString,
  worktreePath: TrimmedNonEmptyString,
  repositoryRoot: TrimmedNonEmptyString,
  baseCommit: GitCommitOid,
  startedAt: IsoDateTime,
});
export type ThreadForkArrivalRecord = typeof ThreadForkArrivalRecord.Type;

const decodeArrivalRecord = Schema.decodeUnknownExit(
  Schema.fromJsonString(ThreadForkArrivalRecord),
);

/** A recorded arrival of the ledger, decoded. */
export interface InterruptedArrival {
  readonly forkKey: string;
  readonly forkThreadId: ThreadId;
  /** Null when the record can't be read: it is only cleared. */
  readonly arrival: ThreadForkArrivalRecord | null;
}

/** Every arrival the ledger records, decoded. */
const readArrivals = (
  deps: CarriedForkDeps,
): Effect.Effect<ReadonlyArray<InterruptedArrival>, ThreadForkRunError> =>
  deps.ledger.listArrivals().pipe(
    Effect.mapError(() =>
      deps.forkError("preparation-failed", "The fork ledger couldn't be read.", true),
    ),
    Effect.map(decodeArrivals),
  );

function decodeArrivals(rows: ReadonlyArray<ThreadForkArrivalRow>): Array<InterruptedArrival> {
  return rows.map((row) => {
    const decoded = decodeArrivalRecord(row.arrivalJson);
    return {
      forkKey: row.forkKey,
      forkThreadId: ThreadId.make(row.forkThreadId),
      arrival: Exit.isSuccess(decoded) ? decoded.value : null,
    };
  });
}

/** Writes (or, with null, clears) a completed row's arrival record. */
const writeArrival = (
  deps: CarriedForkDeps,
  forkKey: string,
  arrival: (Omit<ThreadForkArrivalRecord, "startedAt"> & { readonly startedAt: string }) | null,
): Effect.Effect<void, ThreadForkRunError> =>
  deps.ledger
    .setArrival({
      forkKey,
      arrivalJson: arrival === null ? null : JSON.stringify(arrival),
      updatedAt: deps.nowIso(),
    })
    .pipe(
      Effect.mapError(() =>
        deps.forkError("preparation-failed", "The fork ledger couldn't be updated.", true),
      ),
      Effect.flatMap((written) =>
        written || arrival === null
          ? Effect.void
          : Effect.fail(
              deps.forkError(
                "source-busy",
                "The thread changed here while its files arrived. Try again.",
                true,
              ),
            ),
      ),
    );

/**
 * An arrival that did not end (the node crashed or restarted while it laid the files): what it
 * recorded is settled before anything else happens for the key (docs/thread-forks.md#crashes-
 * during-arrival). While the thread still waits for its files (in Trash or not), the thread never
 * moved into the recorded worktree, so its folder holds only what the arrival made: the worktree,
 * its branch and the pin refs go, unless the folder has commits of its own, which stay (and the
 * arrival is refused, since its branch name is taken). Once the thread moved into it, or when the
 * thread is gone and that can't be told, nothing is removed. The record is cleared either way.
 */
export const settleInterruptedArrival = (
  row: InterruptedArrival,
  thread: OrchestrationThread | undefined,
  deps: CarriedArrivalDeps,
): Effect.Effect<void, ThreadForkRunError> =>
  Effect.gen(function* () {
    const arrival = row.arrival;
    if (arrival === null) {
      yield* Effect.logWarning("moved thread: clearing an arrival record it can't read", {
        forkKey: row.forkKey,
      });
      return yield* writeArrival(deps, row.forkKey, null);
    }
    const waiting =
      thread !== undefined &&
      thread.deletedAt === null &&
      threadFilesArriving(thread.activities) !== null;
    if (!waiting) {
      if (thread?.worktreePath !== arrival.worktreePath) {
        yield* Effect.logWarning(
          "moved thread: keeping the worktree of an arrival it can't place",
          {
            forkKey: row.forkKey,
            worktreePath: arrival.worktreePath,
          },
        );
      }
      return yield* writeArrival(deps, row.forkKey, null);
    }
    const removed = yield* deps.removeStrayWorktree(arrival);
    if (deps.workspace !== undefined) {
      yield* deps.workspace.deletePins(arrival.repositoryRoot, row.forkThreadId);
    }
    yield* writeArrival(deps, row.forkKey, null);
    if (removed === "kept") {
      return yield* deps.forkError(
        "destination-unavailable",
        `An earlier attempt left a worktree at ${arrival.worktreePath} that now holds commits, so Ryco kept it. Remove it, or move the thread again.`,
      );
    }
  });

/** Startup: settles every arrival an earlier process left (`settleInterruptedArrival`). */
export const recoverInterruptedArrivals = (
  rows: ReadonlyArray<ThreadForkArrivalRow>,
  deps: CarriedArrivalDeps,
  inFlight: Set<string>,
): Effect.Effect<void> =>
  Effect.succeed(decodeArrivals(rows)).pipe(
    Effect.flatMap((arrivals) =>
      Effect.forEach(
        arrivals,
        (row) => {
          if (inFlight.has(row.forkKey)) return Effect.void;
          inFlight.add(row.forkKey);
          return deps.readThread(row.forkThreadId).pipe(
            Effect.flatMap((thread) => settleInterruptedArrival(row, thread, deps)),
            Effect.catchCause((cause) =>
              Effect.logWarning("moved thread: an interrupted arrival is not settled yet", {
                forkKey: row.forkKey,
                cause: Cause.pretty(cause),
              }),
            ),
            Effect.ensuring(Effect.sync(() => inFlight.delete(row.forkKey))),
          );
        },
        { discard: true },
      ),
    ),
  );

/**
 * `ThreadFork.forkCarriedArrive`: the files of a thread `forkCarried` published with an
 * `arriving` start. Pins the carried workspace like a `workspace` start, creates the worktree the
 * same plan would, and moves the thread into it with `thread.carried-files.arrive`, which also
 * lifts its block on turns. Until that commit the thread stays where it was published; a failure
 * removes what this call made (worktree, pins), so the user can try again or discard the thread.
 * A thread whose files arrived already answers with its worktree. One arrival per key at a time.
 */
export const arriveCarriedFork = (
  input: ThreadForkCarriedArriveRequest,
  deps: CarriedArrivalDeps,
  inFlight: Set<string>,
): Effect.Effect<ThreadForkCarriedArriveResult, ThreadForkError> =>
  Effect.gen(function* () {
    const decoded = decodeArrival(input);
    if (Exit.isFailure(decoded)) {
      return yield* deps.forkError(
        "history-invalid",
        `The thread's files are not valid: ${decodeDetail(decoded.cause)}`,
      );
    }
    const { forkKey, workspace, attachments } = decoded.value;
    const carried = deps.workspace;
    if (carried === undefined) {
      return yield* deps.forkError("unavailable", "This machine can't take a thread's files.");
    }
    if (inFlight.has(forkKey)) {
      return yield* deps.forkError(
        "source-busy",
        "The thread's files are already being set up here. Try again in a moment.",
        true,
      );
    }
    inFlight.add(forkKey);
    return yield* Effect.gen(function* () {
      const row = yield* deps.readRow(forkKey);
      if (
        row === undefined ||
        row.origin == null ||
        row.plan.checkout.kind !== "current-checkout" ||
        row.plan.checkout.worktreePath !== null
      ) {
        return yield* deps.forkError("unavailable", "No thread here waits for these files.");
      }
      if (row.phase !== "completed") {
        return yield* deps.forkError(
          row.phase === "failed" ? "preparation-failed" : "source-busy",
          row.phase === "failed"
            ? "The thread was not set up here, so its files have nowhere to go."
            : "The thread is still being set up here. Try again in a moment.",
          row.phase !== "failed",
        );
      }
      const thread = yield* deps.readThread(row.forkThreadId);
      // A crash or restart interrupted an earlier attempt: settle what it left first, so this
      // one starts from nothing (or answers with the worktree it moved into).
      const interrupted = (yield* readArrivals(deps)).find((entry) => entry.forkKey === forkKey);
      if (interrupted !== undefined) yield* settleInterruptedArrival(interrupted, thread, deps);
      if (thread === undefined || thread.deletedAt !== null || thread.trashedAt != null) {
        return yield* deps.forkError(
          "deleted",
          "The moved thread was deleted or put in Trash on this machine.",
        );
      }
      if (threadFilesArriving(thread.activities) === null) {
        if (thread.worktreeId != null && thread.worktreePath !== null && thread.branch !== null) {
          return {
            threadId: thread.id,
            worktreeId: thread.worktreeId,
            worktreePath: thread.worktreePath,
            branch: thread.branch,
          } satisfies ThreadForkCarriedArriveResult;
        }
        return yield* deps.forkError("unavailable", "This thread's files are not arriving.");
      }
      const project = Option.getOrUndefined(
        yield* deps.snapshots.getProjectShellById(row.plan.projectId),
      );
      if (project === undefined || deps.helpers.isChatProject(project)) {
        return yield* deps.forkError(
          "destination-unavailable",
          "This project is not on this machine anymore.",
        );
      }
      // Only files the moved thread references are stored, under its own ids.
      const referenced = referencedAttachmentIds(thread);
      for (const attachment of attachments) {
        const copy = carriedAttachmentCopy(attachment, row.forkThreadId);
        if (copy?.id === undefined || !referenced.has(copy.id)) {
          return yield* deps.forkError(
            "history-invalid",
            "An attachment sent is not one of the moved thread's.",
          );
        }
      }
      const identity = deps.helpers.threadForkIdentity(forkKey);
      const settings = yield* deps.serverSettings.getSettings;
      const pinned = yield* pinCarriedWorkspace(deps, {
        forkKey,
        workspace,
        project,
        attachments,
        sourceLabel: row.origin.machineLabel,
      });
      const dropPins = carried.deletePins(project.workspaceRoot, identity.forkThreadId);
      const plan = yield* planCarriedWorkspaceCheckout(deps, {
        identity,
        settings,
        project,
        workspace,
        sourceTitle: row.origin.sourceThreadTitle,
        ...pinned,
      }).pipe(Effect.onError(() => dropPins));
      if (plan.kind !== "new-worktree") {
        yield* dropPins;
        return yield* deps.forkError(
          "destination-unavailable",
          "This project can't hold the thread's files in a worktree.",
        );
      }
      const forget = writeArrival(deps, forkKey, null).pipe(Effect.ignoreCause({ log: true }));
      const { worktreePath } = yield* deps
        .createWorktree({
          row,
          plan,
          // Recorded before Git runs: a crash from here on leaves exactly this to settle.
          onReserved: (reserved) =>
            writeArrival(deps, forkKey, {
              worktreeId: plan.worktreeId,
              branch: plan.branch,
              worktreePath: reserved,
              repositoryRoot: plan.repositoryRoot,
              baseCommit: plan.baseCommit,
              startedAt: deps.nowIso(),
            }),
        })
        .pipe(
          Effect.onError(() => Effect.andThen(dropPins, forget)),
          Effect.mapError((error) =>
            /git-lfs|filter lfs|smudge/i.test(error.message)
              ? deps.forkError(
                  "preparation-failed",
                  `Git LFS couldn't fetch this repository's large files here (${error.message.slice(0, 300)}). Check this machine can download them from origin, then try again.`,
                  true,
                )
              : error,
          ),
        );
      yield* deps
        .dispatchArrival({
          type: "thread.carried-files.arrive",
          commandId: identity.commandId("arrive"),
          threadId: thread.id,
          worktreeId: plan.worktreeId,
          branch: plan.branch,
          worktreePath,
          createdAt: deps.nowIso(),
        })
        .pipe(
          Effect.onError(() =>
            Effect.andThen(deps.removeWorktree({ plan, worktreePath }), dropPins).pipe(
              Effect.andThen(forget),
            ),
          ),
        );
      // The worktree holds the files now: the pinned commits are of no further use.
      yield* dropPins;
      yield* forget;
      return {
        threadId: thread.id,
        worktreeId: plan.worktreeId,
        worktreePath,
        branch: plan.branch,
      } satisfies ThreadForkCarriedArriveResult;
    }).pipe(asRunError(deps), Effect.ensuring(Effect.sync(() => inFlight.delete(forkKey))));
  }).pipe(
    Effect.catch((error) =>
      isRunError(error)
        ? Effect.flatMap(deps.reportError(input.forkKey, error), Effect.fail)
        : Effect.fail(error),
    ),
  );
