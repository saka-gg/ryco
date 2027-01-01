/**
 * The changing operations of a connected app. Each one is an Agent Control request: an immutable,
 * validated plan, recorded under the app's request id, that runs at once or waits for a person.
 *
 * A request id is looked up before anything else, so a retry after a lost answer finds the first
 * request again even when names or defaults mean something else by then.
 *
 * @module hubApps/hubAppChanges
 */
import { createHash } from "node:crypto";
import { basename, isAbsolute, resolve } from "node:path";

import {
  AGENT_CONTROL_CAPABILITIES,
  AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS,
  AGENT_CONTROL_QUEUED_MESSAGE_PREVIEW_MAX_CHARS,
  AGENT_CONTROL_TERMINAL_PROPOSAL_STATUSES,
  AgentControlRequestId,
  ProjectId,
  type AgentControlActionPlan,
  type AgentControlProposal,
  type MessageId,
  type ModelSelection,
  type OrchestrationThreadShell,
  type ProjectId as ProjectIdType,
  type RuntimeMode,
  type ServerProvider,
  type ThreadId,
} from "@ryco/contracts";
import type {
  HubAppProjectsCreateInput,
  HubAppProjectsUpdateInput,
  HubAppRequest,
  HubAppRequestsReadInput,
  HubAppRequestState,
  HubAppSpeed,
  HubAppThreadsQueueClearInput,
  HubAppThreadsSendInput,
  HubAppThreadsStartInput,
  HubAppThreadsStopInput,
  HubAppThreadsUpdateInput,
} from "@ryco/contracts/hub-app-calls";
import { INITIAL_MODEL_OPTION_IDS } from "@ryco/contracts/settings";
import { isRuntimeModeAbove } from "@ryco/shared/runtimeMode";
import { threadTitleFromPrompt } from "@ryco/shared/String";
import { Effect, Option } from "effect";

import { waitUntil, wakeOnSubscription } from "../agentControl/eventDrivenWait.ts";
import {
  interruptThreadPlan,
  sendMessagePlan,
  updateThreadPlan,
} from "../agentControl/Mcp/controlPlans.ts";
import { readThreadMessages } from "../agentControl/Mcp/threadReads.ts";
import { messageIdFrom } from "../agentControl/integrationMessages.ts";
import { operationSlug } from "../agentControl/operationSlug.ts";
import { agentControlRiskTagsForPlan } from "../agentControl/proposalPresentation.ts";
import { isRemovableBy } from "../agentControl/queuedMessageRemoval.ts";
import { agentControlExternalCeiling } from "../agentControl/Services/AgentControlActionValidator.ts";
import { expandHomePath } from "../pathExpansion.ts";
import { resolveProjectPreferences } from "../project/projectPreferences.ts";
import { failCall, HubAppFailure, requestIdReused } from "./hubAppFailure.ts";
import {
  describeSelection,
  resolveModelSelection,
  supportedRuntimeMode,
  withEffort,
  withSpeed,
} from "./hubAppModels.ts";
import {
  allowsProject,
  boundedWaitMs,
  findThread,
  isOpenProject,
  requireThread,
  resolveProject,
  viewThread,
  visibleProjects,
  type HubAppRequestContext,
} from "./hubAppRequest.ts";
import { boundedText, isProjectRepository, toHubAppProject } from "./hubAppViews.ts";

/** How long an answer waits for a change that runs at once: most worktrees are made by then. */
const CHANGE_WAIT_MS = 20_000;
/** Minimum spacing of woken checks of a request. */
const REQUEST_WAKE_SPACING_MS = 250;

const RUNTIME_MODE_LABELS: Record<RuntimeMode, string> = {
  "approval-required": "Supervised",
  "auto-accept-edits": "Auto-accept edits",
  auto: "Auto",
  "full-access": "Full access",
};

type Plan<K extends AgentControlActionPlan["kind"]> = Extract<AgentControlActionPlan, { kind: K }>;

const principalOf = ({ integration }: HubAppRequestContext) => ({
  kind: "external-integration" as const,
  integrationId: integration.integrationId,
});

