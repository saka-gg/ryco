/**
 * The per-thread MCP servers and skill switches' resolution (`sessionAgentTools.ts`) and the
 * thread's tool list (`agentToolsList.ts`), loaded through `import()` with the first session start,
 * tool list or MCP variable read, so they stay off the boot path (serverBundleBoundaries.test.ts).
 * Callers on the boot path import from here.
 *
 * @module agentTools/sessionAgentToolsOnDemand
 */
import { Effect } from "effect";

import type * as AgentToolsList from "./agentToolsList.ts";
import type * as SessionAgentToolsModule from "./sessionAgentTools.ts";
import type { EnvironmentReader, SessionAgentTools } from "./sessionAgentTools.ts";

/** A session without servers or skill switches. */
export const NO_SESSION_AGENT_TOOLS: SessionAgentTools = { tools: undefined, key: "", missing: [] };

const loadSessionAgentTools = Effect.promise(() => import("./sessionAgentTools.ts"));

/** `sessionAgentTools.ts`'s `sessionAgentToolsForStart`, loaded on first use. */
export const sessionAgentToolsForStart = (
  input: Parameters<typeof SessionAgentToolsModule.sessionAgentToolsForStart>[0],
) => Effect.flatMap(loadSessionAgentTools, (module) => module.sessionAgentToolsForStart(input));

/** `sessionAgentTools.ts`'s `readProcessOrLoginShellEnvironment`, loaded on first use. */
export const readProcessOrLoginShellEnvironment: EnvironmentReader = (names) =>
  Effect.flatMap(loadSessionAgentTools, (module) =>
    module.readProcessOrLoginShellEnvironment(names),
  );

/** `agentToolsList.ts`'s `buildAgentToolsList`, loaded on first use. */
export const buildAgentToolsList = (
  input: Parameters<typeof AgentToolsList.buildAgentToolsList>[0],
) =>
  Effect.flatMap(
    Effect.promise(() => import("./agentToolsList.ts")),
    (module) => module.buildAgentToolsList(input),
  );
