/**
 * The node's Linear connection, loaded on first use: the GraphQL client and its queries
 * (`LinearService.ts`, `linearIssues.ts`) load through `import()` when Settings or the Issues
 * page first asks Linear anything, so they stay off the boot path (serverBundleBoundaries.test.ts).
 *
 * @module linear/LinearServiceDeferred
 */
import { Effect, Layer } from "effect";
import type { HttpClient } from "effect/http";

import type { ServerSecretStore } from "../auth/Services/ServerSecretStore.ts";
import { onFirstUse } from "../onFirstUse.ts";
import { LinearService } from "./LinearServiceTag.ts";

export const makeLinearServiceDeferred = Effect.gen(function* () {
  const services = yield* Effect.context<ServerSecretStore | HttpClient.HttpClient>();
  const linear = yield* onFirstUse(
    Effect.promise(() => import("./LinearService.ts")).pipe(
      Effect.flatMap((module) => module.make()),
      Effect.provideContext(services),
    ),
  );
  return LinearService.of({
    getConnection: Effect.flatMap(linear, (service) => service.getConnection),
    saveApiKey: (input) => Effect.flatMap(linear, (service) => service.saveApiKey(input)),
    removeApiKey: Effect.flatMap(linear, (service) => service.removeApiKey),
    isConfigured: Effect.flatMap(linear, (service) => service.isConfigured),
    workspaceLabel: Effect.flatMap(linear, (service) => service.workspaceLabel),
    listIssues: (input) => Effect.flatMap(linear, (service) => service.listIssues(input)),
    getIssue: (key) => Effect.flatMap(linear, (service) => service.getIssue(key)),
    addComment: (input) => Effect.flatMap(linear, (service) => service.addComment(input)),
  });
});

export const LinearServiceDeferredLive = Layer.effect(LinearService, makeLinearServiceDeferred);
