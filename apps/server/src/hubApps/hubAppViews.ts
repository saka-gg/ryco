/**
 * What a connected app sees of a project, a thread and a message. Never a path or a credential.
 *
 * @module hubApps/hubAppViews
 */
import { basename } from "node:path";

import type {
  OrchestrationMessage,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ServerProvider,
  ServerSettings,
} from "@ryco/contracts";
import type {
  HubAppMessage,
  HubAppProject,
  HubAppThread,
  HubAppThreadStatus,
} from "@ryco/contracts/hub-app-calls";
import { heldOnlyForDelegationSlot } from "@ryco/shared/delegationSlot";
import { redactDiagnosticText } from "@ryco/shared/diagnosticRedaction";
import { isChatProject } from "@ryco/shared/projectKind";
import { truncateUnicodeSafe } from "@ryco/shared/String";
import { isThreadTurnRunning } from "@ryco/shared/turnRunning";
import { applicableUsageLimit } from "@ryco/shared/usageLimit";

import { redactAgentControlSecretText } from "../agentControl/secretRedaction.ts";
import { isGitRepository } from "../git/Utils.ts";
import { resolveProjectPreferences } from "../project/projectPreferences.ts";
import { modelName } from "./hubAppModels.ts";

/** What Ryco calls a chat that belongs to no project; its folder's name says nothing. */
const NO_PROJECT_TITLE = "No project";

/** Redacts as every external Agent Control read does. */
export const redactText = (text: string): string =>
  redactDiagnosticText(redactAgentControlSecretText(text));

export const projectFolder = (project: Pick<OrchestrationProjectShell, "workspaceRoot">) =>
  basename(project.workspaceRoot) || null;

/** A Git checkout, so its threads can work in worktrees of their own. */
export const isProjectRepository = (project: OrchestrationProjectShell): boolean =>
  !isChatProject(project) && isGitRepository(project.workspaceRoot);

export const toHubAppProject = (
  project: OrchestrationProjectShell,
  context: {
    readonly settings: ServerSettings;
    readonly providers: ReadonlyArray<ServerProvider>;
  },
): HubAppProject => ({
  projectId: project.id,
  title: project.title,
  folder: projectFolder(project),
  isRepository: isProjectRepository(project),
  defaultModel: modelName(
    context.providers,
    resolveProjectPreferences({ settings: context.settings, project }).initialModelSelection.value,
  ),
  updatedAt: project.updatedAt,
});

/** A message this recent that no turn took up yet still starts one. */
const TURN_START_GRACE_MS = 2 * 60_000;
const CLOCK_SKEW_MS = 5_000;

/**
 * The thread's newest message is on its way to the agent: the thread exists, or its queue just
 * sent one, and the session has not said anything since. Without this a thread reads as idle right
 * after it was started.
 */
const isTurnStarting = (thread: OrchestrationThreadShell, nowMs: number): boolean => {
  if (thread.latestUserMessageAt === null) return false;
  const sentAt = Date.parse(thread.latestUserMessageAt);
  const age = nowMs - sentAt;
  return (
    age < TURN_START_GRACE_MS &&
    age > -CLOCK_SKEW_MS &&
    [thread.session?.updatedAt, thread.latestTurn?.completedAt].every(
      (at) => at == null || Date.parse(at) < sentAt,
    )
  );
};

/** Where a thread stands, and what its person has to do when it waits for them. */
export const threadStatus = (
  thread: OrchestrationThreadShell,
  nowMs: number = Date.now(),
): { readonly status: HubAppThreadStatus; readonly waitingFor: string | null } => {
  const waiting = (waitingFor: string) => ({ status: "waiting" as const, waitingFor });
  if (thread.hasPendingApprovals) return waiting("an approval in Ryco");
  if (thread.hasPendingUserInput) return waiting("an answer to its question in Ryco");
  if (isThreadTurnRunning(thread.session, thread.latestTurn) || thread.backgroundLiveness != null) {
    return { status: "working", waitingFor: null };
  }
  if (thread.archivedAt !== null) return { status: "idle", waitingFor: null };
  if (isTurnStarting(thread, nowMs)) return { status: "working", waitingFor: null };
  const limit = applicableUsageLimit(thread);
  if (limit !== null) {
    return waiting(
      `its usage limit to reset${limit.resetAt === null ? "" : ` at ${limit.resetAt}`}`,
    );
  }
  const queue = thread.followUpQueueSummary;
  if (queue !== undefined) {
    if (queue.headStatus === "failed") return waiting("a queued message to be retried in Ryco");
    // The node sends the next one itself within moments, unless something holds the queue.
    return queue.hold === null || heldOnlyForDelegationSlot(queue.hold)
      ? { status: "working", waitingFor: null }
      : waiting("its queued messages to be resumed in Ryco");
  }
  if (thread.session?.status === "error" || thread.latestTurn?.state === "error") {
    return { status: "failed", waitingFor: null };
  }
  return thread.hasActionableProposedPlan
    ? waiting("a look at the plan it proposes in Ryco")
    : { status: "idle", waitingFor: null };
};

export const toHubAppThread = (
  thread: OrchestrationThreadShell,
  context: {
    readonly project: OrchestrationProjectShell | undefined;
    readonly providers: ReadonlyArray<ServerProvider>;
  },
): HubAppThread => ({
  threadId: thread.id,
  title: thread.title,
  project: {
    projectId: thread.projectId,
    title:
      context.project === undefined || isChatProject(context.project)
        ? NO_PROJECT_TITLE
        : context.project.title,
  },
  ...threadStatus(thread),
  model: modelName(context.providers, thread.modelSelection),
  branch: thread.branch,
  archived: thread.archivedAt !== null,
  updatedAt: thread.updatedAt,
});

/** Read past a cut before redacting, so a secret at the cut is never shown in part. */
const REDACTION_MARGIN_CHARS = 4_096;

/** The start of `text`, redacted, at most `maxChars` long. */
export const boundedText = (
  text: string,
  maxChars: number,
): { readonly text: string; readonly truncated: boolean } => {
  const redacted = redactText(text.slice(0, maxChars + REDACTION_MARGIN_CHARS));
  const cut = truncateUnicodeSafe(redacted, maxChars);
  return {
    text: cut,
    truncated: cut.length < redacted.length || text.length > maxChars + REDACTION_MARGIN_CHARS,
  };
};

export const toHubAppMessage = (
  message: OrchestrationMessage,
  maxChars: number,
): HubAppMessage => ({
  messageId: message.id,
  role: message.role,
  ...boundedText(message.text, maxChars),
  at: message.createdAt,
});
