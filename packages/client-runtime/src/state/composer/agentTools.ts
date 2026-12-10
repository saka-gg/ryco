/**
 * The composer's Tools menu: Ryco's own MCP servers and skills for one thread, switched on or
 * off per thread (`@ryco/contracts` `agentTools.ts`). Resolution stays in
 * `@ryco/shared/agentTools`, which the node uses too; this module only turns a toggle into the
 * thread's next switches and the command that writes them.
 */
import type {
  AgentToolOverrides,
  AgentToolsDriverSupport,
  AgentToolsList,
  AgentToolsListInput,
  ClientOrchestrationCommand,
  CommandId,
  ProjectId,
  ServerConfig,
  ThreadId,
} from "@ryco/contracts";
import {
  agentToolSwitch,
  agentToolsSupportForDriver,
  normalizeAgentToolOverrides,
  withAgentToolOverride,
  type AgentToolKind,
} from "@ryco/shared/agentTools";

export type { AgentToolKind } from "@ryco/shared/agentTools";

/** Whether the node has Ryco's own servers and skill switches; older nodes lack them. */
export function agentToolsSupported(
  config: Pick<ServerConfig, "environment"> | null | undefined,
): boolean {
  return config?.environment.capabilities.agentTools === true;
}

/**
 * Whether a server or skill is on for a thread with `overrides`, over `defaultEnabled` (what a
 * new thread in the project gets, from `tools.list`). Skills match ignoring case, as the node
 * matches them.
 */
export function agentToolEnabled(
  overrides: AgentToolOverrides | undefined,
  kind: AgentToolKind,
  name: string,
  defaultEnabled: boolean,
): boolean {
  return agentToolSwitch(overrides, kind, name) ?? defaultEnabled;
}

/**
 * The thread's switches with one tool set. A switch equal to `defaultEnabled` is dropped, so the
 * thread follows the project and settings again; undefined when no switch is left.
 */
export function toggleAgentToolOverride(
  overrides: AgentToolOverrides | undefined,
  kind: AgentToolKind,
  name: string,
  on: boolean,
  defaultEnabled: boolean,
): AgentToolOverrides | undefined {
  return normalizeAgentToolOverrides(
    withAgentToolOverride(overrides, kind, name, on, defaultEnabled),
  );
}

/** Replaces a thread's switches; the node restarts an idle session with them. */
export function threadToolOverridesSetCommand(input: {
  readonly commandId: CommandId;
  readonly threadId: ThreadId;
  readonly toolOverrides: AgentToolOverrides | undefined;
  readonly createdAt: string;
}): ClientOrchestrationCommand {
  return {
    type: "thread.tool-overrides.set",
    commandId: input.commandId,
    threadId: input.threadId,
    toolOverrides: input.toolOverrides ?? {},
    createdAt: input.createdAt,
  };
}

/** The listing input for a thread, or for a new thread in a project (`null`: settings only). */
export function agentToolsListInput(target: {
  readonly threadId?: ThreadId | null | undefined;
  readonly projectId?: ProjectId | null | undefined;
}): AgentToolsListInput {
  if (target.threadId) return { threadId: target.threadId };
  return target.projectId ? { projectId: target.projectId } : {};
}

/** What the Tools menu says about a driver: the node's own answer first, then the shared table. */
export function agentToolsDriverSupport(
  list: Pick<AgentToolsList, "drivers"> | null | undefined,
  driver: string,
): AgentToolsDriverSupport {
  return (
    list?.drivers.find((entry) => entry.driver === driver) ?? agentToolsSupportForDriver(driver)
  );
}
