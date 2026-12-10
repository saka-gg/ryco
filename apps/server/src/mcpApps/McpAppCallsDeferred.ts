/**
 * MCP app calls, loaded on first use: the call service (`McpAppCalls.ts`) loads through
 * `import()` with an app's first `tools/call` or `resources/read`, so it stays off the boot path
 * (serverBundleBoundaries.test.ts).
 *
 * @module mcpApps/McpAppCallsDeferred
 */
import { Effect, Layer } from "effect";

import { onFirstUse } from "../onFirstUse.ts";
import type { McpAppCallsServices } from "./McpAppCalls.ts";
import { McpAppCalls } from "./McpAppCallsTag.ts";

export const makeMcpAppCallsDeferred = Effect.gen(function* () {
  const services = yield* Effect.context<McpAppCallsServices>();
  const calls = yield* onFirstUse(
    Effect.promise(() => import("./McpAppCalls.ts")).pipe(
      Effect.flatMap((module) => module.make),
      Effect.provideContext(services),
    ),
  );
  return McpAppCalls.of({
    call: (input) => Effect.flatMap(calls, (service) => service.call(input)),
    cancel: (input) => Effect.flatMap(calls, (service) => service.cancel(input)),
  });
});

export const McpAppCallsDeferredLive = Layer.effect(McpAppCalls, makeMcpAppCallsDeferred);