/** The app's own request, or none. */
export const findRequest = (context: HubAppRequestContext, requestId: string) =>
  context.deps.proposals.findByRequest === undefined
    ? Effect.succeed(Option.none<AgentControlProposal>())
    : context.deps.proposals.findByRequest(
        principalOf(context),
        AgentControlRequestId.make(requestId),
      );

/**
 * The answer to a retry of `requestId`, or null when it is new. `same` tells a retry from an id
 * used again for something else.
 */
const replay = (
  context: HubAppRequestContext,
  requestId: string,
  same: (plan: AgentControlActionPlan) => boolean,
) =>
  Effect.gen(function* () {
    const existing = yield* findRequest(context, requestId);
    if (Option.isNone(existing)) return null;
    if (!same(existing.value.plan)) return yield* Effect.fail(requestIdReused);
    return yield* answerFor(context, existing.value);
  });

/** What the approval card says first. The app's own name is on the card already. */
const promptSummary = (context: HubAppRequestContext, plan: AgentControlActionPlan): string => {
  const asks = (what: string) => `${context.integration.displayName} asks to ${what}`;
  switch (plan.kind) {
    case "createThreads":
      return asks("start a thread");
    case "sendMessage":
      return asks("send a message to a thread");
    case "interruptThread":
      return asks("stop a thread");
    case "updateThread":
      return asks(
        plan.archived === true
          ? "archive a thread"
          : plan.archived === false
            ? "restore an archived thread"
            : plan.title !== undefined
              ? "rename a thread"
              : "change a thread's model",
      );
    case "removeQueuedMessages":
      return asks(`remove ${countOf(plan.messages.length, "queued message")} from a thread`);
    case "runCommand":
      return asks("run a command in a thread's folder");
    case "createProject":
      return asks("add a project");
    case "updateProject":
      return asks("change a project's name or default model");
    default:
      return asks("make a change");
  }
};

/** Records the plan as the app's request, to run at once or to wait for a person. */
export const submitRequest = (
  context: HubAppRequestContext,
  requestId: string,
  plan: AgentControlActionPlan,
) =>
  Effect.gen(function* () {
    const { deps, integration } = context;
    const principal = yield* deps.validator.validateExternalSubmission({ integration, plan });
    const now = Date.now();
    const { proposal } = yield* deps.proposals.submit({
      principal,
      requestId: AgentControlRequestId.make(requestId),
      plan,
      riskTags: agentControlRiskTagsForPlan(plan),
      promptSummary: promptSummary(context, plan),
      now: new Date(now).toISOString(),
      expiresAt: new Date(now + AGENT_CONTROL_EXTERNAL_PROPOSAL_TTL_MS).toISOString(),
      ...(principal.routine === true ? { authorizeRoutine: true } : {}),
    });
    return proposal;
  });

const submit = (context: HubAppRequestContext, requestId: string, plan: AgentControlActionPlan) =>
  Effect.flatMap(submitRequest(context, requestId, plan), (proposal) =>
    answerFor(context, proposal),
  );

export const isTerminal = (proposal: AgentControlProposal): boolean =>
  AGENT_CONTROL_TERMINAL_PROPOSAL_STATUSES.includes(proposal.status);

/** The request once it ended, or as it stands when the wait does. */
export const followRequest = (
  context: HubAppRequestContext,
  proposal: AgentControlProposal,
  waitMs: number,
) =>
  Effect.gen(function* () {
    if (isTerminal(proposal)) return proposal;
    const { deps, integration } = context;
    const { value } = yield* waitUntil({
      sources: [
        wakeOnSubscription(
          deps.proposalEvents.subscribe,
          (event) => event.proposal.proposalId === proposal.proposalId,
        ),
        wakeOnSubscription(
          deps.integrations.subscribeChanges,
          (changed) => changed === integration.integrationId,
        ),
      ],
      timeoutMs: yield* boundedWaitMs(context, waitMs),
      wakeSpacingMs: REQUEST_WAKE_SPACING_MS,
      // Blocking the app or turning connected apps off ends the wait without an answer.
      check: Effect.gen(function* () {
        yield* deps.integrations.revalidate(integration.integrationId);
        const current = Option.getOrElse(
          yield* deps.proposals.getProposal(proposal.proposalId),
          () => proposal,
        );
        return { done: isTerminal(current), value: current };
      }),
    });
    return value;
  });

