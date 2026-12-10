/**
 * CLIProxyAPI hubs, loaded on first use: the management API client, the per-provider quota reads
 * and their parsers (`CliProxyService.ts`, `cliProxyParsing.ts`) load through `import()` when
 * Settings, the Limits page or an agent's usage limits read first asks a hub, so they stay off the
 * boot path (serverBundleBoundaries.test.ts). Nothing is cached before that first read, so the
 * first `cachedQuotas` builds the service and answers what it holds: no reads yet.
 *
 * @module CliProxyServiceDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../onFirstUse.ts";
import type { makeCliProxyService } from "./CliProxyService.ts";
import { CliProxyService } from "./CliProxyServiceTag.ts";

/** What the service is built with, captured when this layer is built. */
type CliProxyServices = Effect.Services<typeof makeCliProxyService>;

export const CliProxyServiceDeferredLive = Layer.effect(
  CliProxyService,
  Effect.gen(function* () {
    const services = yield* Effect.context<CliProxyServices>();
    const hubs = yield* onFirstUse(
      Effect.promise(() => import("./CliProxyService.ts")).pipe(
        Effect.flatMap((module) => module.makeCliProxyService),
        Effect.provideContext(services),
      ),
    );
    return CliProxyService.of({
      readHubs: (input) => Effect.flatMap(hubs, (service) => service.readHubs(input)),
      testHub: (input) => Effect.flatMap(hubs, (service) => service.testHub(input)),
      cachedQuotas: Effect.flatMap(hubs, (service) => service.cachedQuotas),
    });
  }),
);
