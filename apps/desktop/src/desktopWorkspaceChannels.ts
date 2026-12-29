import type { DesktopBridge, DesktopWorkspaceStateSummary } from "@ryco/contracts";

export const DESKTOP_WORKSPACE_IPC = {
  getState: "desktop:workspace-get-state",
  refreshCatalog: "desktop:workspace-refresh-catalog",
  renameDevice: "desktop:workspace-rename-device",
  publishSnapshot: "desktop:workspace-publish-snapshot",
  retainScope: "desktop:workspace-retain-scope",
  renewScope: "desktop:workspace-renew-scope",
  releaseScope: "desktop:workspace-release-scope",
  setBackgrounded: "desktop:workspace-set-backgrounded",
  purgeCache: "desktop:workspace-purge-cache",
  beginVerification: "desktop:workspace-begin-verification",
  cancelVerification: "desktop:workspace-cancel-verification",
  verifyApproval: "desktop:workspace-verify-approval",
  publishThreadContent: "desktop:workspace-publish-thread-content",
  publishThreadContentChanges: "desktop:workspace-publish-thread-content-changes",
  publishTaskList: "desktop:workspace-publish-task-list",
  getTaskList: "desktop:workspace-get-task-list",
  getOfflineReviews: "desktop:workspace-get-offline-reviews",
  editOfflineReview: "desktop:workspace-edit-offline-review",
  getThreadContent: "desktop:workspace-get-thread-content",
  getThreadContentCacheEnabled: "desktop:workspace-get-thread-content-cache-enabled",
  setThreadContentCacheEnabled: "desktop:workspace-set-thread-content-cache-enabled",
  stateChanged: "desktop:workspace-state-changed",
  connectionCommand: "desktop:workspace-connection-command",
  prepareTransport: "desktop:workspace-prepare-transport",
  activateTransport: "desktop:workspace-activate-transport",
  sendTransport: "desktop:workspace-send-transport",
  closeTransport: "desktop:workspace-close-transport",
  reportConnection: "desktop:workspace-report-connection",
  reportDirectRoute: "desktop:workspace-report-direct-route",
  transportEvent: "desktop:workspace-transport-event",
  /** One-way: the app document saw the browser `online` event. */
  networkOnline: "desktop:workspace-network-online",
} as const;

/** Renewing a lease main already dropped, typically after the renderer slept past it. */
export const DESKTOP_WORKSPACE_LEASE_EXPIRED_MESSAGE = "Desktop workspace scope lease expired.";
/**
 * Main answers an expired renewal with this value instead of rejecting: Electron logs every
 * rejected `ipcMain.handle` call with its stack, and this one is routine (the renderer just
 * retains a fresh lease). The preload turns it back into a rejection.
 */
export const DESKTOP_WORKSPACE_LEASE_EXPIRED_REPLY = { leaseExpired: true } as const;

export function isDesktopWorkspaceLeaseExpiredError(error: unknown): boolean {
  return error instanceof Error && error.message === DESKTOP_WORKSPACE_LEASE_EXPIRED_MESSAGE;
}

export function isDesktopWorkspaceLeaseExpiredReply(value: unknown): boolean {
  return (
    typeof value === "object" &&
    value !== null &&
    (value as { readonly leaseExpired?: unknown }).leaseExpired === true
  );
}

/** The renderer can opt out of the catalog reply without opting out of the renewal result. */
export function createDesktopWorkspaceRenewer(
  invoke: (leaseId: string, reply?: "ack") => Promise<unknown>,
): NonNullable<DesktopBridge["renewDesktopWorkspaceScope"]> {
  function renew(leaseId: string): Promise<DesktopWorkspaceStateSummary>;
  function renew(leaseId: string, reply: "ack"): Promise<void>;
  async function renew(
    leaseId: string,
    reply?: "ack",
  ): Promise<DesktopWorkspaceStateSummary | void> {
    const result = await (reply === "ack" ? invoke(leaseId, reply) : invoke(leaseId));
    if (isDesktopWorkspaceLeaseExpiredReply(result)) {
      throw new Error(DESKTOP_WORKSPACE_LEASE_EXPIRED_MESSAGE);
    }
    // Older main processes ignore the optional argument and return their usual summary.
    if (reply !== "ack") return result as DesktopWorkspaceStateSummary;
  }
  return renew;
}
