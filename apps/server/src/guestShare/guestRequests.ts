/**
 * What a guest request does, whichever way it arrived: the direct HTTP routes (`guestHttp.ts`)
 * and guest channels over a relay (`guestRelay.ts`) both call `runGuestRequest`, so a guest gets
 * the same token checks, rate limits, projection and redaction on either path.
 *
 * A request names one route of `GUEST_HTTP_ROUTES`, the guest's own bearer token (every route
 * but `join`) and the route's JSON body; the answer is a JSON reply with an HTTP status, or the
 * guest's live stream. A guest credential is not a session: nothing here reads one.
 *
 * @module guestShare/guestRequests
 */
import { homedir } from "node:os";

import type { ThreadId } from "@ryco/contracts";
import {
  GuestJoinInput,
  type GuestJoinResult,
  type GuestHttpRoute,
  type GuestRefusal,
  type GuestRefusalReason,
  GuestSendInput,
  type GuestSendResult,
  type GuestStreamItem,
} from "@ryco/contracts/guest-share";
import { Effect, Option, Schema, type Stream } from "effect";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { GuestShareServiceShape } from "./GuestShareService.ts";
import type { GuestPrincipal } from "./GuestShareStore.ts";
import { makeGuestStream } from "./guestStream.ts";

export const GUEST_REFUSAL_STATUS: Record<GuestRefusalReason, number> = {
  invalid_request: 400,
  unauthorized: 401,
  expired: 410,
  revoked: 410,
  removed: 410,
  rate_limited: 429,
  too_many: 429,
  thread_unavailable: 410,
  not_found: 404,
};

export type GuestReply =
  | {
      readonly kind: "json";
      readonly status: number;
      readonly body: unknown;
      readonly retryAfterSeconds?: number;
    }
  | { readonly kind: "stream"; readonly items: Stream.Stream<GuestStreamItem> };

export const guestRefusal = (reason: GuestRefusalReason, retryAfterSeconds?: number): GuestReply =>
  retryAfterSeconds === undefined
    ? { kind: "json", status: GUEST_REFUSAL_STATUS[reason], body: { error: reason } }
    : {
        kind: "json",
        status: GUEST_REFUSAL_STATUS[reason],
        body: { error: reason, retryAfterSeconds } satisfies GuestRefusal,
        retryAfterSeconds,
      };

const refusalOf = (refusal: {
  readonly reason: GuestRefusalReason;
  readonly retryAfterSeconds?: number;
}) => guestRefusal(refusal.reason, refusal.retryAfterSeconds);

const ok = (body: unknown): GuestReply => ({ kind: "json", status: 200, body });

export interface GuestRequest {
  readonly route: GuestHttpRoute;
  /** The guest's own token, for every route but `join`. */
  readonly bearer: string | null;
  /** The route's parsed JSON body; ignored by the routes that take none. */
  readonly body: unknown;
  /**
   * Set for a request through a relay: only links made for relay access admit it, and a channel
   * already bound to a link (`shareId`) reaches that link only.
   */
  readonly relay?: { readonly shareId: string | null };
}

export interface GuestRequestResult {
  readonly reply: GuestReply;
  /** The link the request was authenticated for, when it was. */
  readonly shareId: string | null;
}

const decodeJoinInput = Schema.decodeUnknownOption(GuestJoinInput);
const decodeSendInput = Schema.decodeUnknownOption(GuestSendInput);

/** Whether the shared thread can still be shown; ends its links when it cannot. */
const threadAvailable = (guests: GuestShareServiceShape, threadId: ThreadId) =>
  Effect.gen(function* () {
    const query = yield* ProjectionSnapshotQuery;
    const shell = yield* query
      .getThreadShellById(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const available = Option.isSome(shell) && shell.value.archivedAt === null;
    if (!available) yield* guests.revokeThread(threadId).pipe(Effect.ignore);
    return available;
  });

const join = (guests: GuestShareServiceShape, request: GuestRequest) =>
  Effect.gen(function* () {
    const input = decodeJoinInput(request.body);
    if (Option.isNone(input)) return { reply: guestRefusal("invalid_request"), shareId: null };
    const joined = yield* guests.join(
      input.value.token,
      input.value.name,
      request.relay === undefined
        ? {}
        : request.relay.shareId === null
          ? { relay: true }
          : { relay: true, shareId: request.relay.shareId },
    );
    if (!joined.ok) return { reply: refusalOf(joined), shareId: null };
    const shareId = joined.principal.shareId;
    if (!(yield* threadAvailable(guests, joined.principal.threadId))) {
      return { reply: guestRefusal("thread_unavailable"), shareId };
    }
    return {
      reply: ok({
        guestToken: joined.guestToken,
        guestId: joined.principal.guestId,
        name: joined.principal.name,
        expiresAt: new Date(joined.principal.expiresAt).toISOString(),
      } satisfies GuestJoinResult),
      shareId,
    };
  });

const stream = (guests: GuestShareServiceShape, principal: GuestPrincipal) =>
  Effect.gen(function* () {
    if (!(yield* threadAvailable(guests, principal.threadId))) {
      return guestRefusal("thread_unavailable");
    }
    const engine = yield* OrchestrationEngineService;
    const query = yield* ProjectionSnapshotQuery;
    return {
      kind: "stream",
      items: makeGuestStream({ guests, engine, query, homeDir: homedir() }, principal),
    } satisfies GuestReply;
  });

const send = (guests: GuestShareServiceShape, body: unknown, principal: GuestPrincipal) =>
  Effect.gen(function* () {
    const input = decodeSendInput(body);
    if (Option.isNone(input)) return guestRefusal("invalid_request");
    if (!(yield* threadAvailable(guests, principal.threadId))) {
      return guestRefusal("thread_unavailable");
    }
    const proposed = yield* guests.propose(principal, input.value.text);
    if (!proposed.ok) return refusalOf(proposed);
    return ok({ proposal: proposed.proposal } satisfies GuestSendResult);
  });

/** Runs one guest request against the node's guest sharing. */
export const runGuestRequest = (guests: GuestShareServiceShape, request: GuestRequest) =>
  Effect.gen(function* () {
    if (request.route === "join") return yield* join(guests, request);
    if (request.bearer === null) return { reply: guestRefusal("unauthorized"), shareId: null };
    const authenticated = yield* guests.authenticate(request.bearer);
    if (!authenticated.ok) return { reply: refusalOf(authenticated), shareId: null };
    const principal = authenticated.principal;
    if (
      request.relay !== undefined &&
      (!principal.relayAccess ||
        (request.relay.shareId !== null && request.relay.shareId !== principal.shareId))
    ) {
      return { reply: guestRefusal("unauthorized"), shareId: null };
    }
    const shareId = principal.shareId;
    switch (request.route) {
      case "stream":
        return { reply: yield* stream(guests, principal), shareId };
      case "send":
        return { reply: yield* send(guests, request.body, principal), shareId };
      case "leave":
        // Leaving ends the guest's own session, as the owner's removal does.
        yield* guests.removeGuest(principal.shareId, principal.guestId).pipe(Effect.ignore);
        return { reply: ok({}), shareId };
    }
  });
