import type { EnvironmentId, ServerConfig } from "@ryco/contracts";
import { useMemo } from "react";

import { usePrimaryEnvironmentId } from "../../environments/primary";
import { useSavedEnvironmentRuntimeStore } from "../../environments/runtime";
import { usePrimaryServerConfigSelector } from "../../rpc/serverState";

/** `null` while the environment's config is unknown. */
export function readAgentControlEnabled(config: ServerConfig | null | undefined): boolean | null {
  return config ? config.settings.agentControl.enabled : null;
}

/**
 * Whether the environment keeps a queue of requests: with Agent Control on, or
 * with connected apps on, whose requests it holds even while Agent Control is
 * off (docs/hub-apps.md). `null` while its config is unknown.
 */
export function readAgentControlQueueOpen(config: ServerConfig | null | undefined): boolean | null {
  return config
    ? config.settings.agentControl.enabled || config.settings.hubApps?.enabled === true
    : null;
}

type AgentControlGate = (config: ServerConfig | null | undefined) => boolean | null;

/**
 * The environments worth asking. The TARGET environment's server still owns
 * the policy; this only skips environments whose own config already says the
 * feature is off, so a disabled node does not answer every load with a refused
 * subscription (and a console warning). Unknown config keeps the old behaviour:
 * attempt and let the server decide. Turning the feature on updates the config,
 * which re-admits the environment.
 */
export function filterAgentControlSyncEnvironmentIds(input: {
  readonly environmentIds: readonly EnvironmentId[];
  readonly isDisabled: (environmentId: EnvironmentId) => boolean;
}): EnvironmentId[] {
  return input.environmentIds.filter((environmentId) => !input.isDisabled(environmentId));
}

/** The environments whose queue may be subscribed (see `readAgentControlQueueOpen`). */
export function useAgentControlSyncEnvironmentIds(
  environmentIds: readonly EnvironmentId[],
): EnvironmentId[] {
  return useAdmittedEnvironmentIds(environmentIds, readAgentControlQueueOpen);
}

/** The environments whose automations and proposal lists may be read: Agent Control's own switch. */
export function useAgentControlEnabledEnvironmentIds(
  environmentIds: readonly EnvironmentId[],
): EnvironmentId[] {
  return useAdmittedEnvironmentIds(environmentIds, readAgentControlEnabled);
}

function useAdmittedEnvironmentIds(
  environmentIds: readonly EnvironmentId[],
  /** A module function: its identity is what the primary's selector is keyed by. */
  gate: AgentControlGate,
): EnvironmentId[] {
  const primaryEnvironmentId = usePrimaryEnvironmentId();
  // The primary node's own flag, whatever settings surface is open.
  const primaryEnabled = usePrimaryServerConfigSelector(gate);
  // A joined key keeps the selection a primitive, so unrelated runtime-store
  // updates do not re-render the caller.
  const savedDisabledKey = useSavedEnvironmentRuntimeStore((state) =>
    environmentIds
      .filter(
        (environmentId) =>
          environmentId !== primaryEnvironmentId &&
          gate(state.byId[environmentId]?.serverConfig) === false,
      )
      .join("\u0000"),
  );
  return useMemo(() => {
    const savedDisabled = new Set(
      savedDisabledKey.length > 0 ? savedDisabledKey.split("\u0000") : [],
    );
    return filterAgentControlSyncEnvironmentIds({
      environmentIds,
      isDisabled: (environmentId) =>
        environmentId === primaryEnvironmentId
          ? primaryEnabled === false
          : savedDisabled.has(environmentId),
    });
  }, [environmentIds, primaryEnabled, primaryEnvironmentId, savedDisabledKey]);
}
