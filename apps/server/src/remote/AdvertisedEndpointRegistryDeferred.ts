/**
 * The advertised endpoints for the server process: what resolves them loads
 * with the first question about them, never at boot.
 */
import { Effect, Layer } from "effect";
import { HttpServer } from "effect/http";

import { ServerConfig } from "../config.ts";
import { AdvertisedEndpointRegistry } from "./Services/AdvertisedEndpointRegistry.ts";

export const AdvertisedEndpointRegistryDeferredLive = Layer.effect(
  AdvertisedEndpointRegistry,
  Effect.gen(function* () {
    const context = yield* Effect.context<ServerConfig | HttpServer.HttpServer>();
    const registry = yield* Effect.cached(
      Effect.promise(() => import("./AdvertisedEndpointRegistry.ts")).pipe(
        Effect.flatMap((module) => module.makeAdvertisedEndpointRegistry()),
        Effect.provide(context),
      ),
    );
    return {
      list: Effect.flatMap(registry, ({ list }) => list),
      tailscaleAddresses: Effect.flatMap(registry, ({ tailscaleAddresses }) => tailscaleAddresses),
    };
  }),
);
