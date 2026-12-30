import type { EnvironmentStateSink } from "@ryco/client-runtime/connection";
import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import { collectActiveTerminalThreadIds } from "@ryco/client-runtime/state/terminal";
import type { EnvironmentId } from "@ryco/contracts";
import {
  createPhoneEnvironmentStateSink,
  type PhoneStateSinkDriverHooks,
} from "@ryco/mobile-core/connection/environmentStateSink";

import { evictCheckpointDiffsForThread } from "../rpc/checkpointDiffAtoms";
import {
  clearDeletedThreadDraftByRef,
  markPromotedDraftThreadByRef,
  useComposerDraftStore,
} from "../state/composerDraftStore";
import { terminalHistoryMirrors } from "@ryco/mobile-core/features/terminal/model/terminalHistoryMirrors";
import { useTerminalStateStore } from "../state/terminalStateStore";
import {
  selectBootstrapCompleteForEnvironment,
  selectThreadShellsAcrossEnvironments,
  useStore,
} from "../state/threadsRuntime";

/**
 * Drop terminal state for threads the shells no longer list: archived, removed
 * or never listed (catch-up admitted before a snapshot arrived). An environment
 * whose shell has not arrived yet keeps what it has, since its threads are
 * simply not listed yet.
 */
export function reconcileMobileTerminalState(): void {
  const state = useStore.getState();
  const active = collectActiveTerminalThreadIds({
    snapshotThreads: selectThreadShellsAcrossEnvironments(state).map((thread) => ({
      key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      deletedAt: null,
      archivedAt: thread.archivedAt,
    })),
    draftThreadKeys: useComposerDraftStore.getState().listDraftThreadKeys(),
  });
  const terminals = useTerminalStateStore.getState();
  const threadKeys = new Set([
    ...Object.keys(terminals.terminalStateByThreadKey),
    ...Object.keys(terminals.terminalEventEntriesByKey).map((key) => key.split("\u0000")[0] ?? key),
  ]);
  for (const threadKey of threadKeys) {
    const ref = parseScopedThreadKey(threadKey);
    if (ref && !selectBootstrapCompleteForEnvironment(state, ref.environmentId)) {
      active.add(threadKey);
    }
  }
  terminals.removeOrphanedTerminalStates(active);
  terminalHistoryMirrors.prune((key) => active.has(key.split("\u0000")[0] ?? key));
}

/**
 * The shared phone state sink bound to this app's stores: composer drafts,
 * terminal state and checkpoint diffs, plus the snapshot-cache persistence seam.
 */
export function createMobileEnvironmentStateSink(
  input: Partial<PhoneStateSinkDriverHooks> & {
    readonly onEnvironmentProjectionChanged?: (environmentId: EnvironmentId) => void;
  } = {},
): EnvironmentStateSink {
  return createPhoneEnvironmentStateSink({
    ...input,
    // A shell upsert for a thread that did not exist means a local draft was
    // promoted to a real server thread: re-key its composer draft.
    onThreadAppeared: markPromotedDraftThreadByRef,
    // A thread that just became archived releases its terminal state and its
    // cached checkpoint diffs (one still on screen goes once released).
    onThreadArchived: (ref) => {
      useTerminalStateStore.getState().removeTerminalState(ref);
      evictCheckpointDiffsForThread(ref.threadId);
    },
    onThreadRemoved: (ref) => {
      clearDeletedThreadDraftByRef(ref);
      useTerminalStateStore.getState().removeTerminalState(ref);
      evictCheckpointDiffsForThread(ref.threadId);
    },
    // No mobile UI store; terminal state follows the listed threads.
    reconcileSnapshotDerivedState: reconcileMobileTerminalState,
    clearThreadDraft: clearDeletedThreadDraftByRef,
    clearProjectDraftThread: (ref) =>
      useComposerDraftStore.getState().clearProjectDraftThreadId(ref),
    clearTerminalState: (ref) => useTerminalStateStore.getState().removeTerminalState(ref),
  });
}
