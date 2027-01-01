/**
 * hubAppsServices - What the Hub connector needs to serve connected apps (`docs/hub-apps.md`): the
 * node's policy and the services an app's request goes through. The code that does a request loads
 * with the first one.
 *
 * @module hubConnector/hubAppsServices
 */
import type { HubAppCall, HubAppCallOutcome } from "@ryco/contracts/hub-app-calls";
import { Effect, Option } from "effect";

import { AgentControlActionValidator } from "../agentControl/Services/AgentControlActionValidator.ts";
import { AgentControlExternalIntegrationService } from "../agentControl/Services/AgentControlExternalIntegration.ts";
import { AgentControlExternalTaskService } from "../agentControl/Services/AgentControlExternalTask.ts";
import { AgentControlPolicy } from "../agentControl/Services/AgentControlPolicy.ts";
import { AgentControlProjectPlans } from "../agentControl/Services/AgentControlProjectPlans.ts";
import { AgentControlProposalEvents } from "../agentControl/Services/AgentControlProposalEvents.ts";
import { AgentControlProposalService } from "../agentControl/Services/AgentControlProposalService.ts";
import { CheckpointDiffQuery } from "../checkpointing/Services/CheckpointDiffQuery.ts";
import type { HubAppDeps } from "../hubApps/hubAppRequest.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import { ProviderRegistry } from "../provider/Services/ProviderRegistry.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { TerminalManager } from "../terminal/Services/Manager.ts";

/** None where the connector runs without Agent Control's services (tests): no `hub-apps` then. */
export const hubAppsServices = Effect.gen(function* () {
  const all = Option.all({
    policy: yield* Effect.serviceOption(AgentControlPolicy),
    settings: yield* Effect.serviceOption(ServerSettingsService),
    integrations: yield* Effect.serviceOption(AgentControlExternalIntegrationService),
    tasks: yield* Effect.serviceOption(AgentControlExternalTaskService),
    validator: yield* Effect.serviceOption(AgentControlActionValidator),
    projectPlans: yield* Effect.serviceOption(AgentControlProjectPlans),
    proposals: yield* Effect.serviceOption(AgentControlProposalService),
    proposalEvents: yield* Effect.serviceOption(AgentControlProposalEvents),
    projections: yield* Effect.serviceOption(ProjectionSnapshotQuery),
    engine: yield* Effect.serviceOption(OrchestrationEngineService),
    providers: yield* Effect.serviceOption(ProviderRegistry),
  });
  const diffs = yield* Effect.serviceOption(CheckpointDiffQuery);
  const terminals = yield* Effect.serviceOption(TerminalManager);
  return Option.map(all, ({ policy, settings, engine, providers, ...services }) => {
    const deps: HubAppDeps = {
      ...services,
      domainEvents: engine,
      getProviders: providers.getProviders,
      getSettings: settings.getSettings,
      ...(Option.isSome(diffs) ? { diffs: diffs.value } : {}),
      ...(Option.isSome(terminals) ? { terminals: terminals.value } : {}),
    };
    return {
      policy: policy.hubApps,
      settingsChanges: settings.streamChanges,
      handle: (call: HubAppCall): Effect.Effect<HubAppCallOutcome> =>
        Effect.promise(() => import("../hubApps/handleHubAppCall.ts")).pipe(
          Effect.flatMap(({ handleHubAppCall }) => handleHubAppCall(deps)(call)),
        ),
    };
  });
});
