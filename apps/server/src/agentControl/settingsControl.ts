import {
  type AgentControlChangeSettingsPlan,
  type AgentControlMcpServerSummary,
  type AgentControlMcpSettingsChangeRequest,
  type AgentControlMcpSettingsSummaryResult,
  type ServerSettings,
} from "@ryco/contracts";
import {
  agentMcpServerSummary,
  agentWrittenMcpServerProblem,
  environmentReferenceNames,
} from "@ryco/shared/agentTools";

/** Agent Control's legacy boolean view of `responseStreamingMode`: on only in token mode. */
export const legacyTokenStreamingEnabled = (settings: ServerSettings): boolean =>
  settings.responseStreamingMode === "token";

/**
 * Deliberately narrow, non-secret allowlist. These are presentation/runtime
 * preferences only; workspace, provider, credential, endpoint, and Agent
 * Control policy fields are structurally absent.
 */
export const agentControlSettingsSummary = (
  settings: ServerSettings,
  /** Whether an environment variable is set on this node; never its value. */
  isVariableSet: (name: string) => boolean = () => true,
): AgentControlMcpSettingsSummaryResult => ({
  mcpServers: Object.entries(settings.mcpServers)
    .map(([name, config]): AgentControlMcpServerSummary => {
      const transport = config.transport;
      return {
        name: name as AgentControlMcpServerSummary["name"],
        transport: transport.type,
        summary: agentMcpServerSummary(transport),
        enabled: config.enabled,
        variables: (transport.type === "stdio" ? transport.env : transport.headers).map(
          (variable) => variable.name,
        ),
        missingVariables: environmentReferenceNames(transport).filter(
          (variable) => !isVariableSet(variable),
        ),
      };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name)),
  settings: [
    {
      kind: "legacyTokenStreaming",
      label: "Legacy token streaming",
      value: legacyTokenStreamingEnabled(settings),
      changeSupported: true,
      unsupportedReason: null,
    },
    {
      kind: "providerUpdateChecks",
      label: "Provider update checks",
      value: settings.enableProviderUpdateChecks,
      changeSupported: true,
      unsupportedReason: null,
    },
  ],
  redacted: true,
  omittedCategories: [
    "secrets-and-credentials",
    "provider-runtime-configuration",
    "mcp-server-configuration",
    "remote-relay-hosted-authentication",
    "filesystem-and-network-exposure",
    "agent-control-policy",
    "other-non-allowlisted-settings",
  ],
});

/** Why an agent may not make `change`; undefined when it may ask for it. */
export const agentControlSettingsChangeProblem = (
  change: AgentControlMcpSettingsChangeRequest | AgentControlChangeSettingsPlan["change"],
): string | undefined =>
  change.kind === "mcpServer" && change.server !== null
    ? agentWrittenMcpServerProblem(change.server)
    : undefined;

export const agentControlSettingsPlan = (
  settings: ServerSettings,
  change: AgentControlMcpSettingsChangeRequest,
): AgentControlChangeSettingsPlan => {
  switch (change.kind) {
    case "mcpServer":
      return {
        kind: "changeSettings",
        change: {
          kind: "mcpServer",
          name: change.name,
          replaces: Object.hasOwn(settings.mcpServers, change.name),
          server: change.server,
          ...(change.projectId !== undefined ? { projectId: change.projectId } : {}),
        },
      };
    case "legacyTokenStreaming":
      return {
        kind: "changeSettings",
        change: {
          kind: change.kind,
          before: legacyTokenStreamingEnabled(settings),
          after: change.value,
        },
      };
    case "providerUpdateChecks": {
      const before = settings.enableProviderUpdateChecks;
      return {
        kind: "changeSettings",
        change: {
          kind: change.kind,
          before,
          after: change.value,
          // The setting itself stays out of the summary and out of reach; only this approval
          // gate reads it.
          ...(!before && change.value && settings.automaticUpdates
            ? { startsAutomaticUpdates: true as const }
            : {}),
        },
      };
    }
  }
};
