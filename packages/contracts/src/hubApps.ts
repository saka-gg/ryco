/**
 * Connected apps (`docs/hub-apps.md`): an assistant outside Ryco (ChatGPT, Claude, Cursor, any MCP
 * client) that a Hub account lets reach its nodes through one MCP server on the Hub,
 * `<hub>/mcp`, signed in with OAuth or with an access token made on the Hub.
 *
 * This module holds what an app may do and the Hub's account API for managing apps. How the Hub
 * hands an app's request to a node is in `hubAppCalls.ts`.
 */
import * as Schema from "effect/Schema";

import { rejectExcessProperties } from "./baseSchemas.ts";
import { HubAppApprovals, HubAppBrand, HubAppConnectionId } from "./hubAppPrimitives.ts";
import { RelayNodeId } from "./relayNodeId.ts";
import { RuntimeMode } from "./runtimeMode.ts";
import { SpaceRole } from "./spaceRole.ts";

export * from "./hubAppPrimitives.ts";

// --- What an app may do ------------------------------------------------------------

/**
 * What an account lets an app do, also the OAuth scopes the Hub offers. Every app sees the names
 * of the devices it may use; everything else needs one of these.
 *
 * - `projects:read`: list projects, and the agents and models a device offers.
 * - `threads:read`: list, read, search and wait for threads.
 * - `changes:read`: read the code changes a thread made.
 * - `threads:write`: start threads, send messages, stop, rename and archive.
 * - `projects:write`: add projects and change their name and default model.
 */
export const HUB_APP_PERMISSIONS = [
  "projects:read",
  "threads:read",
  "changes:read",
  "threads:write",
  "projects:write",
] as const;
export const HubAppPermission = Schema.Literals(HUB_APP_PERMISSIONS);
export type HubAppPermission = typeof HubAppPermission.Type;

const HubAppPermissions = Schema.Array(HubAppPermission).check(
  Schema.isMaxLength(HUB_APP_PERMISSIONS.length),
);

/**
 * Permissions added after the first release. `permissions` is a closed list, so one more value there
 * would make an older node refuse every request of the app, and an older desktop app fail to show
 * any. These travel beside it in `morePermissions`, which older ends leave out and newer ones read
 * as open strings: each side ignores a name it does not know and never drops it.
 *
 * - `queue:write`: take any message out of a thread's queue, the person's own included. What an app
 *   queued itself it may always remove with `threads:write`, which this needs too.
 * - `commands:run`: run a command in a thread's folder, where the device allows it. Needs
 *   `threads:write`.
 */
export const HUB_APP_LATER_PERMISSIONS = ["queue:write", "commands:run"] as const;
export const HubAppLaterPermission = Schema.Literals(HUB_APP_LATER_PERMISSIONS);
export type HubAppLaterPermission = typeof HubAppLaterPermission.Type;
export const HubAppMorePermissions = Schema.Array(
  Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
).check(Schema.isMaxLength(32));

export const HUB_APP_NODES_MAX = 100;
export const HUB_APP_PROJECTS_PER_NODE_MAX = 200;
export const HUB_APP_NAME_MAX_CHARS = 80;

/** Every device of the account, later ones included, or only the ones named. */
export const HubAppNodeScope = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("all") }),
  Schema.Struct({
    kind: Schema.Literal("selected"),
    nodeIds: Schema.Array(RelayNodeId).check(Schema.isMaxLength(HUB_APP_NODES_MAX)),
  }),
]);
export type HubAppNodeScope = typeof HubAppNodeScope.Type;

/** A node's opaque project id, as the Hub stores it. The Hub never learns a project's name. */
export const HubAppProjectId = Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(255));

/** The projects an app may use on one node. A node with no entry has no project limit. */
export const HubAppProjectLimit = Schema.Struct({
  nodeId: RelayNodeId,
  projectIds: Schema.Array(HubAppProjectId).check(
    Schema.isMaxLength(HUB_APP_PROJECTS_PER_NODE_MAX),
  ),
});
export type HubAppProjectLimit = typeof HubAppProjectLimit.Type;

/** The access a person gives an app, chosen when it connects and changed later on the Hub. */
export const HubAppAccess = Schema.Struct({
  permissions: HubAppPermissions,
  /**
   * {@link HUB_APP_LATER_PERMISSIONS} it has. A client sends back what it does not know; an update
   * without the field (an older client's) leaves them as they are.
   */
  morePermissions: Schema.optionalKey(HubAppMorePermissions),
  /** The most a thread the app starts may do on its own, and what it gets unless it asks for less. */
  maxRuntimeMode: RuntimeMode,
  approvals: HubAppApprovals,
  nodeScope: HubAppNodeScope,
  projectLimits: Schema.Array(HubAppProjectLimit).check(Schema.isMaxLength(HUB_APP_NODES_MAX)),
});
export type HubAppAccess = typeof HubAppAccess.Type;

/** What the connect page offers first: read everything, start threads that ask before commands. */
export const DEFAULT_HUB_APP_ACCESS: HubAppAccess = {
  permissions: ["projects:read", "threads:read", "changes:read", "threads:write"],
  maxRuntimeMode: "auto-accept-edits",
  approvals: "none",
  nodeScope: { kind: "all" },
  projectLimits: [],
};

