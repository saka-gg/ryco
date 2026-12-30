import {
  getWsConnectionStatusForEnvironment,
  subscribeEnvironmentServerConfigs,
  type WsConnectionStatus,
} from "@ryco/client-runtime/rpc";
import { scopedThreadKey, scopeProjectRef, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  readCheckpointRevertPhase,
  subscribeCheckpointReverts,
} from "@ryco/client-runtime/state/session";
import {
  createThreadSelectorByRef,
  isArchivedThreadStub,
  selectEnvironmentHydratedFromCacheAt,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  selectSidebarWorktreesAcrossEnvironments,
  selectThreadAvailabilityByRef,
  selectThreadDetailLoaded,
  selectThreadLiveDetailLoaded,
  useStore,
} from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { AGENT_CONTROL_WS_METHODS } from "@ryco/contracts/agent-control-constants";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { threadFilesArriving } from "@ryco/shared/threadFork";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { retainThreadDetailScopes } from "../../connection/threadDetailScopes.ts";
import { homeEnvironmentsSource } from "../chats/homeEnvironments.ts";
import { wsUiStateForEnvironment } from "../connection/model/connectionRows.ts";
import type { ThreadParams } from "./contract.ts";
import {
  connectionReasonCopy,
  readConnectionReason,
  subscribeConnectionReasons,
} from "./connectionReason.ts";
import { threadTexts } from "./texts.ts";
import { deriveThreadCachedView } from "./model/threadCachedViewModel.ts";
import {
  createThreadChromeSelector,
  createThreadSummaryChromeSelector,
} from "./model/threadChromeModel.ts";
import { findThreadWorktree } from "./model/threadHeaderModel.ts";
import type { ThreadServices } from "./services.ts";

const isConnected = (status: WsConnectionStatus) => wsUiStateForEnvironment(status) === "connected";

/**
 * One chat as every topic and command here sees it: the thread, its machine, and what may be
 * done to it right now. Topics and commands read the same answers, so a button is never offered
 * by one rule and refused by another.
 */
