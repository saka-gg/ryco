import type { WorkspaceState } from "./workspaceModel.ts";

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
