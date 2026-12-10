/**
 * Context handoff inspection (the handoff panel's summary, entries and raw and export chunks),
 * loaded on first use: `ContextHandoffInspection.ts` and its readers load through `import()` with
 * the first inspection request, so they stay off the boot path (serverBundleBoundaries.test.ts).
 *
 * @module ContextHandoffInspectionDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../../onFirstUse.ts";
import { ContextHandoffInspection } from "../Services/ContextHandoffInspection.ts";
import type { makeContextHandoffInspection } from "./ContextHandoffInspection.ts";

/** What the inspection is built with, captured when this layer is built. */
type ContextHandoffInspectionServices = Effect.Services<typeof makeContextHandoffInspection>;

export const ContextHandoffInspectionDeferredLive = Layer.effect(
  ContextHandoffInspection,
  Effect.gen(function* () {
    const services = yield* Effect.context<ContextHandoffInspectionServices>();
    const inspection = yield* onFirstUse(
      Effect.promise(() => import("./ContextHandoffInspection.ts")).pipe(
        Effect.flatMap((module) => module.makeContextHandoffInspection),
        Effect.provideContext(services),
      ),
    );
    return ContextHandoffInspection.of({
      getSummary: (input) => Effect.flatMap(inspection, (service) => service.getSummary(input)),
      listEntries: (input) => Effect.flatMap(inspection, (service) => service.listEntries(input)),
      readRawChunk: (input) => Effect.flatMap(inspection, (service) => service.readRawChunk(input)),
      readExportChunk: (input) =>
        Effect.flatMap(inspection, (service) => service.readExportChunk(input)),
    });
  }),
);
