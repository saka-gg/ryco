/**
 * The guest surface's handlers: `GET /guest` (the guest page) and `/api/guest/*`, whose
 * only routes are `GUEST_HTTP_ROUTES`. Every other method or path under
 * `/api/guest/` is a 404 from the same dispatcher, so a new guest capability
 * exists only once it is added to that table and handled here.
 *
 * A guest credential is not a session. Session authentication (`ServerAuth`)
 * never sees it, and these routes never accept a session: they read only
 * their own bearer token and hand the request to `runGuestRequest`
 * (`guestRequests.ts`, shared with guest channels over a relay), which acts
 * only on the one thread that token's link shares.
 *
 * `guestRoutes.ts` registers the routes and loads this module on the first guest request.
 *
 * @module guestShare/guestHttp
 */
import {
  GUEST_HTTP_ROUTES,
  type GuestHttpRoute,
  type GuestRefusalReason,
} from "@ryco/contracts/guest-share";
import { Effect, Option, Schema, Stream } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { rejectCrossOriginMutation } from "../auth/http.ts";
import { GuestShareService } from "./GuestShareService.ts";
import { GUEST_PAGE_HEADERS, renderGuestPage } from "./guestPage.ts";
import { type GuestReply, guestRefusal, runGuestRequest } from "./guestRequests.ts";
import { GUEST_RESPONSE_HEADERS } from "./guestRoutes.ts";

/** Largest guest request body; a message is at most a few KiB. */
const MAX_GUEST_BODY_BYTES = 32 * 1024;

const encoder = new TextEncoder();

/** A guest reply as an HTTP response: JSON with its status, or an NDJSON stream. */
const toResponse = (reply: GuestReply) =>
  reply.kind === "stream"
    ? HttpServerResponse.stream(
        reply.items.pipe(Stream.map((item) => encoder.encode(`${JSON.stringify(item)}\n`))),
        {
          status: 200,
          contentType: "application/x-ndjson",
          headers: { ...GUEST_RESPONSE_HEADERS, "X-Accel-Buffering": "no" },
        },
      )
    : HttpServerResponse.jsonUnsafe(reply.body, {
        status: reply.status,
        headers:
          reply.retryAfterSeconds === undefined
            ? GUEST_RESPONSE_HEADERS
            : { ...GUEST_RESPONSE_HEADERS, "Retry-After": String(reply.retryAfterSeconds) },
      });

export const guestRefusalResponse = (reason: GuestRefusalReason, retryAfterSeconds?: number) =>
  toResponse(guestRefusal(reason, retryAfterSeconds));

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

/** A JSON body, refused when it is not JSON or too large. */
const readJsonBody = (request: HttpServerRequest.HttpServerRequest) =>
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
    return yield* Effect.try({
      try: () => JSON.parse(Buffer.concat(chunks, size).toString("utf8")) as unknown,
      catch: () => new GuestBodyRefused(),
    });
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
  // The guest page is served by this node, so every guest request is same-origin.
  yield* rejectCrossOriginMutation;
  const body = route === "join" || route === "send" ? yield* readJsonBody(request) : undefined;
  const { reply } = yield* runGuestRequest(service.value, {
    route,
    bearer: bearerToken(request),
    body,
  });
  return toResponse(reply);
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

export const guestPageResponse = Effect.sync(() =>
  HttpServerResponse.text(renderGuestPage(), {
    status: 200,
    contentType: "text/html; charset=utf-8",
    headers: GUEST_PAGE_HEADERS,
  }),
);
