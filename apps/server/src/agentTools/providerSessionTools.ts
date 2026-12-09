/**
 * What drivers share to hand a session's MCP servers (`ProviderSessionStartInput.agentTools`)
 * to their provider. Values are revealed only here, at the hand-off; drivers keep them out of
 * logs (`redactSessionMcpServerValues`).
 *
 * @module agentTools/providerSessionTools
 */
import type { ProviderSessionAgentTools, ProviderSessionMcpServer } from "@ryco/contracts";
import { Redacted } from "effect";

export type RevealedSessionMcpServer =
  | {
      readonly name: string;
      readonly type: "stdio";
      readonly command: string;
      readonly args: ReadonlyArray<string>;
      readonly env: Readonly<Record<string, string>>;
    }
  | {
      readonly name: string;
      readonly type: "http";
      readonly url: string;
      readonly headers: Readonly<Record<string, string>>;
    };

const reveal = (record: Readonly<Record<string, Redacted.Redacted<string>>>) =>
  Object.fromEntries(Object.entries(record).map(([name, value]) => [name, Redacted.value(value)]));

export function revealSessionMcpServer(server: ProviderSessionMcpServer): RevealedSessionMcpServer {
  const transport = server.transport;
  return transport.type === "stdio"
    ? {
        name: server.name,
        type: "stdio",
        command: transport.command,
        args: transport.args,
        env: reveal(transport.env),
      }
    : { name: server.name, type: "http", url: transport.url, headers: reveal(transport.headers) };
}

/**
 * The session's servers, revealed, without any whose name a driver already uses for its own
 * (`reserved`): Ryco's servers win. Names are validated against the reserved `ryco` prefix,
 * so this is a guard, not a policy.
 */
export function sessionMcpServers(
  tools: ProviderSessionAgentTools | undefined,
  reserved: ReadonlyArray<string> = [],
): ReadonlyArray<RevealedSessionMcpServer> {
  if (tools === undefined) return [];
  return tools.mcpServers
    .filter((server) => !reserved.includes(server.name))
    .map(revealSessionMcpServer);
}

export function sessionDisabledSkills(
  tools: ProviderSessionAgentTools | undefined,
): ReadonlyArray<string> {
  return tools?.disabledSkills ?? [];
}

/** The values of the session's server variables, longest first, to scrub from a logged message. */
export function sessionMcpSecretValues(
  tools: ProviderSessionAgentTools | undefined,
): ReadonlyArray<string> {
  if (tools === undefined) return [];
  const values = new Set<string>();
  for (const server of tools.mcpServers) {
    const record =
      server.transport.type === "stdio" ? server.transport.env : server.transport.headers;
    for (const value of Object.values(record)) {
      const revealed = Redacted.value(value);
      // Short values ("1", "true") are settings, not secrets, and would scrub ordinary text.
      if (revealed.length >= 8) values.add(revealed);
    }
  }
  return [...values].toSorted((left, right) => right.length - left.length);
}

const REDACTED = "[REDACTED]";

function scrubText(text: string, secrets: ReadonlyArray<string>): string {
  let result = text;
  for (const secret of secrets)
    if (result.includes(secret)) result = result.split(secret).join(REDACTED);
  return result;
}

/** ACP's `McpServer` variables: `[{ name, value }]` under `env` (stdio) and `headers` (http). */
function redactServerVariables(server: unknown): unknown {
  if (typeof server !== "object" || server === null || Array.isArray(server)) return server;
  const record = server as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key of ["env", "headers"]) {
    const variables = record[key];
    if (!Array.isArray(variables)) continue;
    copy ??= { ...record };
    copy[key] = variables.map((variable: unknown) =>
      typeof variable === "object" && variable !== null && "value" in variable
        ? { ...variable, value: REDACTED }
        : variable,
    );
  }
  return copy ?? server;
}

/**
 * `value` for a log: every `mcpServers` list with its variable values replaced, and the
 * session's secret values (`sessionMcpSecretValues`) scrubbed from every string, which covers a
 * raw protocol line. Copy-on-write; returns `value` itself when nothing changed.
 */
export function redactSessionMcpSecrets(value: unknown, secrets: ReadonlyArray<string>): unknown {
  if (typeof value === "string") return secrets.length > 0 ? scrubText(value, secrets) : value;
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) {
    let copy: Array<unknown> | undefined;
    value.forEach((entry: unknown, index) => {
      const redacted = redactSessionMcpSecrets(entry, secrets);
      if (redacted !== entry) {
        copy ??= value.slice();
        copy[index] = redacted;
      }
    });
    return copy ?? value;
  }
  const record = value as Record<string, unknown>;
  let copy: Record<string, unknown> | undefined;
  for (const key in record) {
    if (!Object.hasOwn(record, key)) continue;
    const entry = record[key];
    const redacted =
      key === "mcpServers" && Array.isArray(entry)
        ? entry.map(redactServerVariables)
        : redactSessionMcpSecrets(entry, secrets);
    if (redacted !== entry) {
      copy ??= { ...record };
      copy[key] = redacted;
    }
  }
  return copy ?? value;
}
