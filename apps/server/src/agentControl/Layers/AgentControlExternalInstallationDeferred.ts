import { Effect, Layer } from "effect";
import type { ServerConfig } from "../../config.ts";
import { ProviderMcpRegistryService } from "../../mcp/ProviderMcpRegistryService.ts";
import { onFirstUse } from "../../onFirstUse.ts";
import { AgentControlMcpInstallationRepository } from "../../persistence/Services/AgentControlMcpInstallation.ts";
import {
  AgentControlExternalInstallationService,
  needsInstallationRecovery,
} from "../Services/AgentControlExternalInstallation.ts";
import type { AgentControlExternalIntegrationService } from "../Services/AgentControlExternalIntegration.ts";

// Most nodes never install an MCP entry in a provider profile. Only an interrupted
// installation should bring the installer and its protocol probe into startup.
const makeLive = Effect.gen(function* () {
  const repository = yield* AgentControlMcpInstallationRepository;
  const registry = yield* ProviderMcpRegistryService;
  const context = yield* Effect.context<
    ServerConfig | AgentControlExternalIntegrationService | AgentControlMcpInstallationRepository
  >();
  const loaded = yield* onFirstUse(
    Effect.promise(() => import("./AgentControlExternalInstallation.ts")).pipe(
      Effect.flatMap(({ makeAgentControlExternalInstallation }) =>
        makeAgentControlExternalInstallation(registry),
      ),
      Effect.provideContext(context),
    ),
  );
  const recover = Effect.flatMap(loaded, (service) => service.recover);
  yield* repository.list().pipe(
    Effect.flatMap((rows) => (rows.some(needsInstallationRecovery) ? recover : Effect.void)),
    Effect.ignore,
    Effect.delay("250 millis"),
    Effect.forkScoped,
  );
  return AgentControlExternalInstallationService.of({
    list: () => Effect.flatMap(loaded, (service) => service.list()),
    connect: (input) => Effect.flatMap(loaded, (service) => service.connect(input)),
    repair: (id) => Effect.flatMap(loaded, (service) => service.repair(id)),
    disconnect: (id) => Effect.flatMap(loaded, (service) => service.disconnect(id)),
    recover,
  });
});

export const AgentControlExternalInstallationServiceLive = Layer.effect(
  AgentControlExternalInstallationService,
  makeLive,
);
