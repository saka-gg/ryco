/**
 * The node's machine-load sampler (`HostResources.ts`) as a service. Nothing samples on a timer,
 * so the sampler's module loads through `import()` with the first sample a client asks for and
 * stays off the boot path (serverBundleBoundaries.test.ts).
 *
 * @module HostResourcesService
 */
import type { DiagnosticsHostResources } from "@ryco/contracts";
import { Context, Effect, Layer } from "effect";

import { ServerConfig } from "../config.ts";
import type { HostResourcesSampler } from "./HostResources.ts";

export interface HostResourcesShape {
  readonly sample: Effect.Effect<DiagnosticsHostResources>;
}

export class HostResources extends Context.Service<HostResources, HostResourcesShape>()(
  "ryco/diagnostics/HostResources",
) {}

/** A sampler over `directories`, loaded with its first sample; a failed load is retried. */
export const makeHostResources = (directories: ReadonlyArray<string>): HostResourcesShape => {
  let sampler: Promise<HostResourcesSampler> | null = null;
  const loadSampler = () =>
    (sampler ??= import("./HostResources.ts").then(
      (module) => module.makeHostResourcesSampler({ directories }),
      (error: unknown) => {
        sampler = null;
        throw error;
      },
    ));
  return { sample: Effect.promise(() => loadSampler().then((loaded) => loaded.sample())) };
};

/** One sampler for the whole server, so every client shares its samples and hysteresis. */
export const HostResourcesLive = Layer.effect(
  HostResources,
  Effect.gen(function* () {
    const config = yield* ServerConfig;
    return HostResources.of(makeHostResources([config.stateDir, config.worktreesDir]));
  }),
);
