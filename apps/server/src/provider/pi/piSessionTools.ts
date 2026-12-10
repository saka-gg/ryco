/**
 * The MCP servers one Pi session gets: the thread's own (`ProviderSessionStartInput.agentTools`)
 * and Agent Control's, as Ryco's extension registers them with `pi.registerMcpServer`.
 *
 * Pi lets a server in `mcp.json` (the user's or the project's) win over a registered one of the
 * same name, so such a server is left out and named; Ryco's own Agent Control server is not
 * installed at all then, rather than letting a file-configured `ryco` stand in for it. Pi also
 * expands `${NAME}` and runs `!command` values in an entry's `env` and `headers`; Ryco has already
 * filled in its own references, so a value that Pi would expand again is left out too.
 *
 * The answer to the extension's `input` dialog carries the values. It goes to Pi's stdin and
 * nowhere else; never log it.
 *
 * @module piSessionTools
 */
import type { RevealedSessionMcpServer } from "../../agentTools/providerSessionTools.ts";
import type { PiRecord } from "./piJsonl.ts";

export interface PiRegisteredMcpServer {
  readonly name: string;
  readonly config:
    | {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly env: Readonly<Record<string, string>>;
      }
    | {
        readonly url: string;
        readonly headers: Readonly<Record<string, string>>;
        readonly description?: string;
      };
}

export interface PiLeftOutServer {
  readonly name: string;
  readonly reason: string;
}

/** Pi counts names that differ only in `-` and `_` as one server. */
export function piMcpServerKey(name: string): string {
  return name.replaceAll("-", "_").toLowerCase();
}

/** The server names an `mcp.json` document defines; none for anything Pi would not read. */
export function piConfiguredMcpServerNames(document: unknown): ReadonlyArray<string> {
  if (typeof document !== "object" || document === null || Array.isArray(document)) return [];
  const servers = (document as { readonly mcpServers?: unknown }).mcpServers;
  if (typeof servers !== "object" || servers === null || Array.isArray(servers)) return [];
  return Object.keys(servers);
}

/** A value Pi would expand again (`${NAME}`) or run (`!command`). */
function expandsInPi(value: string): boolean {
  return value.startsWith("!") || value.includes("${");
}

function reexpandedVariable(server: RevealedSessionMcpServer): string | undefined {
  const values = server.type === "stdio" ? server.env : server.headers;
  for (const [name, value] of Object.entries(values)) if (expandsInPi(value)) return name;
  return undefined;
}

/**
 * What the session's extension registers, and what is left out with why. `configured` holds the
 * names Pi's own `mcp.json` files define; `agentControl` is Ryco's server, already named.
 */
export function piSessionMcpServers(input: {
  readonly threadServers: ReadonlyArray<RevealedSessionMcpServer>;
  readonly agentControl?: PiRegisteredMcpServer | undefined;
  readonly configured: ReadonlyArray<string>;
}): {
  readonly servers: ReadonlyArray<PiRegisteredMcpServer>;
  readonly leftOut: ReadonlyArray<PiLeftOutServer>;
} {
  const taken = new Set(input.configured.map(piMcpServerKey));
  const servers: PiRegisteredMcpServer[] = [];
  const leftOut: PiLeftOutServer[] = [];
  if (input.agentControl !== undefined) {
    servers.push(input.agentControl);
    taken.add(piMcpServerKey(input.agentControl.name));
  }
  for (const server of input.threadServers) {
    const key = piMcpServerKey(server.name);
    if (taken.has(key)) {
      leftOut.push({
        name: server.name,
        reason: "Pi's own mcp.json (or another Ryco server) already defines a server of this name.",
      });
      continue;
    }
    const variable = reexpandedVariable(server);
    if (variable !== undefined) {
      leftOut.push({
        name: server.name,
        reason: `The value of ${variable} starts with "!" or contains "\${", which Pi would run or expand again.`,
      });
      continue;
    }
    taken.add(key);
    servers.push({
      name: server.name,
      config:
        server.type === "stdio"
          ? { command: server.command, args: [...server.args], env: { ...server.env } }
          : { url: server.url, headers: { ...server.headers } },
    });
  }
  return { servers, leftOut };
}

/** True when Pi's `mcp.json` files define a server that would shadow `name`. */
export function piMcpServerShadowed(name: string, configured: ReadonlyArray<string>): boolean {
  const key = piMcpServerKey(name);
  return configured.some((entry) => piMcpServerKey(entry) === key);
}

/** The answer to the extension's session-tools dialog. Holds secret values: never log it. */
export function piSessionToolsResponse(
  id: string,
  servers: ReadonlyArray<PiRegisteredMcpServer>,
): PiRecord {
  return { type: "extension_ui_response", id, value: JSON.stringify(servers) };
}
