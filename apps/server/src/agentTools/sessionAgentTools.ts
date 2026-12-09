/**
 * The MCP servers and hidden skills one provider session gets: node settings, the project's
 * switches and the thread's (`@ryco/shared/agentTools`), filled in for the session.
 *
 * Environment variable references (`${NAME}`, `${NAME:-default}`, `${env:NAME}`) are read when
 * the session starts, from the node's environment and then the user's login shell, so a key
 * kept in a shell profile never has to be written into settings, and a rotated key reaches the
 * next session. A server naming an unset variable is left out: it would start without its
 * credential. Values reach the start input `Redacted`; nothing here is persisted.
 *
 * @module agentTools/sessionAgentTools
 */
import { createHash } from "node:crypto";

import type {
  AgentMcpServerConfig,
  AgentMcpServerVariable,
  AgentToolOverrides,
  ProviderSessionAgentTools,
  ProviderSessionMcpServer,
  ServerSettings,
} from "@ryco/contracts";
import {
  agentToolsSupportForDriver,
  environmentReferenceNames,
  expandEnvironmentReferences,
  resolveAgentTools,
} from "@ryco/shared/agentTools";
import {
  listLoginShellCandidates,
  loginShellEnvironmentArgs,
  parseLoginShellEnvironmentOutput,
} from "@ryco/shared/shell";
import { createBoundedShellExecFile } from "@ryco/shared/shellEnvironment";
import { Effect, Redacted } from "effect";

type ToolSettings = Pick<ServerSettings, "mcpServers" | "disabledSkills" | "projectAgentTools">;

/** Reads environment variables; a name it cannot find is absent from the result. */
export type EnvironmentReader = (
  names: ReadonlyArray<string>,
) => Effect.Effect<Readonly<Record<string, string | undefined>>>;

export interface MissingServerVariables {
  readonly server: string;
  readonly variables: ReadonlyArray<string>;
}

export interface SessionAgentTools {
  /** Absent when the session gets no server and hides no skill. */
  readonly tools: ProviderSessionAgentTools | undefined;
  /** Equal for two resolutions that configure a session the same way; "" for none. */
  readonly key: string;
  /** Enabled servers left out because a variable they name is not set. */
  readonly missing: ReadonlyArray<MissingServerVariables>;
}

export const NO_SESSION_AGENT_TOOLS: SessionAgentTools = { tools: undefined, key: "", missing: [] };

function expandVariables(
  variables: ReadonlyArray<AgentMcpServerVariable>,
  lookup: (name: string) => string | undefined,
  missing: Set<string>,
): Record<string, string> {
  const record: Record<string, string> = {};
  for (const variable of variables) {
    // A sensitive value whose secret is no longer stored would send an empty credential.
    if (variable.valueRedacted === true && variable.value.length === 0) continue;
    record[variable.name] = expandEnvironmentReferences(variable.value, lookup, missing);
  }
  return record;
}

const redactAll = (record: Record<string, string>) =>
  Object.fromEntries(Object.entries(record).map(([name, value]) => [name, Redacted.make(value)]));

/** One enabled server for a session, or the variables it lacks. */
export function sessionMcpServer(
  name: string,
  config: AgentMcpServerConfig,
  lookup: (name: string) => string | undefined,
):
  | { readonly server: ProviderSessionMcpServer; readonly plain: unknown }
  | { readonly missing: ReadonlyArray<string> } {
  const missing = new Set<string>();
  const expand = (value: string) => expandEnvironmentReferences(value, lookup, missing);
  const transport = config.transport;
  if (transport.type === "stdio") {
    const plain = {
      type: "stdio" as const,
      command: expand(transport.command),
      args: transport.args.map(expand),
      env: expandVariables(transport.env, lookup, missing),
    };
    if (missing.size > 0) return { missing: [...missing].toSorted() };
    return {
      server: {
        name: name as ProviderSessionMcpServer["name"],
        transport: { ...plain, env: redactAll(plain.env) },
      },
      plain: { name, ...plain },
    };
  }
  const plain = {
    type: "http" as const,
    url: expand(transport.url),
    headers: expandVariables(transport.headers, lookup, missing),
  };
  if (missing.size > 0) return { missing: [...missing].toSorted() };
  return {
    server: {
      name: name as ProviderSessionMcpServer["name"],
      transport: { ...plain, headers: redactAll(plain.headers) },
    },
    plain: { name, ...plain },
  };
}

/**
 * The session's tools for a thread (or a new thread in `projectId`) on `driver`. A driver that
 * cannot scope MCP or skills to one session gets none of that kind, and no variable is read
 * for it.
 */
