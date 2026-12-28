import {
  HostedHubApiError,
  type HostedHubFailureReason,
} from "@ryco/client-runtime/authorization/hubApiError";
import type {
  DesktopHubAccountMethod,
  DesktopHubAccountRequest,
} from "@ryco/contracts/desktop-hub-account";

export { HostedHubApiError };

type HubAccountApi = typeof import("./hubAccountApi").hubAccountApi;
type Answer<Method extends DesktopHubAccountMethod> = Awaited<ReturnType<HubAccountApi[Method]>>;

/**
 * Main ran the call with the Hub client the website uses too, which checked
 * what the Hub answered, so the value is that client's own.
 */
async function ask<Method extends DesktopHubAccountMethod>(
  request: Extract<DesktopHubAccountRequest, { readonly method: Method }>,
): Promise<Answer<Method>> {
  const hubAccount = window.desktopBridge?.hubAccount;
  if (hubAccount === undefined) throw new HostedHubApiError("session_invalid", 401);
  const result = await hubAccount(request);
  if (result.ok) return result.value as Answer<Method>;
  throw new HostedHubApiError(
    result.code,
    result.status,
    result.retryAfterMs,
    undefined,
    undefined,
    result.reason as HostedHubFailureReason | undefined,
  );
}

/** `./hubAccountApi` for the desktop app's window (`DesktopBridge.hubAccount`). */
export const hubAccountApi: HubAccountApi = {
  getAccountProfile: () => ask<"getAccountProfile">({ method: "getAccountProfile" }),
  changeUsername: (username) => ask<"changeUsername">({ method: "changeUsername", username }),
  listAccountSessions: () => ask<"listAccountSessions">({ method: "listAccountSessions" }),
  revokeAccountSession: (sessionId) =>
    ask<"revokeAccountSession">({ method: "revokeAccountSession", sessionId }),
  revokeOtherAccountSessions: () =>
    ask<"revokeOtherAccountSessions">({ method: "revokeOtherAccountSessions" }),
  listNodes: () => ask<"listNodes">({ method: "listNodes" }),
  renameNode: (nodeId, label) => ask<"renameNode">({ method: "renameNode", nodeId, label }),
  revokeNode: (nodeId, reasonCode) =>
    ask<"revokeNode">({ method: "revokeNode", nodeId, reasonCode }),
  lookupNodeEnrollment: (deviceCode) =>
    ask<"lookupNodeEnrollment">({ method: "lookupNodeEnrollment", deviceCode }),
  approveNodeEnrollment: (deviceCode) =>
    ask<"approveNodeEnrollment">({ method: "approveNodeEnrollment", deviceCode }),
  denyNodeEnrollment: (deviceCode) =>
    ask<"denyNodeEnrollment">({ method: "denyNodeEnrollment", deviceCode }),
  getHubApps: () => ask<"getHubApps">({ method: "getHubApps" }),
  updateHubApp: (connectionId, input) =>
    ask<"updateHubApp">({ method: "updateHubApp", connectionId, input }),
  disconnectHubApp: (connectionId) =>
    ask<"disconnectHubApp">({ method: "disconnectHubApp", connectionId }),
  createHubAppToken: (input) => ask<"createHubAppToken">({ method: "createHubAppToken", input }),
  listHubAppActivity: (connectionId) =>
    ask<"listHubAppActivity">({ method: "listHubAppActivity", connectionId }),
};