// --- Hub account API (browser session, CSRF on every change) ---------------------------

const EpochMs = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0));

export const HubAppAuthorizationId = Schema.String.check(
  Schema.isPattern(/^har_[A-Za-z0-9_-]{43}$/u),
);
export type HubAppAuthorizationId = typeof HubAppAuthorizationId.Type;

const HubAppName = Schema.Trim.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(HUB_APP_NAME_MAX_CHARS),
);

/**
 * The software asking. Its name is what it says about itself; `host` (where the sign-in returns
 * to) and `identityHost` are the parts the Hub can vouch for, so the connect page shows them.
 */
export const HubAppClient = Schema.Struct({
  name: Schema.String.check(Schema.isMaxLength(HUB_APP_NAME_MAX_CHARS)),
  /**
   * The website that published the app's client metadata, when it identified itself that way.
   * `null`: it registered itself, so nothing but `host` says who it is.
   */
  identityHost: Schema.NullOr(Schema.String.check(Schema.isMaxLength(253))),
  /** The host the sign-in returns to, `localhost` for an app on the person's own computer. */
  host: Schema.String.check(Schema.isMaxLength(253)),
  /** A brand the Hub recognizes from those hosts, for its icon; `null` for any other. */
  brand: Schema.NullOr(HubAppBrand),
});
export type HubAppClient = typeof HubAppClient.Type;

export const HUB_APP_ACCOUNT_LABEL_MAX_CHARS = 120;
/** Which account of the assistant's this is, in the person's own words: an email, "work". */
const HubAppAccountLabel = Schema.Trim.check(
  Schema.isNonEmpty(),
  Schema.isMaxLength(HUB_APP_ACCOUNT_LABEL_MAX_CHARS),
);

/**
 * The account at the assistant's provider behind a connection. No assistant tells an MCP server
 * whose account it is, so the label is the person's to give. Clients hide it until asked.
 */
export const HubAppAccount = Schema.Struct({
  label: Schema.NullOr(HubAppAccountLabel),
  /**
   * A short code for the anonymous account id some assistants send with a request (ChatGPT does,
   * not always), the same for the same account; `null`: none was ever sent. It says that two
   * connections share an account, or that one changed hands, never whose it is.
   */
  reference: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9A-F]{4}-[0-9A-F]{4}$/u))),
});
export type HubAppAccount = typeof HubAppAccount.Type;

export const HubAppConnection = Schema.Struct({
  connectionId: HubAppConnectionId,
  name: HubAppName,
  /** Absent from a Hub that predates it. */
  account: Schema.optionalKey(HubAppAccount),
  /** `oauth`: the app signed in. `token`: an access token made on the Hub. */
  kind: Schema.Literals(["oauth", "token"]),
  client: Schema.NullOr(HubAppClient),
  access: HubAppAccess,
  createdAt: EpochMs,
  updatedAt: EpochMs,
  lastUsedAt: Schema.NullOr(EpochMs),
  /** When it stops working unless it is used (`oauth`) or renewed (`token`); `null`: never. */
  expiresAt: Schema.NullOr(EpochMs),
});
export type HubAppConnection = typeof HubAppConnection.Type;

/**
 * Whether apps can use a node now. `on`: yes. `off`: its owner has not turned connected apps on
 * in Ryco on that node. `offline`: not connected to the Hub. `unsupported`: its Ryco predates
 * connected apps.
 */
export const HubAppNodeStatus = Schema.Literals(["on", "off", "offline", "unsupported"]);
export type HubAppNodeStatus = typeof HubAppNodeStatus.Type;

export const HubAppNode = Schema.Struct({
  nodeId: RelayNodeId,
  environmentId: Schema.String.check(Schema.isMaxLength(128)),
  label: Schema.String,
  role: SpaceRole,
  status: HubAppNodeStatus,
  /** The node's own ceilings while it is online and supports apps. */
  maxRuntimeMode: Schema.NullOr(RuntimeMode),
  approvals: Schema.NullOr(HubAppApprovals),
});
export type HubAppNode = typeof HubAppNode.Type;

export const HUB_APPS_PATH = "/api/account/apps";
/** `GET`: `HubAppsOverview`. */
export const HubAppsOverview = Schema.Struct({
  protocolVersion: Schema.Literal(1),
  mcpUrl: Schema.String,
  /** The {@link HUB_APP_LATER_PERMISSIONS} this Hub can give; absent: none of them. */
  laterPermissions: Schema.optionalKey(HubAppMorePermissions),
  connections: Schema.Array(HubAppConnection),
  nodes: Schema.Array(HubAppNode),
});
export type HubAppsOverview = typeof HubAppsOverview.Type;

/** `POST /api/account/apps/<connectionId>/update` answers `HubAppConnectionResult`. */
export const hubAppUpdatePath = (connectionId: HubAppConnectionId): string =>
  `${HUB_APPS_PATH}/${connectionId}/update`;
