/**
 * Guest thread sharing: an owner shares one thread with a guest link; a guest
 * watches a narrow projection of it live and proposes messages the owner
 * approves or rejects (`docs/guest-sharing.md`).
 *
 * Two surfaces, kept apart on purpose:
 *
 * - The owner RPCs (`GUEST_SHARE_WS_METHODS`, `WsGuestShareRpcGroup`) ride the
 *   owner's own authenticated socket and are owner-only in the RPC access
 *   policy.
 * - The guest wire (`GUEST_HTTP_ROUTES`, the `Guest*` schemas) is served on
 *   `/api/guest/*` only. A guest credential is not a session: no RPC socket,
 *   relay channel or HTTP route that authenticates sessions accepts it.
 *
 * Exported as `@ryco/contracts/guest-share`, not from the package root.
 *
 * @module guestShare
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

import { AuthRpcError } from "./auth.ts";
import { IsoDateTime, NonNegativeInt, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { GUEST_SHARE_WS_METHODS } from "./guestShareMethods.ts";

// ── Limits ──────────────────────────────────────────────────────────────────

/**
 * Shortest and longest life of a guest link, in minutes. Every link expires: a link is a bearer
 * secret, so one that never expired would turn any leak into lasting access.
 */
export const GUEST_SHARE_MIN_TTL_MINUTES = 5;
export const GUEST_SHARE_MAX_TTL_MINUTES = 30 * 24 * 60;
export const GUEST_SHARE_DEFAULT_TTL_MINUTES = 24 * 60;
/** Longest guest display name, in UTF-16 code units, after cleaning. */
export const GUEST_NAME_MAX_LENGTH = 40;
/** Longest guest message, in UTF-16 code units. */
export const GUEST_MESSAGE_MAX_LENGTH = 4_000;
/** Longest link token a request may carry; real tokens are 43 characters. */
export const GUEST_TOKEN_MAX_LENGTH = 128;

// ── Owner side ──────────────────────────────────────────────────────────────

export { GUEST_SHARE_WS_METHODS };

export const GuestShareId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type GuestShareId = typeof GuestShareId.Type;
export const GuestId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type GuestId = typeof GuestId.Type;
export const GuestProposalId = TrimmedNonEmptyString.check(Schema.isMaxLength(64));
export type GuestProposalId = typeof GuestProposalId.Type;

export const GuestProposalStatus = Schema.Literals(["pending", "approved", "rejected"]);
export type GuestProposalStatus = typeof GuestProposalStatus.Type;

/** A guest as the owner sees them. */
export const GuestShareGuest = Schema.Struct({
  guestId: GuestId,
  name: TrimmedNonEmptyString,
  joinedAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  /** Open guest streams right now; 0 when the guest closed the page. */
  connections: NonNegativeInt,
});
export type GuestShareGuest = typeof GuestShareGuest.Type;

/** A message a guest proposed, as the owner sees it. */
export const GuestShareProposal = Schema.Struct({
  proposalId: GuestProposalId,
  guestId: GuestId,
  guestName: TrimmedNonEmptyString,
  text: Schema.String,
  createdAt: IsoDateTime,
  status: GuestProposalStatus,
  decidedAt: Schema.NullOr(IsoDateTime),
});
export type GuestShareProposal = typeof GuestShareProposal.Type;

export const GuestShareView = Schema.Struct({
  shareId: GuestShareId,
  threadId: ThreadId,
  createdAt: IsoDateTime,
  expiresAt: IsoDateTime,
  /** When a guest last joined, opened or used the link; null when nobody has yet. */
  lastUsedAt: Schema.NullOr(IsoDateTime),
  guests: Schema.Array(GuestShareGuest),
  /** Pending proposals first, then the most recently decided ones. */
  proposals: Schema.Array(GuestShareProposal),
});
export type GuestShareView = typeof GuestShareView.Type;

/** Every live (unrevoked, unexpired) share of one thread. */
export const GuestShareThreadState = Schema.Struct({
  threadId: ThreadId,
  shares: Schema.Array(GuestShareView),
});
export type GuestShareThreadState = typeof GuestShareThreadState.Type;

export const GuestShareCreateInput = Schema.Struct({
  threadId: ThreadId,
  expiresInMinutes: Schema.Int.check(
    Schema.isGreaterThanOrEqualTo(GUEST_SHARE_MIN_TTL_MINUTES),
    Schema.isLessThanOrEqualTo(GUEST_SHARE_MAX_TTL_MINUTES),
  ),
});
export type GuestShareCreateInput = typeof GuestShareCreateInput.Type;

export const GuestShareCreateResult = Schema.Struct({
  share: GuestShareView,
  /**
   * The link secret, returned once and never stored: the node keeps only its
   * hash. The link is `<node origin>/guest#<token>`; the fragment never reaches
   * a server log or a `Referer`.
   */
  token: TrimmedNonEmptyString,
});
export type GuestShareCreateResult = typeof GuestShareCreateResult.Type;

