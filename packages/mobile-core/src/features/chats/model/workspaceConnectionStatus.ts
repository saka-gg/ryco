import type { WorkspaceState } from "./workspaceModel.ts";

/** What a machine on its way back is called wherever it is named. */
export const RECONNECTING = "Reconnecting…";

export function shouldShowWorkspaceConnectionStatus(state: WorkspaceState): boolean {
  return (
    state.networkStatus === "offline" ||
    state.connectionError !== null ||
    isWorkspaceConnectionBusy(state) ||
    (state.hasLoadedShellSnapshot && !state.hasReadyEnvironment)
  );
}

export function workspaceConnectionStatusLabel(state: WorkspaceState): string {
  if (state.networkStatus === "offline") return "You are offline";
  if (state.connectionError !== null) return state.connectionError;
  if (state.hasLoadedShellSnapshot && !state.hasReadyEnvironment)
    return "Saved view · Machines unavailable";
  if (state.hasConnectingEnvironment) return "Loading workspace...";
  if (state.hasPendingShellSnapshot) {
    return state.hasLoadedShellSnapshot ? "Syncing threads..." : "Loading threads...";
  }
  return "Not connected";
}

/** Whether the first list is still on its way: the line shows a spinner. */
export function isWorkspaceConnectionBusy(state: WorkspaceState): boolean {
  return (
    !state.hasLoadedShellSnapshot &&
    (state.hasConnectingEnvironment || state.hasPendingShellSnapshot)
  );
}

export interface ConnectionNotice {
  readonly label: string;
  /** Something is on its way: the line shows a spinner. */
  readonly busy: boolean;
  /** The line offers "Try again". */
  readonly canRetry: boolean;
}

/**
 * The line over the list while the workspace is not live, null otherwise. A
 * machine on its way back is said to be one, over saved rows as well: "Machines
 * unavailable" is for those nothing brings back. While one machine is connected
 * the workspace works, and the others speak from their own rows.
 */
export function workspaceConnectionNotice(input: {
  readonly workspace: WorkspaceState;
  readonly reconnecting: boolean;
  readonly failing: boolean;
  readonly stopped: string | null;
}): ConnectionNotice | null {
  const { workspace } = input;
  // A paired machine is tried for good, and says what went wrong meanwhile.
  const failing = input.failing || workspace.connectionError !== null;
  if (workspace.networkStatus !== "offline" && !workspace.hasReadyEnvironment) {
    if (input.reconnecting) return { label: RECONNECTING, busy: true, canRetry: failing };
    if (input.stopped !== null) return { label: input.stopped, busy: false, canRetry: true };
  }
  if (!shouldShowWorkspaceConnectionStatus(workspace)) return null;
  const busy = isWorkspaceConnectionBusy(workspace);
  return {
    label: workspaceConnectionStatusLabel(workspace),
    busy,
    canRetry: (failing || !busy) && workspace.networkStatus !== "offline",
  };
}
