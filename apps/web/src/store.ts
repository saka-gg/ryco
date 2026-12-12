import { retargetPreviewFileSessions } from "./components/previewFileSessionRegistry";
import { useComposerDraftStore } from "./composerDraftStore";
import {
  configureThreadsRuntime,
  setThreadsRuntimeConfigurator,
} from "@ryco/client-runtime/state/threads";

import { getPrimaryKnownEnvironment } from "./environments/primary";
import { resolveEnvironmentHttpUrl } from "./environments/runtime";
import { isHostedHubMode } from "./env";
import { webClock, webFrameScheduler, webObservability } from "./platform";

setThreadsRuntimeConfigurator(() => {
  configureThreadsRuntime({
    onCheckoutRelocated: (input) => {
      useComposerDraftStore.getState().retargetCheckoutPath(input);
      retargetPreviewFileSessions(input);
    },
    clock: { now: () => webClock.now() },
    frameScheduler: { scheduleFrame: (callback) => webFrameScheduler.scheduleFrame(callback) },
    observability: webObservability,
    isHostedHubMode: () => isHostedHubMode(),
    // Only the primary node serves browser-readable attachment URLs. A Desktop Hub
    // node can have no HTTP address and a paired node can require a bearer token.
    // Leaving the URL unset uses the thread's authorized attachment RPC.
    resolveAttachmentPreviewUrl: ({ environmentId, attachmentId }) =>
      environmentId === getPrimaryKnownEnvironment()?.environmentId
        ? resolveEnvironmentHttpUrl({
            environmentId,
            pathname: `/attachments/${encodeURIComponent(attachmentId)}`,
          })
        : undefined,
  });
});

export {
  applyOrchestrationEvent,
  applyOrchestrationEvents,
  applyShellEvent,
  createEnvironmentFallbackThreadRefSelector,
  createProjectSelectorByRef,
  createShellEventCoalescer,
  createThreadSelectorAcrossEnvironments,
  createThreadSelectorByRef,
  getThreadFromEnvironmentState,
  removeEnvironmentState,
  removeThreadByRef,
  selectBootstrapCompleteForActiveEnvironment,
  selectBootstrapCompleteForEnvironment,
  selectDelegatedChildThreadsForThreadRef,
  selectEnvironmentState,
  selectProjectByRef,
  selectProjectsAcrossEnvironments,
  selectProjectsForEnvironment,
  selectSidebarThreadSummaryByRef,
  selectSidebarThreadsAcrossEnvironments,
  selectSidebarThreadsForProjectRef,
  selectSidebarThreadsForProjectRefs,
  selectSidebarWorktreesAcrossEnvironments,
  selectSidebarWorktreesForProjectRef,
  selectSidebarWorktreesForProjectRefs,
  selectThreadAvailabilityByRef,
  selectThreadByRef,
  selectThreadExistsByRef,
  selectThreadIdsByProjectRef,
  selectThreadShellsAcrossEnvironments,
  selectWorkingDelegatedDescendants,
  selectThreadsAcrossEnvironments,
  selectThreadsForEnvironment,
  setActiveEnvironmentId,
  setSidebarWorktreeTitle,
  setThreadBranch,
  setThreadError,
  syncServerShellSnapshot,
  syncServerThreadDetail,
  useStore,
} from "@ryco/client-runtime/state/threads";
export type {
  AppState,
  EnvironmentState,
  ShellEventCoalescer,
  ThreadAvailability,
} from "@ryco/client-runtime/state/threads";