export const resolveSessionAgentTools = Effect.fn("resolveSessionAgentTools")(function* (input: {
  readonly settings: ToolSettings;
  readonly projectId: string | null | undefined;
  readonly toolOverrides: AgentToolOverrides | undefined;
  readonly driver: string;
  readonly readEnvironment: EnvironmentReader;
}) {
  const support = agentToolsSupportForDriver(input.driver);
  const resolved = resolveAgentTools(input.settings, input.projectId, input.toolOverrides);
  const servers =
    support.mcpServers === "session"
      ? resolved.mcpServers.filter(
          (server) =>
            server.enabled &&
            (support.stdioOnly !== true || server.config.transport.type === "stdio"),
        )
      : [];
  const disabledSkills = support.skills === "session" ? resolved.disabledSkills : [];
  if (servers.length === 0 && disabledSkills.length === 0) return NO_SESSION_AGENT_TOOLS;

  const names = [
    ...new Set(servers.flatMap((server) => environmentReferenceNames(server.config.transport))),
  ];
  const environment = names.length === 0 ? {} : yield* input.readEnvironment(names);
  const lookup = (name: string) => environment[name];
  const mcpServers: ProviderSessionMcpServer[] = [];
  const plain: unknown[] = [];
  const missing: MissingServerVariables[] = [];
  for (const server of servers) {
    const result = sessionMcpServer(server.name, server.config, lookup);
    if ("missing" in result) {
      missing.push({ server: server.name, variables: result.missing });
      continue;
    }
    mcpServers.push(result.server);
    plain.push(result.plain);
  }
  if (mcpServers.length === 0 && disabledSkills.length === 0) {
    return { ...NO_SESSION_AGENT_TOOLS, missing };
  }
  // Hashed: the key travels with the start (prewarm adoption) and must not carry a secret.
  const key = createHash("sha256")
    .update(JSON.stringify({ mcpServers: plain, disabledSkills }))
    .digest("base64url");
  return { tools: { mcpServers, disabledSkills }, key, missing } satisfies SessionAgentTools;
});

// ── Reading variables ────────────────────────────────────────────────

/** How long a value read from the login shell is reused: a shell start costs up to seconds. */
const LOGIN_SHELL_VALUE_TTL_MS = 60_000;
const LOGIN_SHELL_TIMEOUT_MS = 5_000;
const loginShellValues = new Map<
  string,
  { readonly value: string | undefined; readonly at: number }
>();

async function readLoginShellVariables(
  names: ReadonlyArray<string>,
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
): Promise<Partial<Record<string, string>>> {
  if (names.length === 0 || (platform !== "darwin" && platform !== "linux")) return {};
  const [shell] = listLoginShellCandidates(platform, env.SHELL);
  if (!shell) return {};
  const execute = createBoundedShellExecFile(env, LOGIN_SHELL_TIMEOUT_MS);
  const output = await execute(shell, loginShellEnvironmentArgs(names));
  return parseLoginShellEnvironmentOutput(output, names);
}

/**
 * The node's environment first, then the user's login shell (where a desktop launch never saw
 * their exports), for names the first lacks. A shell that cannot be read gives nothing.
 */
export const readProcessOrLoginShellEnvironment: EnvironmentReader = (names) =>
  Effect.gen(function* () {
    const result: Record<string, string | undefined> = {};
    const now = Date.now();
    const fromShell: string[] = [];
    for (const name of names) {
      const value = process.env[name];
      if (value !== undefined) {
        result[name] = value;
        continue;
      }
      const cached = loginShellValues.get(name);
      if (cached !== undefined && now - cached.at < LOGIN_SHELL_VALUE_TTL_MS) {
        result[name] = cached.value;
        continue;
      }
      fromShell.push(name);
    }
    if (fromShell.length === 0) return result;
    const shell = yield* Effect.tryPromise(() =>
      readLoginShellVariables(fromShell, process.env, process.platform),
    ).pipe(
      Effect.catch((cause) =>
        Effect.logWarning("Could not read MCP server variables from the login shell.", {
          cause,
        }).pipe(Effect.as(undefined)),
      ),
    );
    if (shell === undefined) return result;
    for (const name of fromShell) {
      result[name] = shell[name];
      loginShellValues.set(name, { value: shell[name], at: now });
    }
    return result;
  });

/**
 * What a thread's session start passes (turn start and prewarm alike): resolved with
 * `readProcessOrLoginShellEnvironment`, with left-out servers logged by name and variable name.
 */
export const sessionAgentToolsForStart = Effect.fn("sessionAgentToolsForStart")(function* (input: {
  readonly settings: ToolSettings;
  readonly threadId: string;
  readonly projectId: string | null | undefined;
  readonly toolOverrides: AgentToolOverrides | undefined;
  readonly driver: string;
}) {
  const resolved = yield* resolveSessionAgentTools({
    settings: input.settings,
    projectId: input.projectId,
    toolOverrides: input.toolOverrides,
    driver: input.driver,
    readEnvironment: readProcessOrLoginShellEnvironment,
  });
  if (resolved.missing.length > 0) {
    yield* Effect.logWarning("MCP servers left out of a session: environment variables not set", {
      threadId: input.threadId,
      servers: resolved.missing.map((entry) => `${entry.server} (${entry.variables.join(", ")})`),
    });
  }
  return resolved;
});