export const HubAppUpdateInput = Schema.Struct({
  name: Schema.optionalKey(HubAppName),
  /** `null` takes the label away. */
  accountLabel: Schema.optionalKey(Schema.NullOr(HubAppAccountLabel)),
  access: Schema.optionalKey(HubAppAccess),
}).pipe(rejectExcessProperties);
export type HubAppUpdateInput = typeof HubAppUpdateInput.Type;
export const HubAppConnectionResult = Schema.Struct({ connection: HubAppConnection });
export type HubAppConnectionResult = typeof HubAppConnectionResult.Type;

/** `POST /api/account/apps/<connectionId>/disconnect`, `{}`: ends it and every token at once. */
export const hubAppDisconnectPath = (connectionId: HubAppConnectionId): string =>
  `${HUB_APPS_PATH}/${connectionId}/disconnect`;
export const HubAppDisconnectResult = Schema.Struct({ disconnected: Schema.Boolean });
export type HubAppDisconnectResult = typeof HubAppDisconnectResult.Type;

/** `POST /api/account/apps/tokens`: an access token for an app that cannot sign in with OAuth. */
export const HUB_APP_TOKENS_PATH = `${HUB_APPS_PATH}/tokens`;
export const HUB_APP_TOKEN_MAX_DAYS = 365;
export const HubAppTokenCreateInput = Schema.Struct({
  name: HubAppName,
  accountLabel: Schema.optionalKey(HubAppAccountLabel),
  access: HubAppAccess,
  /** `null`: it works until it is disconnected. */
  expiresInDays: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: HUB_APP_TOKEN_MAX_DAYS })),
  ),
}).pipe(rejectExcessProperties);
export type HubAppTokenCreateInput = typeof HubAppTokenCreateInput.Type;
/** The only answer that ever carries the token. */
export const HubAppTokenCreateResult = Schema.Struct({
  connection: HubAppConnection,
  token: Schema.String,
});
export type HubAppTokenCreateResult = typeof HubAppTokenCreateResult.Type;

/** `GET /api/account/apps/<connectionId>/activity`: the newest requests, at most 100. */
export const hubAppActivityPath = (connectionId: HubAppConnectionId): string =>
  `${HUB_APPS_PATH}/${connectionId}/activity`;
/** What an app asked for and how it went. Never what was in it. */
export const HubAppActivityEntry = Schema.Struct({
  at: EpochMs,
  /** The MCP tool's name, such as `start_thread`. */
  tool: Schema.String.check(Schema.isMaxLength(64)),
  nodeId: Schema.NullOr(RelayNodeId),
  /** `waiting`: it now waits for a person to approve it on the device. */
  outcome: Schema.Literals(["ok", "waiting", "refused", "failed"]),
});
export type HubAppActivityEntry = typeof HubAppActivityEntry.Type;
export const HubAppActivityResult = Schema.Struct({
  entries: Schema.Array(HubAppActivityEntry).check(Schema.isMaxLength(100)),
});
export type HubAppActivityResult = typeof HubAppActivityResult.Type;

// --- An app's sign-in, answered on the connect page ------------------------------------

export const HUB_APP_AUTHORIZATIONS_PATH = "/api/account/app-authorizations";
/** `GET`: `HubAppAuthorization`; `404` once it expired or was answered. */
export const hubAppAuthorizationPath = (id: HubAppAuthorizationId): string =>
  `${HUB_APP_AUTHORIZATIONS_PATH}/${id}`;
export const hubAppAuthorizationApprovePath = (id: HubAppAuthorizationId): string =>
  `${HUB_APP_AUTHORIZATIONS_PATH}/${id}/approve`;
export const hubAppAuthorizationDenyPath = (id: HubAppAuthorizationId): string =>
  `${HUB_APP_AUTHORIZATIONS_PATH}/${id}/deny`;

export const HubAppAuthorization = Schema.Struct({
  authorizationId: HubAppAuthorizationId,
  client: HubAppClient,
  /** The scopes the app asked for, as permissions; empty when it asked for none in particular. */
  requestedPermissions: HubAppPermissions,
  /** As in {@link HubAppsOverview}. An app never asks for one: the person turns it on. */
  laterPermissions: Schema.optionalKey(HubAppMorePermissions),
  expiresAt: EpochMs,
  /** The app's connection on this account when it signs in again: its access is offered first. */
  existing: Schema.NullOr(HubAppConnection),
  nodes: Schema.Array(HubAppNode),
});
export type HubAppAuthorization = typeof HubAppAuthorization.Type;

export const HubAppAuthorizationApproveInput = Schema.Struct({
  name: HubAppName,
  /** Left out, an app that signs in again keeps the label it has. `null` takes it away. */
  accountLabel: Schema.optionalKey(Schema.NullOr(HubAppAccountLabel)),
  access: HubAppAccess,
}).pipe(rejectExcessProperties);
export type HubAppAuthorizationApproveInput = typeof HubAppAuthorizationApproveInput.Type;

/** Either answer sends the browser back to the app. */
export const HubAppAuthorizationAnswer = Schema.Struct({ redirectUrl: Schema.String });
export type HubAppAuthorizationAnswer = typeof HubAppAuthorizationAnswer.Type;