/** A change that runs at once is worth a short wait; one that needs a person is not. */
const answerFor = (context: HubAppRequestContext, proposal: AgentControlProposal) =>
  Effect.flatMap(
    followRequest(
      context,
      proposal,
      proposal.status === "pending-user-approval" ? 0 : CHANGE_WAIT_MS,
    ),
    (current) => toRequest(context, current),
  );

export const targetThreadId = (proposal: AgentControlProposal): ThreadId | undefined => {
  const { plan, result } = proposal;
  if (
    plan.kind === "sendMessage" ||
    plan.kind === "interruptThread" ||
    plan.kind === "updateThread" ||
    plan.kind === "removeQueuedMessages" ||
    plan.kind === "runCommand"
  ) {
    return plan.threadId;
  }
  return result?.outcome === "completed"
    ? (result.createdThreadIds?.[0] ?? result.execution?.affectedThreadIds[0])
    : undefined;
};

/** The message a start or send wrote, named as the executor named it; null before it did. */
export const sentMessageId = ({
  plan,
  principal,
  result,
}: AgentControlProposal): MessageId | null =>
  (plan.kind === "createThreads" || plan.kind === "sendMessage") &&
  principal.kind === "external-integration" &&
  result?.execution !== undefined
    ? messageIdFrom(
        principal,
        operationSlug(result.execution.operationId),
        plan.kind === "createThreads" ? "create-0" : "send-message",
      )
    : null;

/** The thread's queue now. */
const readQueue = ({ deps }: HubAppRequestContext, threadId: ThreadId) =>
  Effect.map(
    readThreadMessages(deps.projections, { threadId, limit: 1, cursor: undefined }),
    ({ followUpQueue }) => followUpQueue?.entries ?? [],
  );

const countOf = (count: number, one: string) => `${count} ${one}${count === 1 ? "" : "s"}`;

/** The recorded reason without the words that only place it in Agent Control. */
const plainReason = (message: string): string => {
  const reason = message.replace(/^Agent Control plan validation failed \([\w-]+\): /u, "");
  return /[.!?]$/u.test(reason) ? reason : `${reason}.`;
};

const RETRY_WITH_NEW_ID = "Use a new requestId to ask again.";

type FoundOutcome = Partial<
  Pick<HubAppRequest, "thread" | "project" | "ahead" | "removedMessageIds">
>;

/** How a request stands, in words for the app. */
export const toRequest = (context: HubAppRequestContext, proposal: AgentControlProposal) =>
  Effect.gen(function* () {
    const answer = (
      state: HubAppRequestState,
      message: string,
      found: FoundOutcome = {},
    ): HubAppRequest => ({
      ...found,
      requestId: proposal.requestId,
      state,
      message,
      thread: found.thread ?? null,
      project: found.project ?? null,
    });
    switch (proposal.status) {
      case "pending-user-approval":
        return answer(
          "waiting",
          `This waits for approval: open Ryco on the device, or the Hub's home page, and answer the request there, before ${proposal.expiresAt}. Then check on this request.`,
        );
      case "approved":
      case "executing":
        return answer(
          "waiting",
          proposal.plan.kind === "createThreads"
            ? "Ryco is still setting the thread up. Nothing waits for you; check on this request again in a moment."
            : "Ryco is still working on this. Nothing waits for you; check on this request again in a moment.",
        );
      case "rejected":
      case "cancelled":
        return answer("refused", "The request was declined in Ryco on the device.");
      case "expired":
        return answer(
          "refused",
          `Nobody answered the request in Ryco in time, so nothing was done. ${RETRY_WITH_NEW_ID}`,
        );
      case "failed": {
        const error = proposal.result?.outcome === "failed" ? proposal.result.error : null;
        const reason = plainReason(error?.message ?? "Ryco could not do it");
        // A command that may have run in part is not one to simply run again.
        return answer(
          "failed",
          proposal.plan.kind === "runCommand" && error?.retryable === false
            ? reason
            : `${reason} ${RETRY_WITH_NEW_ID}`,
        );
      }
      case "completed":
        return yield* describeDone(context, proposal, answer);
    }
  });

