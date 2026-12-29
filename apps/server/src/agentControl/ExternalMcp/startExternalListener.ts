/**
 * Opens the listener paired MCP clients use and publishes where it is. Loaded with the first
 * start: most nodes never turn the external integration on.
 *
 * @module agentControl/ExternalMcp/startExternalListener
 */
import { Effect, Exit, Scope } from "effect";

import type { ProjectionSnapshotQueryShape } from "../../orchestration/Services/ProjectionSnapshotQuery.ts";
import { loggedTargets } from "../integrationLog.ts";
import type { AgentControlExternalIntegrationServiceShape } from "../Services/AgentControlExternalIntegration.ts";
import { makeAgentControlExternalListener } from "./listener.ts";
import { writeExternalRuntimeDescriptor } from "./runtimeFiles.ts";
import type { ExternalMcpTools } from "./tools.ts";

/** The listener's scope, or null when it could not start; the log says why. */
export const startExternalListener = (deps: {
  readonly integrations: AgentControlExternalIntegrationServiceShape;
  readonly tools: ExternalMcpTools;
  readonly projections: ProjectionSnapshotQueryShape;
  readonly stateDir: string;
}): Effect.Effect<Scope.Closeable | null> =>
  Effect.gen(function* () {
    const scope = yield* Scope.make("sequential");
    const started = yield* makeAgentControlExternalListener({
      integrations: deps.integrations,
      tools: deps.tools,
      targetsOf: (input) => loggedTargets(deps.projections, input),
    }).pipe(Scope.provide(scope), Effect.exit);
    if (Exit.isFailure(started)) {
      yield* Scope.close(scope, Exit.void);
      yield* Effect.logWarning("External Agent Control listener failed to start");
      return null;
    }
    const written = yield* Effect.tryPromise(() =>
      writeExternalRuntimeDescriptor(deps.stateDir, {
        version: 1,
        pid: process.pid,
        instanceId: crypto.randomUUID(),
        mcpUrl: started.value.url,
        pairingUrl: started.value.pairingUrl,
        startedAt: new Date().toISOString(),
      }),
    ).pipe(Effect.orDie, Effect.exit);
    if (Exit.isFailure(written)) {
      yield* Scope.close(scope, Exit.void);
      yield* Effect.logWarning("External Agent Control descriptor failed closed");
      return null;
    }
    yield* Effect.logInfo("External Agent Control listener started", { port: started.value.port });
    return scope;
  });
