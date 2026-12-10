// FILE: continueElsewhereCarryOver.ts
// Purpose: The web's ports for what a moved thread takes along beside it
//          ("Continue on another computer", docs/thread-forks.md): its pull
//          requests and their watches, linked Tasks, the pin and the draft, and
//          whether the move goes through the Hub (its 24 MB cap).
// Layer: Web glue for `ContinueElsewhereDialog`. What moves and in which order
//        is the shared runtime's (`carryOverContinueElsewhere`); this file reads
//        the stores and wires each node's calls behind its hosted capability
//        and reviewed readiness, like every other mutation of the dialog.

import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import { isArchivedThreadStub } from "@ryco/client-runtime/state/threads";
import type {
  ContinueElsewhereCarryOverInput,
  ContinueElsewherePullRequest,
  ContinueElsewhereWatch,
} from "@ryco/client-runtime/state/threads/continueElsewhere";
import { type EnvironmentId, type ScopedThreadRef, WS_METHODS } from "@ryco/contracts";
import type { ProjectExportArtifactEstimate } from "@ryco/contracts/project-copy";
import { readWorktreePullRequestLinks } from "@ryco/shared/worktreePullRequests";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readEnvironmentApi } from "../../environmentApi";
import { readNodeCatalog } from "../../environments/nodeCatalog";
import { readEnvironmentConnection } from "../../environments/runtime";
import { isHostedHubMode } from "../../env";
import { readHostedRpcCapability } from "../../hostedHub/capabilities";
import {
  type AppState,
  selectEnvironmentState,
  selectSidebarThreadSummaryByRef,
} from "../../store";
import { useUiStateStore } from "../../uiStateStore";

/** Pull requests a move links on the target at most; more stay linked on the source only. */
const MAX_CARRIED_PULL_REQUESTS = 10;

/** Whether the move goes through the Hub: either machine is reached by relay. */
export function continueElsewhereRelayed(
  sourceEnvironmentId: EnvironmentId,
  targetEnvironmentId: EnvironmentId,
): boolean {
  const catalog = readNodeCatalog();
  return [sourceEnvironmentId, targetEnvironmentId].some((environmentId) => {
    const transport = catalog.find((node) => node.environmentId === environmentId)?.transport;
    return transport === "relay" || (transport == null && isHostedHubMode());
  });
}

/** What the export would send of the checkout (estimates), or null when the source can't say. */
export async function continueElsewhereEstimates(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: Parameters<
    NonNullable<NonNullable<ReturnType<typeof readEnvironmentApi>>["projects"]["exportInspect"]>
  >[0]["projectId"];
  readonly checkoutPath: string | null;
}): Promise<ReadonlyArray<ProjectExportArtifactEstimate> | null> {
  const inspect = readEnvironmentApi(input.environmentId)?.projects.exportInspect;
  if (!inspect) return null;
  const inspection = await inspect({
    projectId: input.projectId,
    ...(input.checkoutPath ? { checkoutPath: input.checkoutPath as never } : {}),
  }).catch(() => null);
  return inspection?.estimates ?? null;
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

/** The source thread's pull requests and watches, read before the move. */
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
    .slice(0, MAX_CARRIED_PULL_REQUESTS)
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

/** One mutation on a node, behind its hosted capability and reviewed readiness. */
function guarded<Input, Output>(
  environmentId: EnvironmentId,
  method: string,
  call: (input: Input) => Promise<Output>,
): (input: Input) => Promise<Output> {
  return async (input) => {
    const capability = readHostedRpcCapability(method, environmentId);
    if (!capability.allowed) {
      throw new Error(capability.reason ?? "that machine accepts no changes right now");
    }
    captureReviewedSendReadiness(
      environmentId,
      () => readEnvironmentConnection(environmentId),
      "the connection changed",
    )();
    return call(input);
  };
}

/** Each node's calls the carry-over makes. */
export function continueElsewhereCarryOverPorts(input: {
  readonly sourceEnvironmentId: EnvironmentId;
  readonly targetEnvironmentId: EnvironmentId;
}): ContinueElsewhereCarryOverInput["ports"] {
  const { sourceEnvironmentId, targetEnvironmentId } = input;
  const sourceApi = readEnvironmentApi(sourceEnvironmentId);
  const targetApi = readEnvironmentApi(targetEnvironmentId);
  const targetClient = readEnvironmentConnection(targetEnvironmentId)?.client;
  const setTargetWatch = targetApi?.sourceControl.setPullRequestWatch;
  const setSourceWatch = sourceApi?.sourceControl.setPullRequestWatch;
  const listTasks = sourceApi?.server?.listLocalTasks;
  const updateTask = sourceApi?.server?.updateLocalTask;
  return {
    ...(targetClient
      ? {
          linkPullRequest: guarded(
            targetEnvironmentId,
            WS_METHODS.sourceControlLinkWorktreePullRequest,
            (request: Parameters<typeof targetClient.sourceControl.linkWorktreePullRequest>[0]) =>
              targetClient.sourceControl.linkWorktreePullRequest(request),
          ),
        }
      : {}),
    ...(setTargetWatch
      ? {
          setTargetWatch: guarded(
            targetEnvironmentId,
            WS_METHODS.sourceControlSetPullRequestWatch,
            setTargetWatch,
          ),
        }
      : {}),
    ...(setSourceWatch
      ? {
          setSourceWatch: guarded(
            sourceEnvironmentId,
            WS_METHODS.sourceControlSetPullRequestWatch,
            setSourceWatch,
          ),
        }
      : {}),
    ...(listTasks ? { listTasks } : {}),
    ...(updateTask
      ? {
          updateTask: guarded(sourceEnvironmentId, WS_METHODS.serverUpdateLocalTask, updateTask),
        }
      : {}),
  };
}

/**
 * What this browser keeps of the thread, moved to the new one: its pin and its unsent draft (the
 * text and images; references to the source's files and terminals stay, they name that machine).
 */
export function carryOverContinueElsewhereLocal(input: {
  readonly source: ScopedThreadRef;
  readonly target: ScopedThreadRef;
}): void {
  const ui = useUiStateStore.getState();
  if (ui.pinnedThreadKeys[scopedThreadKey(input.source)] === true) {
    ui.setThreadPinned(scopedThreadKey(input.target), true);
  }
  const drafts = useComposerDraftStore.getState();
  const draft = drafts.getComposerDraft(input.source);
  if (!draft) return;
  if (drafts.getComposerDraft(input.target)?.prompt) return;
  if (draft.prompt.trim().length > 0) drafts.setPrompt(input.target, draft.prompt);
  if (draft.images.length > 0) drafts.addImages(input.target, draft.images);
}
