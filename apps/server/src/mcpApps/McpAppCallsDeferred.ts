/**
 * MCP app calls, loaded on first use: the call service (`McpAppCalls.ts`) loads through
 * `import()` with an app's first `tools/call` or `resources/read`, so it stays off the boot path
 * (serverBundleBoundaries.test.ts). The services it works with are resolved here, at boot, and
 * handed over, so the lazy module shares no service tag with the boot chunks.
 *
 * @module mcpApps/McpAppCallsDeferred
 */
import { Effect, Layer } from "effect";

import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { onFirstUse } from "../onFirstUse.ts";
import { OrchestrationCommandReceiptRepository } from "../persistence/Services/OrchestrationCommandReceipts.ts";
import { ProjectionThreadMessageRepository } from "../persistence/Services/ProjectionThreadMessages.ts";
import { ProviderService } from "../provider/Services/ProviderService.ts";
import { McpAppCalls } from "./McpAppCallsTag.ts";

export const makeMcpAppCallsDeferred = Effect.gen(function* () {
  const dependencies = {
    scope: yield* Effect.scope,
    engine: yield* OrchestrationEngineService,
    messages: yield* ProjectionThreadMessageRepository,
    receipts: yield* OrchestrationCommandReceiptRepository,
    snapshots: yield* ProjectionSnapshotQuery,
    providers: yield* ProviderService,
  };
  const calls = yield* onFirstUse(
    Effect.promise(() => import("./McpAppCalls.ts")).pipe(
      Effect.map((module) => module.make(dependencies)),
    ),
  );
  return McpAppCalls.of({
    call: (input) => Effect.flatMap(calls, (service) => service.call(input)),
    cancel: (input) => Effect.flatMap(calls, (service) => service.cancel(input)),
  });
});

export const McpAppCallsDeferredLive = Layer.effect(McpAppCalls, makeMcpAppCallsDeferred);
