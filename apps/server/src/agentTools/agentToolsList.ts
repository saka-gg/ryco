/**
 * `tools.list` and Agent Control's read: Ryco's MCP servers and the skills providers report,
 * each with its state in every layer (node, project, thread), and which drivers apply them.
 * Names, summaries and variable names only: never a value.
 *
 * @module agentTools/agentToolsList
 */
import type {
  AgentToolOverrides,
  AgentToolsList,
  AgentToolsMcpServer,
  AgentToolsSkill,
  ProviderInstanceId,
  ServerProvider,
  ServerSettings,
} from "@ryco/contracts";
import {
  AGENT_TOOLS_DRIVER_SUPPORT,
  agentMcpServerSummary,
  agentToolsSupportForDriver,
  environmentReferenceNames,
  resolveAgentSkill,
  resolveAgentTools,
} from "@ryco/shared/agentTools";
import { Effect } from "effect";

import type { EnvironmentReader } from "./sessionAgentTools.ts";

type ToolSettings = Pick<ServerSettings, "mcpServers" | "disabledSkills" | "projectAgentTools">;

export const buildAgentToolsList = Effect.fn("buildAgentToolsList")(function* (input: {
  readonly settings: ToolSettings;
  readonly projectId: string | null | undefined;
  readonly toolOverrides: AgentToolOverrides | undefined;
  readonly providers: ReadonlyArray<Pick<ServerProvider, "instanceId" | "driver" | "skills">>;
  readonly readEnvironment: EnvironmentReader;
}) {
  const resolved = resolveAgentTools(input.settings, input.projectId, input.toolOverrides);
  const names = [
    ...new Set(
      resolved.mcpServers.flatMap((server) => environmentReferenceNames(server.config.transport)),
    ),
  ];
  const environment = names.length === 0 ? {} : yield* input.readEnvironment(names);
  const mcpServers: AgentToolsMcpServer[] = resolved.mcpServers.map((server) => ({
    name: server.name as AgentToolsMcpServer["name"],
    summary: agentMcpServerSummary(server.config.transport),
    transport: server.config.transport.type,
    settingsEnabled: server.settingsEnabled,
    defaultEnabled: server.defaultEnabled,
    enabled: server.enabled,
    missingVariables: environmentReferenceNames(server.config.transport).filter(
      (name) => environment[name] === undefined,
    ),
  }));

  // One row per skill name (ignoring case), from every provider whose sessions can hide it.
  const skills = new Map<
    string,
    { name: string; description: string | undefined; providers: Set<ProviderInstanceId> }
  >();
  for (const provider of input.providers) {
    if (agentToolsSupportForDriver(provider.driver).skills !== "session") continue;
    for (const skill of provider.skills) {
      const key = skill.name.toLowerCase();
      const entry = skills.get(key) ?? {
        name: skill.name,
        description: skill.shortDescription ?? skill.description,
        providers: new Set<ProviderInstanceId>(),
      };
      entry.providers.add(provider.instanceId);
      skills.set(key, entry);
    }
  }
  // A skill switched off somewhere stays listed while no provider reports it, so it can be
  // switched back on.
  for (const name of [
    ...input.settings.disabledSkills,
    ...Object.keys(
      (input.projectId ? input.settings.projectAgentTools[input.projectId]?.skills : undefined) ??
        {},
    ),
    ...Object.keys(input.toolOverrides?.skills ?? {}),
  ]) {
    if (!skills.has(name.toLowerCase())) {
      skills.set(name.toLowerCase(), { name, description: undefined, providers: new Set() });
    }
  }
  const skillRows: AgentToolsSkill[] = [...skills.values()]
    .map((entry) => ({
      name: entry.name,
      ...(entry.description !== undefined ? { description: entry.description } : {}),
      providers: [...entry.providers].toSorted(),
      ...resolveAgentSkill(input.settings, input.projectId, input.toolOverrides, entry.name),
    }))
    .toSorted((left, right) => left.name.localeCompare(right.name));

  return {
    mcpServers,
    skills: skillRows,
    drivers: AGENT_TOOLS_DRIVER_SUPPORT,
  } satisfies AgentToolsList;
});
