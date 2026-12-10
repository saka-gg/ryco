/**
 * The local history import, loaded on first use: the import (`SessionImport.ts`, with the Codex
 * and Claude history readers, the fork checks and the isolated Codex app server it verifies forks
 * with) loads through `import()` when the import dialog first lists sources or imports, so it
 * stays off the boot path (serverBundleBoundaries.test.ts).
 *
 * @module SessionImportDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../onFirstUse.ts";
import type { makeSessionImport } from "./SessionImport.ts";
import { SessionImport } from "./SessionImportTag.ts";

/** What the import is built with, captured when this layer is built. */
type SessionImportServices = Effect.Services<ReturnType<typeof makeSessionImport>>;

export const SessionImportDeferredLive = Layer.effect(
  SessionImport,
  Effect.gen(function* () {
    const services = yield* Effect.context<SessionImportServices>();
    const imports = yield* onFirstUse(
      Effect.promise(() => import("./SessionImport.ts")).pipe(
        Effect.flatMap((module) => module.makeSessionImport()),
        Effect.provideContext(services),
      ),
    );
    return SessionImport.of({
      sources: (input) => Effect.flatMap(imports, (service) => service.sources(input)),
      reconcile: (input) => Effect.flatMap(imports, (service) => service.reconcile(input)),
      adopt: (input) => Effect.flatMap(imports, (service) => service.adopt(input)),
      discover: (input) => Effect.flatMap(imports, (service) => service.discover(input)),
      importSession: (input) => Effect.flatMap(imports, (service) => service.importSession(input)),
    });
  }),
);