const describeDone = (
  context: HubAppRequestContext,
  proposal: AgentControlProposal,
  answer: (state: HubAppRequestState, message: string, found?: FoundOutcome) => HubAppRequest,
) =>
  Effect.gen(function* () {
    const { plan } = proposal;
    if (plan.kind === "createProject" || plan.kind === "updateProject") {
      const project = yield* readProject(context, plan.projectId);
      const allowed = allowsProject(context.integration, plan.projectId);
      if (project === null || (plan.kind === "updateProject" && !allowed)) {
        return answer("done", "Done. The project is no longer there.");
      }
      return answer(
        "done",
        plan.kind === "createProject"
          ? `Added "${project.title}" as a project.${allowed ? "" : " This app may only use the projects picked for it, so add this one to them on the Hub, under Apps, to work in it."}`
          : `"${project.title}" is up to date.`,
        { project },
      );
    }
    const threadId = targetThreadId(proposal);
    const shell = threadId === undefined ? null : yield* findThread(context, threadId);
    if (shell === null) return answer("done", "Done. The thread is no longer there.");
    const view = yield* viewThread(context, shell);
    // Keep retries and queued sends pinned to this proposal even if a newer turn is active.
    const thread =
      plan.kind === "createThreads" || plan.kind === "sendMessage"
        ? { ...view, latestTurnId: `message:${proposal.proposalId}` }
        : view;
    const title = `"${thread.title}"`;
    switch (plan.kind) {
      case "createThreads": {
        const entry = plan.entries[0]!;
        return answer(
          "done",
          `Started ${title} in "${thread.project.title}" with ${describeSelection(yield* context.deps.getProviders, entry.modelSelection)}, ${
            entry.envMode === "worktree"
              ? `in its own worktree${thread.branch === null ? "" : ` on branch ${thread.branch}`}`
              : "in the project's own folder"
          }, running with ${RUNTIME_MODE_LABELS[entry.runtimeMode]}.`,
          { thread },
        );
      }
      case "sendMessage": {
        if (proposal.result?.execution?.delivery === "steered") {
          return answer("done", `${title} got the message in its running turn.`, { thread });
        }
        const messageId = sentMessageId(proposal);
        const ahead = (yield* readQueue(context, plan.threadId)).findIndex(
          (entry) => entry.messageId === messageId,
        );
        return answer(
          "done",
          ahead > 0
            ? `${title} has the message in its queue, after ${countOf(ahead, "other")}.`
            : `${title} has the message in its queue and takes it as soon as it is free.`,
          // A retry may find it sent: then it is nowhere in the queue.
          { thread, ...(ahead < 0 ? {} : { ahead }) },
        );
      }
      case "removeQueuedMessages": {
        const removedMessageIds = proposal.result?.execution?.removedMessageIds ?? [];
        if (plan.messages.length === 0) {
          return answer(
            "done",
            plan.scope === "own"
              ? `Nothing this app queued was waiting in ${title}.`
              : `Nothing to remove was waiting in ${title}.`,
            { thread, removedMessageIds },
          );
        }
        const missed = plan.messages.length - removedMessageIds.length;
        return answer(
          "done",
          `Removed ${countOf(removedMessageIds.length, "queued message")} from ${title}.${
            missed === 0
              ? ""
              : ` ${missed === 1 ? "One was" : `${missed} were`} sent or removed before that.`
          }`,
          { thread, removedMessageIds },
        );
      }
      case "interruptThread":
        return answer(
          "done",
          proposal.result?.execution?.interrupt === undefined
            ? `${title} had no running turn, so there was nothing to stop.`
            : `Stopped ${title}.`,
          { thread },
        );
      default:
        return answer("done", `${title} is up to date.`, { thread });
    }
  });

