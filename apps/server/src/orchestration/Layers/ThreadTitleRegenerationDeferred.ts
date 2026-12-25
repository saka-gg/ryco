/**
 * ThreadTitleRegenerationDeferred - "Regenerate title", loaded on first use: the regeneration
 * (`ThreadTitleRegeneration.ts`) loads through `import()` with the first request, so it stays off
 * the boot path (serverBundleBoundaries.test.ts). It is built once, so a regeneration already
 * running for a thread is still seen by every connection.
 *
 * @module ThreadTitleRegenerationDeferred
 */
import { Context, Effect, Layer, Option } from "effect";

import { onFirstUse } from "../../onFirstUse.ts";
import { ProviderRegistry } from "../../provider/Services/ProviderRegistry.ts";
import type { ServerSettingsService } from "../../serverSettings.ts";
import type { TextGeneration } from "../../textGeneration/TextGeneration.ts";
import type { OrchestrationEngineService } from "../Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQuery } from "../Services/ProjectionSnapshotQuery.ts";
import { ThreadTitleRegeneration } from "../Services/ThreadTitleRegeneration.ts";

export const ThreadTitleRegenerationDeferredLive = Layer.effect(
  ThreadTitleRegeneration,
  Effect.gen(function* () {
    const required = yield* Effect.context<
      ProjectionSnapshotQuery | OrchestrationEngineService | TextGeneration | ServerSettingsService
    >();
    // Optional to the regeneration, so it is handed over only when this node has one.
    const providerRegistry = yield* Effect.serviceOption(ProviderRegistry);
    const services = Option.match(providerRegistry, {
      onNone: () => required,
      onSome: (registry) => Context.add(required, ProviderRegistry, registry),
    });
    const regeneration = yield* onFirstUse(
      Effect.promise(() => import("./ThreadTitleRegeneration.ts")).pipe(
        Effect.flatMap((module) => module.make),
        Effect.provideContext(services),
      ),
    );
    return ThreadTitleRegeneration.of({
      regenerate: (threadId) =>
        Effect.flatMap(regeneration, (service) => service.regenerate(threadId)),
      nameWorkGroup: (input) =>
        Effect.flatMap(regeneration, (service) => service.nameWorkGroup(input)),
    });
  }),
);
