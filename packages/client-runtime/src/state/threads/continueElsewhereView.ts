/**
 * What every client shows around "Continue on another computer" (the move itself is
 * `continueElsewhere.ts`; docs/thread-forks.md#continue-on-another-computer): whether a thread
 * may move at all, what the target machine takes, the progress in words, the failure notice, and
 * what the client's threads store holds of the thread that travels beside it (its pull requests,
 * watches and loaded attachments). Pure; the platforms read their stores and render.
 *
 * Loaded only with the move UI (subpath `@ryco/client-runtime/state/threads/continueElsewhereView`).
 */
import type { EnvironmentId, ProjectId, ScopedThreadRef, ServerConfig } from "@ryco/contracts";
import type {
  ProjectExportInspectInput,
  ProjectExportInspection,
} from "@ryco/contracts/project-copy";
import { isChatProject, type ProjectKindCarrier } from "@ryco/shared/projectKind";
import { threadProjectMoveBlockerMessage } from "@ryco/shared/threadMove";
import { readWorktreePullRequestLinks } from "@ryco/shared/worktreePullRequests";

import { formatCopyMegabytes } from "../../projectCopy/plan.ts";
import type { CarriedForkTargetCandidate } from "./carriedFork.ts";
import type { NodeTransport } from "../nodes/types.ts";
import { type AppState, selectEnvironmentState, selectSidebarThreadSummaryByRef } from "./store.ts";
import {
  CONTINUE_ELSEWHERE_COPY,
  type ContinueElsewhereOutcome,
  type ContinueElsewherePhase,
  type ContinueElsewhereProgress,
  type ContinueElsewherePullRequest,
  type ContinueElsewhereTarget,
  type ContinueElsewhereWatch,
} from "./continueElsewhere.ts";
import { threadSummaryMoveBlocker } from "./threadProjectMove.ts";
import { isArchivedThreadStub, type SidebarThreadSummary } from "./types.ts";

/**
 * A machine's provider instances as a carried move or fork reads them (`carriedForkModel` maps
 * the thread's model by driver; targets offer the instances of its driver).
 */
export function carriedForkProvidersOf(
  config:
    | {
        readonly providers: ReadonlyArray<
          Pick<
            ServerConfig["providers"][number],
            "instanceId" | "driver" | "enabled" | "displayName"
          >
        >;
      }
    | null
    | undefined,
): CarriedForkTargetCandidate["providers"] {
  return (config?.providers ?? []).map((provider) => ({
    instanceId: provider.instanceId,
    driver: provider.driver,
    enabled: provider.enabled,
    label: provider.displayName ?? provider.instanceId,
  }));
}

/** The part of a machine's server config the move reads: its capabilities. */
export interface ContinueElsewhereServerFacts {
  readonly environment: {
    readonly capabilities: {
      readonly projectCopy?: boolean | undefined;
      readonly threadForkCarried?: boolean | undefined;
      readonly threadForkCarriedWorkspace?: boolean | undefined;
      readonly threadForkCarriedArriving?: boolean | undefined;
      readonly threadForkCarriedTasks?: boolean | undefined;
    };
  };
}

/** Pull requests a move links on the target at most; more stay linked on the source only. */
export const CONTINUE_ELSEWHERE_MAX_PULL_REQUESTS = 10;

/**
 * The thread's own machine can send a move: it exports checkouts (`projectCopy`) and records the
 * continuation (`threadForkCarriedWorkspace` comes with `thread.continuation.record`).
 */
export function continueElsewhereSourceSupported(
  config: ContinueElsewhereServerFacts | null | undefined,
): boolean {
  const capabilities = config?.environment.capabilities;
  return capabilities?.projectCopy === true && capabilities?.threadForkCarriedWorkspace === true;
}

/**
 * Why the thread can't move now, or null: a chat without a project, a source machine too old to
 * send a move, an archived thread, or one that is not at rest (`threadSummaryMoveBlocker`).
 */
