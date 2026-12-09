/**
 * The guest surface: `GET /guest` (the guest page) and `/api/guest/*`, whose
 * only routes are `GUEST_HTTP_ROUTES`. Every other method or path under
 * `/api/guest/` is a 404 from the same dispatcher, so a new guest capability
 * exists only once it is added to that table and handled here.
 *
 * A guest credential is not a session. Session authentication (`ServerAuth`)
 * never sees it, and these routes never accept a session: they read only
 * their own bearer token, through `GuestShareService.authenticate`, and act
 * only on the one thread that token's link shares.
 *
 * @module guestShare/guestHttp
 */
import { homedir } from "node:os";

import type { ThreadId } from "@ryco/contracts";
import {
  GUEST_HTTP_ROUTES,
  GuestJoinInput,
  type GuestJoinResult,
  type GuestRefusal,
  type GuestRefusalReason,
  GuestSendInput,
  type GuestSendResult,
  type GuestHttpRoute,
} from "@ryco/contracts/guest-share";
import { Effect, Option, Schema, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { rejectCrossOriginMutation } from "../auth/http.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { GuestShareService, type GuestShareServiceShape } from "./GuestShareService.ts";
import type { GuestPrincipal } from "./GuestShareStore.ts";
import { GUEST_PAGE_HEADERS, renderGuestPage } from "./guestPage.ts";
import { makeGuestStream } from "./guestStream.ts";

export const GUEST_API_PREFIX = "/api/guest/";
/** Largest guest request body; a message is at most a few KiB. */
const MAX_GUEST_BODY_BYTES = 32 * 1024;

const GUEST_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const REFUSAL_STATUS: Record<GuestRefusalReason, number> = {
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

export const guestRefusalResponse = (reason: GuestRefusalReason, retryAfterSeconds?: number) =>
  HttpServerResponse.jsonUnsafe(
    (retryAfterSeconds === undefined
      ? { error: reason }
      : { error: reason, retryAfterSeconds }) satisfies GuestRefusal,
    {
      status: REFUSAL_STATUS[reason],
      headers:
        retryAfterSeconds === undefined
          ? GUEST_RESPONSE_HEADERS
          : { ...GUEST_RESPONSE_HEADERS, "Retry-After": String(retryAfterSeconds) },
    },
  );

const refusalOf = (refusal: {
  readonly reason: GuestRefusalReason;
  readonly retryAfterSeconds?: number;
}) => guestRefusalResponse(refusal.reason, refusal.retryAfterSeconds);

const json = (body: unknown) =>
  HttpServerResponse.jsonUnsafe(body, { status: 200, headers: GUEST_RESPONSE_HEADERS });

/** Which allowlisted route a request is, or null. */
export const matchGuestRoute = (method: string, pathname: string): GuestHttpRoute | null => {
  for (const [route, spec] of Object.entries(GUEST_HTTP_ROUTES) as Array<
    [GuestHttpRoute, (typeof GUEST_HTTP_ROUTES)[GuestHttpRoute]]
  >) {
    if (spec.method === method && spec.path === pathname) return route;
  }
  return null;
};

const bearerToken = (request: HttpServerRequest.HttpServerRequest): string | null => {
  const header = request.headers.authorization;
  if (header === undefined) return null;
  const match = /^Bearer ([A-Za-z0-9_-]{16,128})$/u.exec(header.trim());
  return match === null ? null : match[1]!;
};

class GuestBodyRefused extends Schema.TaggedError<GuestBodyRefused>()("GuestBodyRefused", {}) {}

/** A JSON body decoded by `decode`, refused when it is not JSON, too large or malformed. */
const readJsonBody = <A, E>(
  request: HttpServerRequest.HttpServerRequest,
  decode: (input: unknown) => Effect.Effect<A, E>,
) =>
  Effect.gen(function* () {
    const contentType = request.headers["content-type"] ?? "";
    if (!contentType.toLowerCase().startsWith("application/json")) {
      return yield* new GuestBodyRefused();
    }
    const declared = Number(request.headers["content-length"]);
    if (Number.isFinite(declared) && declared > MAX_GUEST_BODY_BYTES) {
      return yield* new GuestBodyRefused();
    }
    const chunks: Array<Uint8Array> = [];
    let size = 0;
    yield* request.stream.pipe(
      Stream.runForEach((chunk) => {
        size += chunk.byteLength;
        if (size > MAX_GUEST_BODY_BYTES) return Effect.fail(new GuestBodyRefused());
        chunks.push(chunk);
        return Effect.void;
      }),
      Effect.mapError(() => new GuestBodyRefused()),
    );
    const parsed = yield* Effect.try({
      try: () => JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as unknown,
      catch: () => new GuestBodyRefused(),
    });
    return yield* decode(parsed).pipe(Effect.mapError(() => new GuestBodyRefused()));
  });

const decodeJoinInput = Schema.decodeUnknownEffect(GuestJoinInput);
const decodeSendInput = Schema.decodeUnknownEffect(GuestSendInput);

/** Whether the shared thread can still be shown; ends its links when it cannot. */
const threadAvailable = (guests: GuestShareServiceShape, threadId: ThreadId) =>
  Effect.gen(function* () {
    const query = yield* ProjectionSnapshotQuery;
    const shell = yield* query
      .getThreadShellById(threadId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    const available = Option.isSome(shell) && shell.value.archivedAt === null;
    if (!available) yield* guests.revokeThread(threadId);
    return available;
  });

const authenticateGuest = (
  guests: GuestShareServiceShape,
  request: HttpServerRequest.HttpServerRequest,
) => {
  const token = bearerToken(request);
  return token === null
    ? Effect.succeed({ ok: false, reason: "unauthorized" } as const)
    : guests.authenticate(token);
};

const handleJoin = (guests: GuestShareServiceShape, request: HttpServerRequest.HttpServerRequest) =>
  Effect.gen(function* () {
    const input = yield* readJsonBody(request, decodeJoinInput);
    const joined = yield* guests.join(input.token, input.name);
    if (!joined.ok) return refusalOf(joined);
    if (!(yield* threadAvailable(guests, joined.principal.threadId))) {
      return guestRefusalResponse("thread_unavailable");
    }
    return json({
      guestToken: joined.guestToken,
      guestId: joined.principal.guestId,
      name: joined.principal.name,
      expiresAt: new Date(joined.principal.expiresAt).toISOString(),
    } satisfies GuestJoinResult);
  });

const encoder = new TextEncoder();

const handleStream = (guests: GuestShareServiceShape, principal: GuestPrincipal) =>
  Effect.gen(function* () {
    if (!(yield* threadAvailable(guests, principal.threadId))) {
      return guestRefusalResponse("thread_unavailable");
    }
    const engine = yield* OrchestrationEngineService;
    const query = yield* ProjectionSnapshotQuery;
    const stream = makeGuestStream({ guests, engine, query, homeDir: homedir() }, principal);
    return HttpServerResponse.stream(
      stream.pipe(Stream.map((item) => encoder.encode(`${JSON.stringify(item)}\n`))),
      {
        status: 200,
        contentType: "application/x-ndjson",
        headers: { ...GUEST_RESPONSE_HEADERS, "X-Accel-Buffering": "no" },
      },
    );
  });

const handleSend = (
  guests: GuestShareServiceShape,
  request: HttpServerRequest.HttpServerRequest,
  principal: GuestPrincipal,
) =>
  Effect.gen(function* () {
    const input = yield* readJsonBody(request, decodeSendInput);
    if (!(yield* threadAvailable(guests, principal.threadId))) {
      return guestRefusalResponse("thread_unavailable");
    }
    const proposed = yield* guests.propose(principal, input.text);
    if (!proposed.ok) return refusalOf(proposed);
    return json({ proposal: proposed.proposal } satisfies GuestSendResult);
  });

/** Leaving ends the guest's own session, as the owner's removal does. */
const handleLeave = (guests: GuestShareServiceShape, principal: GuestPrincipal) =>
  Effect.gen(function* () {
    yield* guests.removeGuest(principal.shareId, principal.guestId);
    return json({});
  });

export const handleGuestApiRequest = Effect.gen(function* () {
  const request = yield* HttpServerRequest.HttpServerRequest;
  const url = HttpServerRequest.toURL(request);
  if (Option.isNone(url)) return guestRefusalResponse("invalid_request");
  const route = matchGuestRoute(request.method, url.value.pathname);
  if (route === null) return guestRefusalResponse("not_found");
  // Optional so a server built without guest sharing answers like an unknown route.
  const service = yield* Effect.serviceOption(GuestShareService);
  if (Option.isNone(service)) return guestRefusalResponse("not_found");
  const guests = service.value;
  // The guest page is served by this node, so every guest request is same-origin.
  yield* rejectCrossOriginMutation;
  if (route === "join") return yield* handleJoin(guests, request);
  const authenticated = yield* authenticateGuest(guests, request);
  if (!authenticated.ok) return refusalOf(authenticated);
  const principal = authenticated.principal;
  switch (route) {
    case "stream":
      return yield* handleStream(guests, principal);
    case "send":
      return yield* handleSend(guests, request, principal);
    case "leave":
      return yield* handleLeave(guests, principal);
  }
}).pipe(
  Effect.catchTag("GuestBodyRefused", () =>
    Effect.succeed(guestRefusalResponse("invalid_request")),
  ),
  Effect.catchTag("AuthError", () =>
    Effect.succeed(
      HttpServerResponse.jsonUnsafe(
        { error: "unauthorized" },
        { status: 403, headers: GUEST_RESPONSE_HEADERS },
      ),
    ),
  ),
  Effect.catchCause((cause) =>
    Effect.logWarning("guest request failed", { cause }).pipe(
      Effect.as(
        HttpServerResponse.jsonUnsafe(
          {},
          { status: 503, headers: { ...GUEST_RESPONSE_HEADERS, "Retry-After": "5" } },
        ),
      ),
    ),
  ),
);

const guestPageResponse = Effect.sync(() =>
  HttpServerResponse.text(renderGuestPage(), {
    status: 200,
    contentType: "text/html; charset=utf-8",
    headers: GUEST_PAGE_HEADERS,
  }),
);

export const guestRoutesLayer = HttpRouter.addAll([
  HttpRouter.route("GET", "/guest", guestPageResponse),
  HttpRouter.route("GET", "/guest/", guestPageResponse),
  // Every method: what `GUEST_HTTP_ROUTES` does not name is refused by the dispatcher.
  HttpRouter.route("*", `${GUEST_API_PREFIX}*`, handleGuestApiRequest),
]);