const readProject = (context: HubAppRequestContext, projectId: ProjectIdType) =>
  Effect.gen(function* () {
    const { deps } = context;
    const project = yield* deps.projections.getProjectShellById(projectId);
    return Option.isNone(project)
      ? null
      : toHubAppProject(project.value, {
          settings: yield* deps.getSettings,
          providers: yield* deps.getProviders,
        });
  });

const requireText = (text: string, what: string) => {
  const trimmed = text.trim();
  return trimmed.length > 0
    ? Effect.succeed(trimmed)
    : failCall("invalid", `The ${what} is empty. Say what the thread should do.`);
};

const ceilingOf = ({ integration }: HubAppRequestContext): RuntimeMode =>
  agentControlExternalCeiling(integration).runtimeMode;

const RAISE_CEILING =
  'To allow more, raise "Threads run with" for this app on the Hub, under Apps, and in Ryco on this device, under Settings → Connected apps.';

const ALLOW_QUEUE =
  'To allow more, turn on "Remove your queued messages" for this app on the Hub, under Apps, and ask for everyone\'s messages.';

export const startThread = (context: HubAppRequestContext, input: HubAppThreadsStartInput) =>
  Effect.gen(function* () {
    const { deps, integration } = context;
    const prompt = yield* requireText(input.prompt, "prompt");
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) => plan.kind === "createThreads" && plan.entries[0]?.prompt === prompt,
    );
    if (earlier !== null) return earlier;

    const project = yield* resolveProject(context, input.project);
    const providers = yield* deps.getProviders;
    const modelSelection = yield* resolveModelSelection({
      providers,
      settings: yield* deps.getSettings,
      project,
      model: input.model,
      agent: input.agent,
      effort: input.effort,
      speed: input.speed,
    });
    const ceiling = ceilingOf(context);
    if (input.runtimeMode !== undefined && isRuntimeModeAbove(input.runtimeMode, ceiling)) {
      return yield* failCall(
        "refused",
        `This app may start threads here with ${RUNTIME_MODE_LABELS[ceiling]} at most, not ${RUNTIME_MODE_LABELS[input.runtimeMode]}. Leave runtimeMode out to use that. ${RAISE_CEILING}`,
      );
    }
    const runtimeMode = supportedRuntimeMode(
      providers,
      modelSelection,
      input.runtimeMode ?? ceiling,
    );
    if (input.runtimeMode !== undefined && runtimeMode !== input.runtimeMode) {
      return yield* failCall(
        "invalid",
        `${describeSelection(providers, modelSelection)} cannot run with ${RUNTIME_MODE_LABELS[input.runtimeMode]}. Leave runtimeMode out, or name another model.`,
      );
    }

    const isRepository = isProjectRepository(project);
    const envMode = input.workspace ?? (isRepository ? "worktree" : "local");
    if (envMode === "worktree" && !isRepository) {
      return yield* failCall(
        "invalid",
        `"${project.title}" is not a Git repository, so a thread there has no worktree of its own. Leave workspace out to work in the project's folder.`,
      );
    }
    if (envMode === "local" && input.baseBranch !== undefined) {
      return yield* failCall(
        "invalid",
        "baseBranch is where a new worktree starts from; this thread works in the project's own folder. Leave one of the two out.",
      );
    }

    const entry: Plan<"createThreads">["entries"][number] = {
      projectId: project.id,
      title: input.title ?? threadTitleFromPrompt(prompt),
      prompt,
      modelSelection,
      runtimeMode,
      envMode,
      ...(input.baseBranch === undefined ? {} : { baseRef: input.baseBranch }),
    };
    const submitted = yield* deps.tasks.submitTask({
      integration,
      requestId: AgentControlRequestId.make(input.requestId),
      entry,
      promptSummary: promptSummary(context, { kind: "createThreads", entries: [entry] }),
    });
    const proposal = yield* deps.proposals.getProposal(submitted.task.proposalId);
    return Option.isNone(proposal)
      ? yield* failCall("failed", "Ryco lost track of the request. Try again.")
      : yield* answerFor(context, proposal.value);
  });

