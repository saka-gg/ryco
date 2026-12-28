/**
 * NearbyAdding - Whether an app on the local network can find this node, and
 * add it to its account, while the node has none (`docs/adding-devices.md`).
 *
 * A server that waits for an account can be found until it has one. The node of
 * a desktop app only while its window asked for it, because macOS and Windows
 * ask the person before a program uses the local network, and that question
 * belongs to something they just did.
 *
 * Everything that touches the network loads with the first use, never at boot.
 *
 * @module nearby/NearbyAdding
 */
import type { HubNearbyAction, HubNearbyState } from "@ryco/contracts";
import { Context, Effect, Layer } from "effect";

import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { HubConnectorReady } from "../hubConnector/HubConnectorService.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import type { NearbyAddingRuntime } from "./nearbyAddingRuntime.ts";

export interface NearbyAddingShape {
  /** Lets a server that waits for an account be found; nothing on any other node. */
  readonly start: Effect.Effect<void>;
  readonly read: Effect.Effect<HubNearbyState>;
  readonly act: (action: HubNearbyAction) => Effect.Effect<HubNearbyState>;
}

export class NearbyAdding extends Context.Service<NearbyAdding, NearbyAddingShape>()(
  "ryco/nearby/NearbyAdding",
) {}

export const NearbyAddingLive = Layer.effect(
  NearbyAdding,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    const context = yield* Effect.context<
      HubConnectorReady | ServerSettingsService | ServerEnvironment
    >();
    const run = Effect.runPromiseWith(context);
    let loaded: Promise<NearbyAddingRuntime> | null = null;
    const load = () =>
      (loaded ??= (async () => {
        const module = await import("./nearbyAddingRuntime.ts");
        const connector = await run(Effect.flatMap(HubConnectorReady, (ready) => ready.await));
        return module.createNearbyAddingRuntime({
          connector,
          hubOrigin: config.hubConnector?.origin ?? null,
          kind: config.mode === "desktop" ? "app" : "server",
          allowed: () =>
            run(
              Effect.flatMap(ServerSettingsService, (service) => service.getSettings).pipe(
                Effect.map((settings) => settings.nearbyDiscovery),
              ),
            ),
          describe: () =>
            run(
              Effect.flatMap(ServerEnvironment, (environment) => environment.getDescriptor).pipe(
                Effect.map((descriptor) => ({
                  name: config.hubConnector?.nodeName ?? descriptor.label,
                  version: descriptor.serverVersion,
                })),
              ),
            ),
          log: (message) => void run(Effect.logInfo(message)),
        });
      })());
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => (await loaded?.catch(() => null))?.close()),
    );
    return {
      start:
        config.mode === "desktop" || config.hubConnector?.enabled !== true
          ? Effect.void
          : Effect.promise(async () => (await load()).keepFindable()).pipe(
              Effect.catchCause((cause) =>
                Effect.logWarning("nearby adding not started", { cause }),
              ),
            ),
      read: Effect.promise(async () => (await load()).read()),
      act: (action) => Effect.promise(async () => (await load()).act(action)),
    };
  }),
);
