/**
 * nearbyHttp - What the person at this node sees and answers while an app on
 * the local network adds it (`NearbyAdding.ts`), for its own window and
 * `ryco hub nearby`.
 *
 * @module nearby/nearbyHttp
 */
import { HubNearbyAction } from "@ryco/contracts";
import { Effect, Layer } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { AuthError } from "../auth/Services/ServerAuth.ts";
import { rejectCrossOriginMutation, respondToAuthError } from "../auth/http.ts";
import { authenticateOwner } from "../hubConnector/http.ts";
import { NearbyAdding } from "./NearbyAdding.ts";

const PATH = "/api/hub/nearby";

export const nearbyAddingRoutesLayer = Layer.mergeAll(
  HttpRouter.add(
    "GET",
    PATH,
    Effect.gen(function* () {
      yield* authenticateOwner;
      return HttpServerResponse.jsonUnsafe(yield* (yield* NearbyAdding).read, { status: 200 });
    }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
  ),
  HttpRouter.add(
    "POST",
    PATH,
    Effect.gen(function* () {
      yield* authenticateOwner;
      yield* rejectCrossOriginMutation;
      const action = yield* HttpServerRequest.schemaBodyJson(HubNearbyAction).pipe(
        Effect.mapError(() => new AuthError({ message: "Invalid nearby request.", status: 400 })),
      );
      const state = yield* (yield* NearbyAdding).act(action);
      return HttpServerResponse.jsonUnsafe(state, { status: 200 });
    }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
  ),
);