export function continueElsewhereBlockedReason(input: {
  readonly project: ProjectKindCarrier | null | undefined;
  readonly sourceConfig: ContinueElsewhereServerFacts | null | undefined;
  /** The thread's sidebar summary (`selectSidebarThreadSummaryByRef`). */
  readonly summary: object | null | undefined;
}): string | null {
  if (!input.project || isChatProject(input.project)) return CONTINUE_ELSEWHERE_COPY.blocked.chat;
  if (!continueElsewhereSourceSupported(input.sourceConfig)) {
    return CONTINUE_ELSEWHERE_COPY.blocked.sourceOutdated;
  }
  // An archived stub carries none of the idle fields: it is archived, which blocks a move.
  if (!input.summary || isArchivedThreadStub(input.summary)) {
    return threadProjectMoveBlockerMessage("thread-archived");
  }
  const blocker = threadSummaryMoveBlocker(input.summary as SidebarThreadSummary);
  return blocker === null ? null : threadProjectMoveBlockerMessage(blocker);
}

/**
 * What the target's server takes, from its advertised capabilities: the move in two steps (the
 * thread opens there before its files arrive; the client also needs its session to allow
 * `threads.forkCarriedArrive`), and the source's linked Tasks named on the moved thread's divider.
 */
export function continueElsewhereTargetTakes(
  config: ContinueElsewhereServerFacts | null | undefined,
): { readonly arriving: boolean; readonly tasks: boolean } {
  const capabilities = config?.environment.capabilities;
  return {
    arriving: capabilities?.threadForkCarriedArriving === true,
    tasks: capabilities?.threadForkCarriedTasks === true,
  };
}

/**
 * Whether the move goes through the Hub (its cap applies): either machine is reached by relay,
 * or its transport is unknown and `unknownIsRelay` says it would be.
 */
export function continueElsewhereRelayed(input: {
  readonly environmentIds: ReadonlyArray<EnvironmentId>;
  readonly transportOf: (environmentId: EnvironmentId) => NodeTransport | null | undefined;
  readonly unknownIsRelay: (environmentId: EnvironmentId) => boolean;
}): boolean {
  return input.environmentIds.some((environmentId) => {
    const transport = input.transportOf(environmentId);
    return transport === "relay" || (transport == null && input.unknownIsRelay(environmentId));
  });
}

/**
 * The source's export inspection of the thread's checkout (`projects.exportInspect`), for
 * `continueElsewhereExportCheck`; null when the node can't say.
 */
export async function readContinueElsewhereInspection<
  Inspection extends Partial<ProjectExportInspection> = ProjectExportInspection,
>(input: {
  readonly exportInspect: ((request: ProjectExportInspectInput) => Promise<Inspection>) | undefined;
  readonly projectId: ProjectId;
  readonly checkoutPath: string | null;
}): Promise<Inspection | null> {
  if (!input.exportInspect) return null;
  return input
    .exportInspect({
      projectId: input.projectId,
      // A path the store holds for the checkout; the node checks it is one of the project's.
      ...(input.checkoutPath
        ? { checkoutPath: input.checkoutPath as ProjectExportInspectInput["checkoutPath"] }
        : {}),
    })
    .catch(() => null);
}

/** The move is between its start and the request's answer (only Cancel stops it). */
export function continueElsewhereBusy(phase: ContinueElsewherePhase | "idle"): boolean {
  return phase !== "idle" && phase !== "failed" && phase !== "cancelled";
}

/** Cancel still stops the move: nothing went to the target yet. */
export function continueElsewhereCancellable(phase: ContinueElsewherePhase | "idle"): boolean {
  return phase === "reading" || phase === "packing" || phase === "uploading";
}

/** The progress in words (`CONTINUE_ELSEWHERE_COPY.phases`); empty when nothing runs. */
export function continueElsewherePhaseLabel(input: {
  readonly phase: ContinueElsewherePhase | "idle";
  readonly progress: Pick<ContinueElsewhereProgress, "uploadedBytes" | "totalBytes"> | null;
  readonly sourceLabel: string;
  readonly targetLabel: string;
}): string {
  switch (input.phase) {
    case "reading":
      return CONTINUE_ELSEWHERE_COPY.phases.reading;
    case "packing":
      return CONTINUE_ELSEWHERE_COPY.phases.packing(input.sourceLabel);
    case "uploading":
      return CONTINUE_ELSEWHERE_COPY.phases.uploading(
        formatCopyMegabytes(input.progress?.uploadedBytes ?? 0),
        formatCopyMegabytes(input.progress?.totalBytes ?? 0),
      );
    case "creating":
      return CONTINUE_ELSEWHERE_COPY.phases.creating(input.targetLabel);
    case "arriving":
      return CONTINUE_ELSEWHERE_COPY.phases.arriving(input.targetLabel);
    case "marking":
    case "done":
      return CONTINUE_ELSEWHERE_COPY.phases.marking(input.targetLabel);
    default:
      return "";
  }
}