export const refuseArchived = (thread: OrchestrationThreadShell) =>
  thread.archivedAt === null
    ? Effect.void
    : failCall("refused", `"${thread.title}" is archived. Restore it first, then ask again.`);

export const sendMessage = (context: HubAppRequestContext, input: HubAppThreadsSendInput) =>
  Effect.gen(function* () {
    const text = yield* requireText(input.message, "message");
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) =>
        plan.kind === "sendMessage" && plan.threadId === input.threadId && plan.text === text,
    );
    if (earlier !== null) return earlier;
    const thread = yield* requireThread(context, input.threadId);
    yield* refuseArchived(thread);
    const ceiling = ceilingOf(context);
    if (isRuntimeModeAbove(thread.runtimeMode, ceiling)) {
      return yield* failCall(
        "refused",
        `"${thread.title}" runs with ${RUNTIME_MODE_LABELS[thread.runtimeMode]}, and this app may only use threads here that run with ${RUNTIME_MODE_LABELS[ceiling]} or less. ${RAISE_CEILING} Or start a new thread instead.`,
      );
    }
    return yield* submit(
      context,
      input.requestId,
      sendMessagePlan({
        requestId: AgentControlRequestId.make(input.requestId),
        threadId: thread.id,
        text,
        delivery: input.delivery ?? "queue",
      }),
    );
  });

const isRunningTurn = (thread: OrchestrationThreadShell): boolean =>
  thread.session?.status === "running" && thread.session.activeTurnId !== null;

export const stopThread = (context: HubAppRequestContext, input: HubAppThreadsStopInput) =>
  Effect.gen(function* () {
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) => plan.kind === "interruptThread" && plan.threadId === input.threadId,
    );
    if (earlier !== null) return earlier;
    const thread = yield* requireThread(context, input.threadId);
    // Also when no turn runs: that is recorded, so a retry does not stop one that begins later.
    return yield* submit(
      context,
      input.requestId,
      interruptThreadPlan({
        requestId: AgentControlRequestId.make(input.requestId),
        threadId: thread.id,
      }),
    );
  });

/**
 * Takes messages out of the queue: this app's own, or with the grant for it anyone's. Which ones is
 * settled now, so a person who approves it later approves these and none queued meanwhile.
 */
export const clearQueue = (context: HubAppRequestContext, input: HubAppThreadsQueueClearInput) =>
  Effect.gen(function* () {
    const { integration } = context;
    const scope = input.scope ?? "own";
    const named = input.messageIds === undefined ? null : new Set<string>(input.messageIds);
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) =>
        plan.kind === "removeQueuedMessages" &&
        plan.threadId === input.threadId &&
        plan.scope === scope &&
        (named === null || plan.messages.every(({ messageId }) => named.has(messageId))),
    );
    if (earlier !== null) return earlier;
    if (
      scope === "everyone" &&
      !integration.capabilities.includes(AGENT_CONTROL_CAPABILITIES.externalManageQueue)
    ) {
      return yield* failCall(
        "refused",
        `This app may only remove messages it queued itself. ${ALLOW_QUEUE}`,
      );
    }
    const thread = yield* requireThread(context, input.threadId);
    yield* refuseArchived(thread);
    const entries = (yield* readQueue(context, thread.id)).filter(
      (entry) => named === null || named.has(entry.messageId),
    );
    const waiting = entries.filter((entry) =>
      isRemovableBy(entry, integration.integrationId, scope),
    );
    const others = entries.filter(
      (entry) =>
        !isRemovableBy(entry, integration.integrationId, scope) && entry.status !== "steering",
    );
    if (named !== null && others.length > 0) {
      return yield* failCall(
        "refused",
        `${others.length === 1 ? "One of these messages was" : `${others.length} of these messages were`} not queued by this app, so nothing was removed. ${ALLOW_QUEUE}`,
      );
    }
    // Nothing to remove is recorded like a removal: a retry must not take what was queued since.
    return yield* submit(context, input.requestId, {
      kind: "removeQueuedMessages",
      threadId: thread.id,
      scope,
      messages: waiting.map((entry) => ({
        messageId: entry.messageId,
        preview: boundedText(entry.text, AGENT_CONTROL_QUEUED_MESSAGE_PREVIEW_MAX_CHARS).text,
      })),
    });
  });