export function createThreadReader(services: ThreadServices, params: ThreadParams) {
  const environmentId = EnvironmentId.make(params.environmentId);
  const threadId = ThreadId.make(params.threadId);
  const ref = scopeThreadRef(environmentId, threadId);
  const key = scopedThreadKey(ref);
  const environments = homeEnvironmentsSource(services.core);
  const selectThread = createThreadSelectorByRef(ref);
  const selectChrome = createThreadChromeSelector();
  const selectSummary =
    createThreadSummaryChromeSelector<
      NonNullable<ReturnType<typeof selectSidebarThreadSummaryByRef>>
    >();

  const filesArrivingIn = derived(
    ({ activities }: { readonly activities: Parameters<typeof threadFilesArriving>[0] }) =>
      threadFilesArriving(activities) !== null,
  );

  const read = () => {
    const state = useStore.getState();
    const thread = selectThread(state);
    const summary = selectSummary(selectSidebarThreadSummaryByRef(state, ref));
    const environment =
      environments.read().find((candidate) => candidate.environmentId === environmentId) ?? null;
    const hydratedFromCacheAt = selectEnvironmentHydratedFromCacheAt(state, environmentId);
    const staleDetail = environment?.staleDetail ?? null;
    const cachedInput = {
      hydratedFromCacheAt,
      // Only what is saved needs one: a chat read since stays as it is until it is read anew.
      degradedReason:
        hydratedFromCacheAt === null
          ? null
          : readConnectionReason(services.core.registry, environmentId),
      reasonCopy: connectionReasonCopy(threadTexts.read()),
      staleDetail,
    };
    const cached = deriveThreadCachedView({ ...cachedInput, hasMessages: true });
    const liveDetailLoaded = selectThreadLiveDetailLoaded(state, ref);
    const connection = services.supervisor.read(environmentId);
    const mayCall = (method: string) => readNodeMethodCapability(connection, environmentId, method);
    const dispatching = mayCall(ORCHESTRATION_WS_METHODS.dispatchCommand);
    const proposals = mayCall(AGENT_CONTROL_WS_METHODS.acceptProposal);
    const watching = mayCall(WS_METHODS.sourceControlSetPullRequestWatch);
    const online = isConnected(getWsConnectionStatusForEnvironment(environmentId));
    const connected = online && dispatching.allowed;
    const composer = services.composer.read();
    const session = thread?.session ?? null;
    const running = session?.status === "running";
    const chrome = selectChrome(thread);
    const filesArriving =
      chrome !== undefined && filesArrivingIn({ activities: chrome.activities });
    const sendBusy = composer?.sendBusy(key) === true;
    const config = services.readConfig(environmentId);
    return {
      thread,
      /** The same thread, unchanged while only a reply's text grows. */
      chrome,
      summary: summary && !isArchivedThreadStub(summary) ? summary : null,
      environment,
      environmentState: state.environmentStateById[environmentId],
      project: thread
        ? (selectProjectByRef(state, scopeProjectRef(environmentId, thread.projectId)) ?? null)
        : null,
      worktree: thread
        ? findThreadWorktree(thread, selectSidebarWorktreesAcrossEnvironments(state))
        : null,
      worktrees: selectSidebarWorktreesAcrossEnvironments(state),
      config,
      availability: selectThreadAvailabilityByRef(state, ref),
      detailLoaded: selectThreadDetailLoaded(state, ref),
      /** What is here of the chat came from its machine since it connected, not from a saved copy. */
      liveDetailLoaded,
      online,
      /** Messages before the ones held here are only on the machine. */
      hasOlderMessages:
        state.environmentStateById[environmentId]?.threadHistoryByThreadId?.[threadId]?.messages
          ?.hasMoreBefore === true,
      /** The machine's own window says what waits here, also to a phone that may only read. */
      detailIsCurrent: online && liveDetailLoaded && !cached.promptsDisabled,
      cached,
      cachedInput,
      /** The machine takes a change now: its socket is up and, through the Hub, its session allows it. */
      connected,
      /** Why not, when the Hub session is what refuses. */
      refusal: dispatching.reason,
      /** Agent Control has a role of its own. */
      mayDecideProposals: connected && proposals.allowed,
      maySetPullRequestWatch: online && watching.allowed && !cached.actionsDisabled,
      proposalRefusal: dispatching.reason ?? proposals.reason,
      /** Cards from a saved chat are shown, not answered: the machine's own window confirms them. */
      promptsDisabled: cached.promptsDisabled || !liveDetailLoaded || !connected,
      /** The turn whose work reads "Working…": never one a saved copy still calls running. */
      runningTurnId:
        !cached.headerForcedOffline && thread?.latestTurn?.state === "running"
          ? thread.latestTurn.turnId
          : null,
      running,
      sendBusy,
      /** A moved chat takes no turn before its files are here. */
      filesArriving,
      revertOffered:
        readCheckpointRevertPhase(key) === null &&
        !sendBusy &&
        !running &&
        connected &&
        !cached.actionsDisabled,
      /** The chat can take a turn now (a plan can be implemented). */
      canTakeTurn:
        connected &&
        !cached.actionsDisabled &&
        !sendBusy &&
        !filesArriving &&
        services.overlays.implementing.get(key) === undefined,
      mutationReady: environment?.mutationReady === true,
    };
  };

  return {
    environmentId,
    threadId,
    ref,
    key,
    read,
    subscribe: (listener: () => void) =>
      subscribeAll(
        [
          environments.subscribe,
          (changed) => useStore.subscribe(changed),
          subscribeEnvironmentServerConfigs,
          subscribeCheckpointReverts,
          subscribeConnectionReasons,
          threadTexts.subscribe,
          services.composer.subscribe,
          services.overlays.implementing.subscribe,
        ],
        listener,
      ),
    /** Keeps the machine streaming the chat; `focused` is the screen in front. */
    retain: (focused: boolean) => {
      const release = services.supervisor.retainThreadDetailSubscription(environmentId, threadId, {
        view: true,
      });
      const blur = focused
        ? services.supervisor.focusThreadDetailView(environmentId, threadId)
        : null;
      const releaseMachine = retainThreadDetailScopes(environmentId, threadId);
      return () => {
        blur?.();
        releaseMachine();
        release();
      };
    },
  };
}

export type ThreadReader = ReturnType<typeof createThreadReader>;
export type ThreadView = ReturnType<ThreadReader["read"]>;
