import { AGENT_CONTROL_ACTION_CAPABILITIES, type HubAppsSettings } from "@ryco/contracts";
import { Effect, Layer } from "effect";

import { ServerSettingsService } from "../../serverSettings.ts";
import {
  NO_DELEGATION_LIMITS,
  type DelegationLimits,
} from "../../orchestration/delegationLimits.ts";
import { AgentControlCapabilityDeniedError, AgentControlDisabledError } from "../Errors.ts";
import {
  AgentControlPolicy,
  type AgentControlPolicyShape,
} from "../Services/AgentControlPolicy.ts";

const HUB_APPS_OFF: HubAppsSettings = {
  enabled: false,
  maxRuntimeMode: "approval-required",
  approvals: "device",
  commands: "off",
};

const makeAgentControlPolicy = Effect.gen(function* () {
  const serverSettings = yield* ServerSettingsService;

  // Fail closed: a settings read failure reads as "disabled", never as
  // "assume enabled".
  const isEnabled: AgentControlPolicyShape["isEnabled"] = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.agentControl.enabled),
    Effect.catch(() => Effect.succeed(false)),
  );

  const delegationLimits: AgentControlPolicyShape["delegationLimits"] =
    serverSettings.getSettings.pipe(
      Effect.map((settings): DelegationLimits => settings.agentControl.delegation),
      Effect.catch(() => Effect.succeed(NO_DELEGATION_LIMITS)),
    );

  const requireEnabled: AgentControlPolicyShape["requireEnabled"] = (operation) =>
    isEnabled.pipe(
      Effect.flatMap((enabled) =>
        enabled ? Effect.void : Effect.fail(new AgentControlDisabledError({ operation })),
      ),
    );

  const hubApps: AgentControlPolicyShape["hubApps"] = serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.hubApps),
    Effect.catch(() => Effect.succeed(HUB_APPS_OFF)),
  );

  const requireHubApps: AgentControlPolicyShape["requireHubApps"] = (operation) =>
    hubApps.pipe(
      Effect.flatMap((settings) =>
        settings.enabled
          ? Effect.succeed(settings)
          : Effect.fail(new AgentControlDisabledError({ operation, feature: "connected-apps" })),
      ),
    );

  const requirePipelineEnabled: AgentControlPolicyShape["requirePipelineEnabled"] = (operation) =>
    hubApps.pipe(
      Effect.flatMap(({ enabled }) => (enabled ? Effect.void : requireEnabled(operation))),
    );

  const requireEnabledFor: AgentControlPolicyShape["requireEnabledFor"] = (principal, operation) =>
    principal.kind === "external-integration" && principal.hubConnectionId !== undefined
      ? Effect.asVoid(requireHubApps(operation))
      : requireEnabled(operation);

  const requiredCapabilityForAction: AgentControlPolicyShape["requiredCapabilityForAction"] = (
    kind,
  ) => AGENT_CONTROL_ACTION_CAPABILITIES[kind];

  const authorize: AgentControlPolicyShape["authorize"] = (input) =>
    requireEnabled(input.operation).pipe(
      Effect.flatMap(() =>
        input.grantedCapabilities.includes(input.requiredCapability)
          ? Effect.void
          : Effect.fail(
              new AgentControlCapabilityDeniedError({
                operation: input.operation,
                capability: input.requiredCapability,
              }),
            ),
      ),
    );

  return {
    isEnabled,
    delegationLimits,
    requireEnabled,
    hubApps,
    requireHubApps,
    requirePipelineEnabled,
    requireEnabledFor,
    requiredCapabilityForAction,
    authorize,
  } satisfies AgentControlPolicyShape;
});

export const AgentControlPolicyLive = Layer.effect(AgentControlPolicy, makeAgentControlPolicy);
