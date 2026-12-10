/**
 * The guest surface's routes on the node's HTTP router: `GET /guest` (the guest page) and every
 * method under `/api/guest/` (see `guestHttp.ts`). Only these two routes are registered at boot;
 * their handlers, the guest page, the guest stream and its projection load through `import()` on
 * the first guest request, so a node nobody shares from never evaluates them
 * (serverBundleBoundaries.test.ts).
 *
 * @module guestShare/guestRoutes
 */
import { Effect } from "effect";
import { HttpRouter, HttpServerResponse } from "effect/http";

export const GUEST_API_PREFIX = "/api/guest/";

export const GUEST_RESPONSE_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
} as const;

const loadGuestHttp = () => import("./guestHttp.ts");

/** Runs a handler of the loaded module; a module that cannot load answers "try again". */
const withGuestHttp = <A, E, R>(
  handler: (module: Awaited<ReturnType<typeof loadGuestHttp>>) => Effect.Effect<A, E, R>,
) =>
  Effect.tryPromise(loadGuestHttp).pipe(
    Effect.matchCauseEffect({
      onFailure: (cause) =>
        Effect.logWarning("guest sharing could not be loaded", { cause }).pipe(
          Effect.as(
            HttpServerResponse.jsonUnsafe(
              {},
              { status: 503, headers: { ...GUEST_RESPONSE_HEADERS, "Retry-After": "5" } },
            ),
          ),
        ),
      onSuccess: handler,
    }),
  );

export const guestRoutesLayer = HttpRouter.addAll([
  HttpRouter.route(
    "GET",
    "/guest",
    withGuestHttp((module) => module.guestPageResponse),
  ),
  // Every method: what `GUEST_HTTP_ROUTES` does not name is refused by the dispatcher.
  HttpRouter.route(
    "*",
    `${GUEST_API_PREFIX}*`,
    withGuestHttp((module) => module.handleGuestApiRequest),
  ),
]);
