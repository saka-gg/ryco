import { parseScopedThreadKey, scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  collectActiveTerminalThreadIds,
  createTerminalEventAdmission,
  createTerminalStateStore,
} from "@ryco/client-runtime/state/terminal";
import {
  selectBootstrapCompleteForEnvironment,
  selectEnvironmentState,
  selectThreadShellsAcrossEnvironments,
  useStore,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";

import { terminalHistoryMirrors } from "./model/terminalHistoryMirrors.ts";

/**
 * What this phone knows of the machines' terminals, whether one is on screen or not: the shells of
 * each chat, whether a command runs in them, and the output of those shown lately. In memory only;
 * what a shell printed never reaches this device's storage.
 */
export function createTerminals() {
  const store = createTerminalStateStore();

  /** Drops what belongs to chats their machine no longer lists, once it has said which it has. */
  const reconcile = () => {
    const threads = useStore.getState();
    const active = collectActiveTerminalThreadIds({
      snapshotThreads: selectThreadShellsAcrossEnvironments(threads).map((thread) => ({
        key: scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
        deletedAt: null,
        archivedAt: thread.archivedAt,
      })),
      draftThreadKeys: [],
    });
    const state = store.getState();
    const known = new Set([
      ...Object.keys(state.terminalStateByThreadKey),
      ...Object.keys(state.terminalEventEntriesByKey).map((key) => key.split("\u0000")[0] ?? key),
    ]);
    for (const key of known) {
      const ref = parseScopedThreadKey(key);
      if (ref && !selectBootstrapCompleteForEnvironment(threads, ref.environmentId)) {
        active.add(key);
      }
    }
    state.removeOrphanedTerminalStates(active);
    terminalHistoryMirrors.prune((key) => active.has(key.split("\u0000")[0] ?? key));
  };

  const forgetThread = (ref: ScopedThreadRef) => {
    const key = scopedThreadKey(ref);
    store.getState().removeTerminalState(ref);
    terminalHistoryMirrors.prune((mirror) => mirror.split("\u0000")[0] !== key);
  };

  return {
    store,
    historyMirrors: terminalHistoryMirrors,
    /** Every connection's terminal events; those of a chat that is archived or gone are dropped. */
    applyEvent: createTerminalEventAdmission({
      readServerThreadArchivedAt: (ref) =>
        selectEnvironmentState(useStore.getState(), ref.environmentId).threadShellById[ref.threadId]
          ?.archivedAt,
      // A chat of this phone has no shell before its machine knows it.
      hasDraftThread: () => false,
      applyTerminalEvent: (ref, event) => store.getState().applyTerminalEvent(ref, event),
      isShellBootstrapped: (environmentId) =>
        selectBootstrapCompleteForEnvironment(useStore.getState(), environmentId),
    }),
    reconcile,
    forgetThread,
    /** A machine that was removed or signed out of: nothing its shells printed stays. */
    forgetEnvironment: (environmentId: EnvironmentId) => {
      const belongs = (key: string) =>
        parseScopedThreadKey(key.split("\u0000")[0] ?? key)?.environmentId === environmentId;
      const state = store.getState();
      const threads = new Set(
        [
          ...Object.keys(state.terminalStateByThreadKey),
          ...Object.keys(state.terminalEventEntriesByKey),
          ...Object.keys(state.terminalLaunchContextByThreadKey),
        ].flatMap((key) => (belongs(key) ? [key.split("\u0000")[0] ?? key] : [])),
      );
      for (const key of threads) {
        const ref = parseScopedThreadKey(key);
        if (ref) state.removeTerminalState(ref);
      }
      terminalHistoryMirrors.prune((key) => !belongs(key));
    },
  };
}

export type Terminals = ReturnType<typeof createTerminals>;