/** How far the upload is (0–1); null while no byte count applies. */
export function continueElsewhereProgressFraction(
  phase: ContinueElsewherePhase | "idle",
  progress: Pick<ContinueElsewhereProgress, "uploadedBytes" | "totalBytes"> | null,
): number | null {
  return phase === "uploading" && progress && progress.totalBytes > 0
    ? Math.min(1, progress.uploadedBytes / progress.totalBytes)
    : null;
}

/**
 * The notice a failed move shows while the user is still on the original (not one that failed
 * after the thread had opened there: that goes back to the original with `arrivalFailed`).
 */
export function continueElsewhereFailureNotice(
  outcome: Extract<ContinueElsewhereOutcome, { readonly status: "failed" }>,
): { readonly message: string; readonly detail: string | null } {
  return {
    message: `${outcome.message} ${CONTINUE_ELSEWHERE_COPY.failedNothingChanged}`,
    detail: outcome.detail,
  };
}

/** A target that only lacks the project: the move offers to copy the project there first. */
export function continueElsewhereOffersProjectCopy(target: ContinueElsewhereTarget): boolean {
  return (
    !target.enabled &&
    target.disabledReason === CONTINUE_ELSEWHERE_COPY.target.noProject(target.label)
  );
}

/** The source thread's pull requests and watches, read from the store before the move. */
export function continueElsewhereSourceLinks(
  state: AppState,
  threadRef: ScopedThreadRef,
): {
  readonly pullRequests: ReadonlyArray<ContinueElsewherePullRequest>;
  readonly watches: ReadonlyArray<ContinueElsewhereWatch>;
} {
  const environment = selectEnvironmentState(state, threadRef.environmentId);
  const shell = environment.threadShellById[threadRef.threadId];
  const worktreeId = shell && "worktreeId" in shell ? shell.worktreeId : null;
  const worktree = worktreeId ? environment.worktreeById?.[worktreeId as never] : undefined;
  const pullRequests = (worktree ? readWorktreePullRequestLinks(worktree) : [])
    .slice(0, CONTINUE_ELSEWHERE_MAX_PULL_REQUESTS)
    .map((link) => ({ number: link.number, url: link.url ?? null }));
  const summary = selectSidebarThreadSummaryByRef(state, threadRef);
  const watchShell =
    summary && !isArchivedThreadStub(summary) ? summary.pullRequestWatches : undefined;
  const watches =
    watchShell !== undefined
      ? watchShell.active.map((watch) => ({
          number: watch.number,
          url: watch.url,
          news: watch.news,
          autoFix: watch.autoFix !== null,
        }))
      : [];
  return { pullRequests, watches };
}

/** The bytes of the attachments the thread's loaded messages hold (the pre-confirm estimate). */
export function continueElsewhereLoadedAttachmentBytes(
  state: AppState,
  threadRef: ScopedThreadRef,
): number {
  const environment = selectEnvironmentState(state, threadRef.environmentId);
  const messageIds = environment.messageIdsByThreadId?.[threadRef.threadId] ?? [];
  const messages = environment.messageByThreadId?.[threadRef.threadId];
  const seen = new Set<string>();
  let bytes = 0;
  for (const messageId of messageIds) {
    for (const attachment of messages?.[messageId]?.attachments ?? []) {
      if (attachment.type !== "image" && attachment.type !== "file") continue;
      if (attachment.id === undefined || seen.has(attachment.id)) continue;
      seen.add(attachment.id);
      bytes += attachment.sizeBytes ?? 0;
    }
  }
  return bytes;
}