export const updateThread = (context: HubAppRequestContext, input: HubAppThreadsUpdateInput) =>
  Effect.gen(function* () {
    const { deps } = context;
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) => plan.kind === "updateThread" && plan.threadId === input.threadId,
    );
    if (earlier !== null) return earlier;
    if (
      input.title === undefined &&
      input.archived === undefined &&
      input.model === undefined &&
      input.effort === undefined &&
      input.speed === undefined
    ) {
      return yield* failCall(
        "invalid",
        "Say what to change: title, archived, model, effort or speed.",
      );
    }
    const thread = yield* requireThread(context, input.threadId);
    if (input.archived === true && isRunningTurn(thread)) {
      return yield* failCall(
        "refused",
        `"${thread.title}" is still working. Stop it first, or wait for it, then archive it.`,
      );
    }
    const edits =
      input.title !== undefined ||
      input.model !== undefined ||
      input.effort !== undefined ||
      input.speed !== undefined;
    if (edits && input.archived !== false) yield* refuseArchived(thread);
    let modelSelection: ModelSelection | undefined;
    if (input.model !== undefined) {
      const project = yield* deps.projections.getProjectShellById(thread.projectId);
      modelSelection = yield* resolveModelSelection({
        providers: yield* deps.getProviders,
        settings: yield* deps.getSettings,
        project: Option.getOrElse(project, () => ({
          id: thread.projectId,
          defaultModelSelection: null,
        })),
        current: thread.modelSelection,
        model: input.model,
        effort: input.effort,
        speed: input.speed,
      });
    } else if (input.effort !== undefined || input.speed !== undefined) {
      modelSelection = yield* retuned(yield* deps.getProviders, thread.modelSelection, input);
    }
    return yield* submit(
      context,
      input.requestId,
      updateThreadPlan({
        requestId: AgentControlRequestId.make(input.requestId),
        threadId: thread.id,
        title: input.title,
        archived: input.archived,
        modelSelection,
      }),
    );
  });

/** A default holds the traits Ryco's own settings keep for one (`InitialModelSelection`). */
const asDefaultSelection = (selection: ModelSelection): ModelSelection => {
  const { options, ...rest } = selection;
  const kept = (options ?? []).filter((option) =>
    (INITIAL_MODEL_OPTION_IDS as ReadonlyArray<string>).includes(option.id),
  );
  return kept.length === 0 ? rest : { ...rest, options: kept };
};

/** The same model at another effort level, speed tier or both. */
const retuned = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  to: { readonly effort?: string | undefined; readonly speed?: HubAppSpeed | undefined },
) =>
  Effect.gen(function* () {
    const levelled =
      to.effort === undefined ? selection : yield* withEffort(providers, selection, to.effort);
    return to.speed === undefined ? levelled : yield* withSpeed(providers, levelled, to.speed);
  });

/** The same for every retry, so a request sent twice at once is one plan. */
const requestedProjectId = (context: HubAppRequestContext, requestId: string): ProjectIdType =>
  ProjectId.make(
    `project-${createHash("sha256")
      .update(`${context.integration.integrationId}:${requestId}`)
      .digest("hex")
      .slice(0, 32)}`,
  );

