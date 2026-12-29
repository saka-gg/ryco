/**
 * Answers the renderer's Hub account requests (`DesktopHubAccountCall`) with main's Hub client.
 *
 * @module desktopHubAccount
 */
import { HostedHubApiError, type HostedHubApi } from "@ryco/client-runtime/authorization";
import type {
  DesktopHubAccountCall,
  DesktopHubAccountMethod,
  DesktopHubAccountResult,
} from "@ryco/contracts/desktop-hub-account";

/** The part of the Hub client the renderer reaches, and nothing else of it. */
export type DesktopHubAccountApi = Pick<HostedHubApi, DesktopHubAccountMethod>;

const run = (api: DesktopHubAccountApi, call: DesktopHubAccountCall): Promise<unknown> => {
  switch (call.method) {
    case "getAccountProfile":
      return api.getAccountProfile();
    case "changeUsername":
      return api.changeUsername(call.username);
    case "listAccountSessions":
      return api.listAccountSessions();
    case "revokeAccountSession":
      return api.revokeAccountSession(call.sessionId);
    case "revokeOtherAccountSessions":
      return api.revokeOtherAccountSessions();
    case "listNodes":
      return api.listNodes();
    case "renameNode":
      return api.renameNode(call.nodeId, call.label);
    case "revokeNode":
      return api.revokeNode(call.nodeId, call.reasonCode);
    case "lookupNodeEnrollment":
      return api.lookupNodeEnrollment(call.deviceCode);
    case "approveNodeEnrollment":
      return api.approveNodeEnrollment(call.deviceCode);
    case "denyNodeEnrollment":
      return api.denyNodeEnrollment(call.deviceCode);
    case "getHubApps":
      return api.getHubApps();
    case "updateHubApp":
      return api.updateHubApp(call.connectionId, call.input);
    case "disconnectHubApp":
      return api.disconnectHubApp(call.connectionId);
    case "createHubAppToken":
      return api.createHubAppToken(call.input);
    case "listHubAppActivity":
      return api.listHubAppActivity(call.connectionId);
  }
};

export async function runDesktopHubAccountCall(
  api: DesktopHubAccountApi,
  call: DesktopHubAccountCall,
): Promise<DesktopHubAccountResult> {
  try {
    return { ok: true, value: await run(api, call) };
  } catch (cause) {
    if (!(cause instanceof HostedHubApiError)) {
      return { ok: false, code: "unavailable", status: 503 };
    }
    return {
      ok: false,
      code: cause.code,
      status: cause.status,
      ...(cause.retryAfterMs === undefined ? {} : { retryAfterMs: cause.retryAfterMs }),
      ...(cause.reason === null ? {} : { reason: cause.reason }),
    };
  }
}