export const GuestShareSubscribeInput = Schema.Struct({ threadId: ThreadId });
export type GuestShareSubscribeInput = typeof GuestShareSubscribeInput.Type;

export const GuestShareRevokeInput = Schema.Struct({ shareId: GuestShareId });
export type GuestShareRevokeInput = typeof GuestShareRevokeInput.Type;

export const GuestShareRevokeAllInput = Schema.Struct({ threadId: ThreadId });
export type GuestShareRevokeAllInput = typeof GuestShareRevokeAllInput.Type;

export const GuestShareRevokeAllResult = Schema.Struct({ revoked: NonNegativeInt });
export type GuestShareRevokeAllResult = typeof GuestShareRevokeAllResult.Type;

export const GuestShareRemoveGuestInput = Schema.Struct({
  shareId: GuestShareId,
  guestId: GuestId,
});
export type GuestShareRemoveGuestInput = typeof GuestShareRemoveGuestInput.Type;

export const GuestShareDecideMessageInput = Schema.Struct({
  shareId: GuestShareId,
  proposalId: GuestProposalId,
  decision: Schema.Literals(["approve", "reject"]),
});
export type GuestShareDecideMessageInput = typeof GuestShareDecideMessageInput.Type;

export const GuestShareChangedResult = Schema.Struct({ changed: Schema.Boolean });
export type GuestShareChangedResult = typeof GuestShareChangedResult.Type;

export class GuestShareRpcError extends Schema.TaggedError<GuestShareRpcError>()(
  "GuestShareRpcError",
  {
    message: TrimmedNonEmptyString,
  },
) {}

export const WsGuestShareCreateRpc = Rpc.make(GUEST_SHARE_WS_METHODS.create, {
  payload: GuestShareCreateInput,
  success: GuestShareCreateResult,
  error: Schema.Union([GuestShareRpcError, AuthRpcError]),
});

export const WsGuestShareSubscribeRpc = Rpc.make(GUEST_SHARE_WS_METHODS.subscribe, {
  payload: GuestShareSubscribeInput,
  success: GuestShareThreadState,
  error: Schema.Union([GuestShareRpcError, AuthRpcError]),
  stream: true,
});

export const WsGuestShareRevokeRpc = Rpc.make(GUEST_SHARE_WS_METHODS.revoke, {
  payload: GuestShareRevokeInput,
  success: GuestShareChangedResult,
  error: Schema.Union([GuestShareRpcError, AuthRpcError]),
});

export const WsGuestShareRevokeAllRpc = Rpc.make(GUEST_SHARE_WS_METHODS.revokeAll, {
  payload: GuestShareRevokeAllInput,
  success: GuestShareRevokeAllResult,
  error: Schema.Union([GuestShareRpcError, AuthRpcError]),
});

export const WsGuestShareRemoveGuestRpc = Rpc.make(GUEST_SHARE_WS_METHODS.removeGuest, {
  payload: GuestShareRemoveGuestInput,
  success: GuestShareChangedResult,
  error: Schema.Union([GuestShareRpcError, AuthRpcError]),
});

export const WsGuestShareDecideMessageRpc = Rpc.make(GUEST_SHARE_WS_METHODS.decideMessage, {
  payload: GuestShareDecideMessageInput,
  success: GuestShareChangedResult,
  error: Schema.Union([GuestShareRpcError, AuthRpcError]),
});

/** The owner's guest-sharing RPCs, merged into what a node serves (`WsNodeRpcGroup`). */
export const WsGuestShareRpcGroup = RpcGroup.make(
  WsGuestShareCreateRpc,
  WsGuestShareSubscribeRpc,
  WsGuestShareRevokeRpc,
  WsGuestShareRevokeAllRpc,
  WsGuestShareRemoveGuestRpc,
  WsGuestShareDecideMessageRpc,
);

// ── Guest side ──────────────────────────────────────────────────────────────

/**
 * Every route a guest may call, and the only ones `/api/guest/*` answers. The
 * guest page itself is `GET /guest`.
 */
export const GUEST_HTTP_ROUTES = {
  join: { method: "POST", path: "/api/guest/join" },
  stream: { method: "GET", path: "/api/guest/stream" },
  send: { method: "POST", path: "/api/guest/messages" },
  leave: { method: "POST", path: "/api/guest/leave" },
} as const;
export type GuestHttpRoute = keyof typeof GUEST_HTTP_ROUTES;

export const GuestJoinInput = Schema.Struct({
  token: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(GUEST_TOKEN_MAX_LENGTH)),
  name: Schema.String.check(Schema.isMaxLength(200)),
});
export type GuestJoinInput = typeof GuestJoinInput.Type;

