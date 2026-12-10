/**
 * Context handoff documents, loaded on first use: the builder, renderer and integrity checks
 * (`ContextHandoffService.ts` and the modules beneath it) load through `import()` when a handoff
 * turn first builds or reads a document, so they stay off the boot path
 * (serverBundleBoundaries.test.ts).
 *
 * @module ContextHandoffServiceDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../../onFirstUse.ts";
import type { makeContextHandoffService } from "./ContextHandoffService.ts";
import { ContextHandoffService } from "./ContextHandoffServiceTag.ts";

/** What the service is built with, captured when this layer is built. */
type ContextHandoffServiceServices = Effect.Services<typeof makeContextHandoffService>;

export const ContextHandoffServiceDeferredLive = Layer.effect(
  ContextHandoffService,
  Effect.gen(function* () {
    const services = yield* Effect.context<ContextHandoffServiceServices>();
    const documents = yield* onFirstUse(
      Effect.promise(() => import("./ContextHandoffService.ts")).pipe(
        Effect.flatMap((module) => module.makeContextHandoffService),
        Effect.provideContext(services),
      ),
    );
    return ContextHandoffService.of({
      buildAndStore: (input) =>
        Effect.flatMap(documents, (service) => service.buildAndStore(input)),
      loadStoredContext: (input) =>
        Effect.flatMap(documents, (service) => service.loadStoredContext(input)),
      renderStoredContext: (input) =>
        Effect.flatMap(documents, (service) => service.renderStoredContext(input)),
      prepareDeliveryArtifact: (input) =>
        Effect.flatMap(documents, (service) => service.prepareDeliveryArtifact(input)),
    });
  }),
);
