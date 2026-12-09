/**
 * Comparing and normalizing a thread's MCP server and skill switches. Apart from the rest of
 * `agentTools.ts` (resolution, variable expansion, per-driver support) because the client thread
 * store, which boot carries, needs only these.
 */
import type { AgentToolOverrides, AgentToolSwitches } from "@ryco/contracts";

function switchesEqual(
  left: AgentToolSwitches | undefined,
  right: AgentToolSwitches | undefined,
): boolean {
  const entries = Object.entries(left ?? {});
  const other = right ?? {};
  return (
    entries.length === Object.keys(other).length &&
    entries.every(([name, on]) => Object.hasOwn(other, name) && other[name] === on)
  );
}

/** Equal whatever the key order; absent and empty read alike. */
export function agentToolOverridesEqual(
  left: AgentToolOverrides | undefined,
  right: AgentToolOverrides | undefined,
): boolean {
  return (
    switchesEqual(left?.mcpServers, right?.mcpServers) && switchesEqual(left?.skills, right?.skills)
  );
}

/** Without empty switch maps; undefined when nothing is left. */
export function normalizeAgentToolOverrides(
  overrides: AgentToolOverrides | undefined,
): AgentToolOverrides | undefined {
  if (overrides === undefined) return undefined;
  const mcpServers = overrides.mcpServers ?? {};
  const skills = overrides.skills ?? {};
  const normalized: { mcpServers?: AgentToolSwitches; skills?: AgentToolSwitches } = {};
  if (Object.keys(mcpServers).length > 0) normalized.mcpServers = mcpServers;
  if (Object.keys(skills).length > 0) normalized.skills = skills;
  return Object.keys(normalized).length === 0 ? undefined : normalized;
}
