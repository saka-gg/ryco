/**
 * What the desktop app's window may ask of the Hub account, answered by desktop main with its own
 * Hub session (`DesktopBridge.hubAccount`, docs/hosted-hub-client.md). The session's key and token
 * never leave main.
 *
 * A closed list: an account's everyday settings, its devices and its connected apps. What needs a
 * person's proof again (passkeys, password, two-factor, email, recovery codes, deleting the
 * account) stays on the Hub's website.
 *
 * @module desktopHubAccount
 */
import * as Schema from "effect/Schema";

import { rejectExcessProperties } from "./baseSchemas.ts";
import { HubAppConnectionId, HubAppTokenCreateInput, HubAppUpdateInput } from "./hubApps.ts";
import { RelayNodeId } from "./relayNodeId.ts";

const Text = (maxLength: number) =>
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(maxLength));

const call = <const Method extends string, const Fields extends Schema.Struct.Fields>(
  method: Method,
  fields: Fields,
) => Schema.Struct({ method: Schema.Literal(method), ...fields }).pipe(rejectExcessProperties);

export const DesktopHubAccountCall = Schema.Union([
  call("getAccountProfile", {}),
  call("changeUsername", { username: Text(64) }),
  call("listAccountSessions", {}),
  call("revokeAccountSession", { sessionId: Text(128) }),
  call("revokeOtherAccountSessions", {}),
  call("listNodes", {}),
  call("renameNode", { nodeId: RelayNodeId, label: Text(256) }),
  call("revokeNode", { nodeId: RelayNodeId, reasonCode: Text(64) }),
  call("lookupNodeEnrollment", { deviceCode: Text(64) }),
  call("approveNodeEnrollment", { deviceCode: Text(64) }),
  call("denyNodeEnrollment", { deviceCode: Text(64) }),
  call("getHubApps", {}),
  call("updateHubApp", { connectionId: HubAppConnectionId, input: HubAppUpdateInput }),
  call("disconnectHubApp", { connectionId: HubAppConnectionId }),
  call("createHubAppToken", { input: HubAppTokenCreateInput }),
  call("listHubAppActivity", { connectionId: HubAppConnectionId }),
]);
export type DesktopHubAccountCall = typeof DesktopHubAccountCall.Type;
/** As the window sends it; main decodes. */
export type DesktopHubAccountRequest = typeof DesktopHubAccountCall.Encoded;
export type DesktopHubAccountMethod = DesktopHubAccountCall["method"];

/**
 * The Hub client's own answer, or its error by code: main never passes on what the Hub, or the
 * network, said in words. `session_invalid`: main has no Hub session.
 */
export type DesktopHubAccountResult =
  | { readonly ok: true; readonly value: unknown }
  | {
      readonly ok: false;
      readonly code: string;
      readonly status: number;
      readonly retryAfterMs?: number;
      /** The Hub client's own name for a failure on this side of the Hub, such as no connection. */
      readonly reason?: string;
    };