export const GuestJoinResult = Schema.Struct({
  /** The guest's own bearer credential, scoped to this share; never a session. */
  guestToken: TrimmedNonEmptyString,
  guestId: GuestId,
  name: TrimmedNonEmptyString,
  expiresAt: IsoDateTime,
});
export type GuestJoinResult = typeof GuestJoinResult.Type;

export const GuestSendInput = Schema.Struct({
  text: Schema.String.check(Schema.isMaxLength(GUEST_MESSAGE_MAX_LENGTH * 2)),
});
export type GuestSendInput = typeof GuestSendInput.Type;

/** A proposal of the guest's own, as the guest sees it. */
export const GuestOwnProposal = Schema.Struct({
  proposalId: GuestProposalId,
  text: Schema.String,
  createdAt: IsoDateTime,
  status: GuestProposalStatus,
});
export type GuestOwnProposal = typeof GuestOwnProposal.Type;

export const GuestSendResult = Schema.Struct({ proposal: GuestOwnProposal });
export type GuestSendResult = typeof GuestSendResult.Type;

/** Why a guest request was refused; the HTTP status says the same. */
export const GuestRefusalReason = Schema.Literals([
  "invalid_request",
  "unauthorized",
  "expired",
  "revoked",
  "removed",
  "rate_limited",
  "too_many",
  "thread_unavailable",
  "not_found",
]);
export type GuestRefusalReason = typeof GuestRefusalReason.Type;

export const GuestRefusal = Schema.Struct({
  error: GuestRefusalReason,
  retryAfterSeconds: Schema.optional(NonNegativeInt),
});
export type GuestRefusal = typeof GuestRefusal.Type;

/**
 * A message of the shared thread as a guest sees it: its role, its text with
 * attached context blocks removed and secrets and local paths masked, and how
 * many files it carried (never the files).
 */
export const GuestMessage = Schema.Struct({
  id: TrimmedNonEmptyString,
  role: Schema.Literals(["user", "assistant"]),
  text: Schema.String,
  streaming: Schema.Boolean,
  createdAt: IsoDateTime,
  attachmentCount: NonNegativeInt,
});
export type GuestMessage = typeof GuestMessage.Type;

/**
 * What a guest learns of the agent's work: a category and a time. Never the
 * activity's summary, payload, command, path, tool input or output.
 */
export const GuestActivityCategory = Schema.Literals([
  "tool",
  "approval-requested",
  "approval-resolved",
  "question",
  "question-resolved",
  "error",
]);
export type GuestActivityCategory = typeof GuestActivityCategory.Type;

export const GuestActivity = Schema.Struct({
  id: TrimmedNonEmptyString,
  category: GuestActivityCategory,
  createdAt: IsoDateTime,
});
export type GuestActivity = typeof GuestActivity.Type;

export const GuestThreadStatus = Schema.Literals(["idle", "working"]);
export type GuestThreadStatus = typeof GuestThreadStatus.Type;

export const GuestThreadView = Schema.Struct({
  title: Schema.String,
  status: GuestThreadStatus,
  messages: Schema.Array(GuestMessage),
  activities: Schema.Array(GuestActivity),
  proposals: Schema.Array(GuestOwnProposal),
  guestName: TrimmedNonEmptyString,
  expiresAt: IsoDateTime,
});
export type GuestThreadView = typeof GuestThreadView.Type;

export const GuestStreamEndReason = Schema.Literals([
  "revoked",
  "expired",
  "removed",
  "thread-unavailable",
]);
export type GuestStreamEndReason = typeof GuestStreamEndReason.Type;

/**
 * One line of `GET /api/guest/stream` (NDJSON). A `snapshot` comes first; a
 * `message` replaces the message with its id (or appends it), a
 * `message-delta` appends streamed text to it; `ended` is the last line.
 */
export const GuestStreamItem = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("snapshot"), view: GuestThreadView }),
  Schema.Struct({ kind: Schema.Literal("message"), message: GuestMessage }),
  Schema.Struct({
    kind: Schema.Literal("message-delta"),
    id: TrimmedNonEmptyString,
    role: Schema.Literals(["user", "assistant"]),
    delta: Schema.String,
    createdAt: IsoDateTime,
  }),
  Schema.Struct({ kind: Schema.Literal("activity"), activity: GuestActivity }),
  Schema.Struct({ kind: Schema.Literal("status"), status: GuestThreadStatus }),
  Schema.Struct({ kind: Schema.Literal("title"), title: Schema.String }),
  Schema.Struct({ kind: Schema.Literal("proposals"), proposals: Schema.Array(GuestOwnProposal) }),
  Schema.Struct({ kind: Schema.Literal("keepalive") }),
  Schema.Struct({ kind: Schema.Literal("ended"), reason: GuestStreamEndReason }),
]);
export type GuestStreamItem = typeof GuestStreamItem.Type;