export const createProject = (context: HubAppRequestContext, input: HubAppProjectsCreateInput) =>
  Effect.gen(function* () {
    const { deps } = context;
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) => plan.kind === "createProject",
    );
    if (earlier !== null) return earlier;
    const path = expandHomePath(input.path);
    if (!isAbsolute(path)) {
      return yield* failCall(
        "invalid",
        "Give the folder's full path on the device, such as ~/code/app.",
      );
    }
    const known = (yield* visibleProjects(context)).find(
      (project) => project.workspaceRoot === resolve(path) && isOpenProject(project),
    );
    if (known !== undefined) {
      return {
        requestId: input.requestId,
        state: "done",
        message: `This folder is the project "${known.title}" already.`,
        thread: null,
        project: yield* readProject(context, known.id),
      } satisfies HubAppRequest;
    }
    const plan = yield* deps.projectPlans
      .prepareCreate({
        projectId: requestedProjectId(context, input.requestId),
        title: input.title ?? (basename(path) || path),
        workspaceRoot: path,
      })
      .pipe(
        // One answer for all of them: it says nothing about folders outside this app's projects.
        Effect.mapError(
          () =>
            new HubAppFailure(
              "failed",
              "This folder cannot be added: it does not exist on the device, Ryco may not use it, or it is a project already.",
            ),
        ),
      );
    return yield* submit(context, input.requestId, plan);
  });

export const updateProject = (context: HubAppRequestContext, input: HubAppProjectsUpdateInput) =>
  Effect.gen(function* () {
    const { deps } = context;
    const earlier = yield* replay(
      context,
      input.requestId,
      (plan) => plan.kind === "updateProject",
    );
    if (earlier !== null) return earlier;
    if (
      input.title === undefined &&
      input.defaultModel === undefined &&
      input.defaultEffort === undefined &&
      input.defaultSpeed === undefined
    ) {
      return yield* failCall(
        "invalid",
        "Say what to change: title, defaultModel, defaultEffort or defaultSpeed.",
      );
    }
    if (input.defaultSpeed === "ultrafast") {
      return yield* failCall(
        "invalid",
        "A project's default speed is standard or fast. Name ultrafast when you start a thread instead.",
      );
    }
    const project = yield* resolveProject(context, input.project);
    const settings = yield* deps.getSettings;
    const providers = yield* deps.getProviders;
    const before = settings.projectPreferences[project.id]?.initialModelSelection ?? null;
    const chosen =
      input.defaultModel !== undefined
        ? yield* resolveModelSelection({
            providers,
            settings,
            project,
            model: input.defaultModel,
            effort: input.defaultEffort,
            speed: input.defaultSpeed,
          })
        : input.defaultEffort !== undefined || input.defaultSpeed !== undefined
          ? yield* retuned(
              providers,
              resolveProjectPreferences({ settings, project }).initialModelSelection.value,
              { effort: input.defaultEffort, speed: input.defaultSpeed },
            )
          : null;
    const after = chosen === null ? null : asDefaultSelection(chosen);
    const titleChanges = input.title !== undefined && input.title !== project.title;
    const modelChanges = after !== null && JSON.stringify(after) !== JSON.stringify(before);
    if (!titleChanges && !modelChanges) {
      return {
        requestId: input.requestId,
        state: "done",
        message: `"${project.title}" is like that already.`,
        thread: null,
        project: toHubAppProject(project, { settings, providers }),
      } satisfies HubAppRequest;
    }
    const plan = yield* deps.projectPlans.prepareUpdate({
      projectId: project.id,
      expectedUpdatedAt: project.updatedAt,
      ...(titleChanges ? { title: input.title } : {}),
      ...(modelChanges && after !== null ? { initialModelSelection: { before, after } } : {}),
    });
    return yield* submit(context, input.requestId, plan);
  });

export const readRequest = (context: HubAppRequestContext, input: HubAppRequestsReadInput) =>
  Effect.gen(function* () {
    const found = yield* findRequest(context, input.requestId);
    if (Option.isNone(found)) {
      return yield* failCall(
        "not-found",
        "This app made no request with that requestId on this device.",
      );
    }
    const current = yield* followRequest(context, found.value, (input.timeoutSeconds ?? 0) * 1_000);
    return yield* toRequest(context, current);
  });
