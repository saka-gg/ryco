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
import type { ContinueElsewhereCarryOverInput } from "@ryco/client-runtime/state/threads/continueElsewhere";
import {
  continueElsewhereRelayed as isContinueElsewhereRelayed,
  readContinueElsewhereInspection,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import {
  type EnvironmentId,
  type ProjectId,
  type ScopedThreadRef,
  WS_METHODS,
} from "@ryco/contracts";

import { useComposerDraftStore } from "../../composerDraftStore";
import { readEnvironmentApi } from "../../environmentApi";
import { readNodeCatalog } from "../../environments/nodeCatalog";
import { readEnvironmentConnection } from "../../environments/runtime";
import { isHostedHubMode } from "../../env";
import { readHostedRpcCapability } from "../../hostedHub/capabilities";
import { type AppState } from "../../store";
import { useUiStateStore } from "../../uiStateStore";

/** Whether the move goes through the Hub: either machine is reached by relay. */
export function continueElsewhereRelayed(
  sourceEnvironmentId: EnvironmentId,
  targetEnvironmentId: EnvironmentId,
): boolean {
  const catalog = readNodeCatalog();
  return isContinueElsewhereRelayed({
    environmentIds: [sourceEnvironmentId, targetEnvironmentId],
    transportOf: (environmentId) =>
      catalog.find((node) => node.environmentId === environmentId)?.transport,
    unknownIsRelay: () => isHostedHubMode(),
  });
}

/**
 * What the export would send of the checkout (its estimates and changed Git LFS files), or null
 * when the source can't say.
 */
export function continueElsewhereInspection(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly checkoutPath: string | null;
}) {
  return readContinueElsewhereInspection({
    exportInspect: readEnvironmentApi(input.environmentId)?.projects.exportInspect,
    projectId: input.projectId,
    checkoutPath: input.checkoutPath,
  });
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
