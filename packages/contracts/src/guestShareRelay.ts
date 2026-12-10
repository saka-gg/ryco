/**
 * Guest requests over a relay (`docs/guest-sharing-relay.md`): a guest's requests on a relay
 * channel of their own (`GUEST_RELAY_CHANNEL_CAPABILITY`), one JSON message per end-to-end
 * encrypted record, answered by the same handlers as the direct guest routes. Off until a relay
 * advertises it and the node lists `GUEST_RELAY_NODE_FEATURE`.
 *
 * Exported as `@ryco/contracts/guest-share-relay`, apart from the owner RPCs, so nothing loads it
 * at boot.
 *
 * @module guestShareRelay
 */
import * as Schema from "effect/Schema";

import { GUEST_TOKEN_MAX_LENGTH, GuestStreamItem } from "./guestShare.ts";

/** The relay channel capability of a guest-only channel; never `ryco.rpc`. */
export const GUEST_RELAY_CHANNEL_CAPABILITY = "ryco.guest";
/** The relay feature name a node lists when it accepts guest channels. */
export const GUEST_RELAY_NODE_FEATURE = "guest-share-relay";
/** Largest message a guest may send on a guest channel, in bytes. */
export const GUEST_RELAY_MAX_REQUEST_BYTES = 32 * 1024;

const GuestRelayRequestId = Schema.Int.check(
  Schema.isGreaterThanOrEqualTo(1),
  Schema.isLessThanOrEqualTo(2 ** 31 - 1),
);

/** A guest's message on a guest channel: a request for one guest route, or ending one. */
export const GuestRelayClientMessage = Schema.Union([
  Schema.Struct({
    v: Schema.Literal(1),
    id: GuestRelayRequestId,
    kind: Schema.Literal("request"),
    route: Schema.Literals(["join", "stream", "send", "leave"]),
    /** The guest's own token (every route but `join`). */
    guestToken: Schema.optional(Schema.String.check(Schema.isMaxLength(GUEST_TOKEN_MAX_LENGTH))),
    /** The route's JSON body: `GuestJoinInput` or `GuestSendInput`. */
    body: Schema.optional(Schema.Unknown),
  }),
  Schema.Struct({ v: Schema.Literal(1), id: GuestRelayRequestId, kind: Schema.Literal("cancel") }),
]);
export type GuestRelayClientMessage = typeof GuestRelayClientMessage.Type;

/** The node's message on a guest channel: a response, a stream item, or a stream's end. */
export const GuestRelayNodeMessage = Schema.Union([
  Schema.Struct({
    v: Schema.Literal(1),
    id: Schema.Int,
    kind: Schema.Literal("response"),
    status: Schema.Int,
    body: Schema.Unknown,
  }),
  Schema.Struct({
    v: Schema.Literal(1),
    id: Schema.Int,
    kind: Schema.Literal("item"),
    item: GuestStreamItem,
  }),
  Schema.Struct({ v: Schema.Literal(1), id: Schema.Int, kind: Schema.Literal("end") }),
]);
export type GuestRelayNodeMessage = typeof GuestRelayNodeMessage.Type;
