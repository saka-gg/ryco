import {
  activateHostedNode,
  clearHostedNodeScopedState as clearCoreHostedNodeScopedState,
  deactivateHostedNode,
  suspendHostedNode,
} from "@ryco/client-runtime/authorization";
import { clearAllProjectIconCaches } from "@ryco/client-runtime/connection";
import { dailyRecapCache } from "@ryco/client-runtime/state/dailyRecap";
import { clearParkedNotesDrafts } from "@ryco/client-runtime/state/notes";
import { statisticsSnapshotCache } from "@ryco/client-runtime/usage";
import type { EnvironmentId } from "@ryco/contracts";

import { useComposerDraftStore } from "../composerDraftStore";
import { useCommandPaletteStore } from "../commandPaletteStore";
import {
  closeAddProject,
  closeCopyProject,
} from "../components/projectNodes/projectNodesDialogStore";
import { readPrimaryEnvironmentDescriptor } from "../environments/primary";
import { forgetRememberedProjectPreferences } from "../hooks/newDraftDefaults";
import { useMessageQueueStore } from "../messageQueueStore";
import { threadReadingPositions } from "../persistence/threadReadingPositions";
import { setModelPickerOpen } from "../modelPickerOpenState";
import { clearAccountScopedKeyedQueries, clearKeyedQueriesForEnvironment } from "../rpc/keyedQuery";
import { clearProjectAtomState, clearProjectAtomStateForEnvironment } from "../rpc/projectAtoms";
import { clearGitAtomState, clearGitAtomStateForEnvironment } from "../rpc/gitAtoms";
import {
  clearCheckpointDiffCacheForEnvironment,
  clearCheckpointDiffState,
} from "../rpc/providerAtoms";
import {
  clearEnvironmentServerConfigs,
  clearServerConfigState,
  clearServerState,
  clearWelcomeState,
  forgetEnvironmentServerConfig,
  isEnvironmentServerConfigShown,
} from "../rpc/serverState";
import { useSettingsDialogStore } from "../settingsDialogStore";
import { clearShortcutModifierState } from "../shortcutModifierState";
import { useStore } from "../store";
import { useTerminalStateStore } from "../terminalStateStore";
import { useThreadSelectionStore } from "../threadSelectionStore";
import { useUiStateStore } from "../uiStateStore";
import { resetWebE2eeSession } from "./e2eeSession";

/** Browser/UI clearing catalog only. Core lifecycle owns the call ordering. */
export function clearWebHostedNodeScopedState(environmentId: EnvironmentId): void {
  // docs/relay-e2ee-protocol.md §13's per-channel projection is node-scoped and
  // belongs here: a status that outlives the channel that earned it describes a
  // connection that no longer exists. Only this environment's entry goes; a
  // channel to another node keeps its own.
  //
  // §12.1'S LATCH DELIBERATELY DOES NOT. It is APPLICATION-SESSION state, and
  // this catalog runs on every node teardown — `deactivateCurrentHostedNode`
  // calls it on the node being left, including on the A→B switch that
  // `activateHostedNode` performs. Clearing here therefore returned every
  // already-latched selection to `legacy-eligible`, which RELAXES §12.1.1's
  // classification rather than tightening it: a Hub that then withholds the §5.3
  // carrier past `T_ADV` takes row K13 instead of row K14, and the buffered
  // application sends go onto the relay as plaintext on a selection that had
  // already proven the node speaks §4 in this same session. The latch ends where
  // §12.1 says it ends — with the application session — and
  // `watchWebHostedSessionForE2ee` is what ends it, on sign-out.
  resetWebE2eeSession(environmentId);
  clearKeyedQueriesForEnvironment(environmentId);
  // Project search, branch and checkpoint-diff caches of the other environments
  // survive the teardown of this one.
  clearProjectAtomStateForEnvironment(environmentId);
  clearGitAtomStateForEnvironment(environmentId);
  clearCheckpointDiffCacheForEnvironment(environmentId);
  // A hosted node switch is a transport disposal, not account teardown. Keep
  // list-safe rows and environment-keyed drafts/UI while stripping live
  // sessions and liveness from only the environment that lost its channel.
  useStore.getState().demoteEnvironmentStateToCachedSnapshot(environmentId, Date.now());
  // Owner-only analytics are not list-safe: never repaint them after leaving the node.
  statisticsSnapshotCache.forget(environmentId);
  dailyRecapCache.forget(environmentId);
  // Only the left environment's config goes; another environment's entry
  // survives the switch. The global config atoms follow the active entry while
  // the shell's projection is mounted, but a switch can render without it, so
  // the left environment's config leaves the atoms here too.
  if (isEnvironmentServerConfigShown(environmentId)) clearServerConfigState();
  forgetEnvironmentServerConfig(environmentId);
  // The welcome is the primary connection's, and the node being left is that
  // primary (its descriptor is replaced only after this runs): its bootstrap
  // thread, project and cwd must not be replayed against the next node.
  if (readPrimaryEnvironmentDescriptor()?.environmentId === environmentId) clearWelcomeState();
}

/** Account-session teardown. Unlike a node switch, this may clear every environment-keyed UI. */
export function clearWebHostedAccountScopedState(): void {
  for (const environmentId of Object.keys(useStore.getState().environmentStateById)) {
    useStore.getState().removeEnvironmentState(environmentId as EnvironmentId);
  }
  useComposerDraftStore.setState({
    draftsByThreadKey: {},
    draftThreadsByThreadKey: {},
    logicalProjectDraftThreadKeyByLogicalProjectKey: {},
    stickyModelSelectionByProvider: {},
    stickyActiveProvider: null,
  });
  clearParkedNotesDrafts();
  forgetRememberedProjectPreferences();
  useTerminalStateStore.setState({
    terminalStateByThreadKey: {},
    terminalLaunchContextByThreadKey: {},
    terminalEventEntriesByKey: {},
    nextTerminalEventId: 1,
  });
  // `reset` bumps the queue epoch; the drain coordinator observes it and drops
  // in-flight completions from the previous account.
  useMessageQueueStore.getState().reset();
  useCommandPaletteStore.getState().setOpen(false);
  closeAddProject();
  closeCopyProject();
  useSettingsDialogStore.getState().closeSettings();
  setModelPickerOpen(false);
  clearShortcutModifierState();
  useThreadSelectionStore.getState().clearSelection();
  useUiStateStore.setState({
    projectExpandedById: {},
    projectOrder: [],
    projectFoldersById: {},
    projectFolderOrder: [],
    projectTreeOrder: [],
    pinnedThreadKeys: {},
    threadLastVisitedAtById: {},
    threadChangedFilesExpandedById: {},
    threadWorkEntryExpandedById: {},
    defaultAdvertisedEndpointKey: null,
  });
  threadReadingPositions.clear();
  // Path hints, export inspections, work-item refs and hub reads, of every
  // node this account reached, including nodes no longer listed.
  clearAccountScopedKeyedQueries();
  clearProjectAtomState();
  clearGitAtomState();
  clearCheckpointDiffState();
  statisticsSnapshotCache.clear();
  dailyRecapCache.clear();
  clearEnvironmentServerConfigs();
  clearServerState();
  // Project artwork outlives a connection (it is keyed by node), not an account.
  clearAllProjectIconCaches();
}

export {
  activateHostedNode,
  deactivateHostedNode,
  suspendHostedNode,
  clearCoreHostedNodeScopedState as clearHostedNodeScopedState,
};
