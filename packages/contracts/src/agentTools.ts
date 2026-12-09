/**
 * Ryco's own MCP servers and skill switches: servers Ryco adds to every provider session, next
 * to its private `ryco` server, and skills it hides from agents.
 *
 * They are defined once in the node's settings and switched on or off in three layers, the
 * later winning: the setting's own `enabled`, the project's switches, then the thread's. A
 * switch only ever names a server or skill; it never defines one, so thread state never holds a
 * command, URL or secret.
 *
 * These are separate from the servers each provider loads from its own config files (managed in
 * Settings → MCP servers per provider). Ryco never writes a provider's config for these.
 */
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { ProjectId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind, ProviderInstanceId } from "./providerInstance.ts";

/**
 * Lowercase letters, digits, `-` and `_`, starting with a letter: the subset every provider
 * accepts as a server key and tool prefix (Claude names tools `mcp__<server>__<tool>`).
 */
export const AGENT_MCP_SERVER_NAME_PATTERN = /^[a-z][a-z0-9_-]*$/;
export const AGENT_MCP_SERVER_NAME_MAX_CHARS = 48;
/** Ryco's own servers (`ryco`, `ryco_device`, `ryco_agent_control`) all start with it. */
export const AGENT_MCP_RESERVED_NAME_PREFIX = "ryco";
const AGENT_TOOL_SWITCH_NAME_MAX_CHARS = 128;
const AGENT_MCP_VARIABLE_NAME_MAX_CHARS = 256;
const AGENT_MCP_VALUE_MAX_CHARS = 8_192;

export const AgentMcpServerName = TrimmedNonEmptyString.check(
  Schema.isMaxLength(AGENT_MCP_SERVER_NAME_MAX_CHARS),
  Schema.isPattern(AGENT_MCP_SERVER_NAME_PATTERN),
  Schema.makeFilter((name: string) =>
    name.startsWith(AGENT_MCP_RESERVED_NAME_PREFIX)
      ? `Names starting with "${AGENT_MCP_RESERVED_NAME_PREFIX}" are reserved for Ryco.`
      : true,
  ),
);
export type AgentMcpServerName = typeof AgentMcpServerName.Type;

/**
 * An environment variable (stdio) or HTTP header (http). Values may name environment variables
 * as `${NAME}`, `${NAME:-default}` or `${env:NAME}`; Ryco fills them in when a session starts,
 * from its own environment and then the user's login shell, so a key never has to be written
 * into settings. A `sensitive` value is kept in the node's secret store instead of
 * settings.json; clients see it empty with `valueRedacted`, and sending that back keeps it.
 */
export const AgentMcpServerVariable = Schema.Struct({
  name: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_MCP_VARIABLE_NAME_MAX_CHARS)),
  value: Schema.String.check(Schema.isMaxLength(AGENT_MCP_VALUE_MAX_CHARS)).pipe(
    Schema.withDecodingDefault(Effect.succeed("")),
  ),
  sensitive: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(false))),
  valueRedacted: Schema.optionalKey(Schema.Boolean),
});
export type AgentMcpServerVariable = typeof AgentMcpServerVariable.Type;

export const AgentMcpStdioTransport = Schema.Struct({
  type: Schema.Literal("stdio"),
  command: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_MCP_VALUE_MAX_CHARS)),
  args: Schema.Array(Schema.String.check(Schema.isMaxLength(AGENT_MCP_VALUE_MAX_CHARS))).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
  env: Schema.Array(AgentMcpServerVariable).pipe(Schema.withDecodingDefault(Effect.succeed([]))),
});
export type AgentMcpStdioTransport = typeof AgentMcpStdioTransport.Type;

export const AgentMcpHttpTransport = Schema.Struct({
  type: Schema.Literal("http"),
  url: TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_MCP_VALUE_MAX_CHARS)),
  headers: Schema.Array(AgentMcpServerVariable).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type AgentMcpHttpTransport = typeof AgentMcpHttpTransport.Type;

export const AgentMcpServerTransport = Schema.Union([
  AgentMcpStdioTransport,
  AgentMcpHttpTransport,
]);
export type AgentMcpServerTransport = typeof AgentMcpServerTransport.Type;

export const AgentMcpServerConfig = Schema.Struct({
  /** On for new threads before project and thread switches apply. */
  enabled: Schema.Boolean.pipe(Schema.withDecodingDefault(Effect.succeed(true))),
  transport: AgentMcpServerTransport,
});
export type AgentMcpServerConfig = typeof AgentMcpServerConfig.Type;

export const AgentMcpServers = Schema.Record(AgentMcpServerName, AgentMcpServerConfig);
export type AgentMcpServers = typeof AgentMcpServers.Type;

/** Skill names hidden from every agent on this node, matched ignoring case. */
export const DisabledSkills = Schema.Array(
  TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_TOOL_SWITCH_NAME_MAX_CHARS)),
);
export type DisabledSkills = typeof DisabledSkills.Type;

export const AgentToolSwitches = Schema.Record(
  TrimmedNonEmptyString.check(Schema.isMaxLength(AGENT_TOOL_SWITCH_NAME_MAX_CHARS)),
  Schema.Boolean,
);
export type AgentToolSwitches = typeof AgentToolSwitches.Type;

/**
 * Switches by name, for a project or a thread. `true` turns a server or skill on even where the
 * layer below has it off; `false` turns it off. An absent name inherits, and a server the node
 * doesn't define is skipped.
 */
export const AgentToolOverrides = Schema.Struct({
  mcpServers: Schema.optionalKey(AgentToolSwitches),
  skills: Schema.optionalKey(AgentToolSwitches),
});
export type AgentToolOverrides = typeof AgentToolOverrides.Type;

// ── What a provider session receives ─────────────────────────────────

const SessionSecretValue = Schema.Redacted(Schema.String);

/**
 * An enabled server as one provider session gets it: references filled in and stored secrets
 * read. Variable values stay `Redacted` until the driver hands them to the provider, so logs
 * and errors of a session start never show them. Never persisted.
 */
export const ProviderSessionMcpServer = Schema.Struct({
  name: AgentMcpServerName,
  transport: Schema.Union([
    Schema.Struct({
      type: Schema.Literal("stdio"),
      command: Schema.String,
      args: Schema.Array(Schema.String),
      env: Schema.Record(Schema.String, SessionSecretValue),
    }),
    Schema.Struct({
      type: Schema.Literal("http"),
      url: Schema.String,
      headers: Schema.Record(Schema.String, SessionSecretValue),
    }),
  ]),
});
export type ProviderSessionMcpServer = typeof ProviderSessionMcpServer.Type;

export const ProviderSessionAgentTools = Schema.Struct({
  mcpServers: Schema.Array(ProviderSessionMcpServer),
  disabledSkills: Schema.Array(Schema.String),
});
export type ProviderSessionAgentTools = typeof ProviderSessionAgentTools.Type;

// ── Per-driver support ───────────────────────────────────────────────

/** `session`: applied to this thread's sessions only. `unsupported`: not applied at all. */
export const AgentToolsScope = Schema.Literals(["session", "unsupported"]);
export type AgentToolsScope = typeof AgentToolsScope.Type;

export const AgentToolsDriverSupport = Schema.Struct({
  driver: ProviderDriverKind,
  mcpServers: AgentToolsScope,
  /** Only command (stdio) servers: the driver's runtime cannot take URL servers per session. */
  stdioOnly: Schema.optionalKey(Schema.Boolean),
  skills: AgentToolsScope,
  /** Why something is unsupported, for the UI. */
  note: Schema.optionalKey(Schema.String),
});
export type AgentToolsDriverSupport = typeof AgentToolsDriverSupport.Type;

// ── Listing ──────────────────────────────────────────────────────────

export const AgentToolsListInput = Schema.Struct({
  /** What this thread's sessions get, its switches included. */
  threadId: Schema.optional(ThreadId),
  /** Without a thread: what a new thread in this project gets. */
  projectId: Schema.optional(ProjectId),
});
export type AgentToolsListInput = typeof AgentToolsListInput.Type;

export const AgentToolsMcpServer = Schema.Struct({
  name: AgentMcpServerName,
  /** Its command line or URL as written, never a secret. */
  summary: Schema.String,
  transport: Schema.Literals(["stdio", "http"]),
  /** The node setting alone. */
  settingsEnabled: Schema.Boolean,
  /** With the project's switch: what a new thread gets. */
  defaultEnabled: Schema.Boolean,
  /** With the thread's switch too. Equals `defaultEnabled` without a thread. */
  enabled: Schema.Boolean,
  /** Environment variables it names that are not set: a session leaves it out. */
  missingVariables: Schema.Array(Schema.String).pipe(
    Schema.withDecodingDefault(Effect.succeed([])),
  ),
});
export type AgentToolsMcpServer = typeof AgentToolsMcpServer.Type;

export const AgentToolsSkill = Schema.Struct({
  name: Schema.String,
  description: Schema.optionalKey(Schema.String),
  /** The provider instances whose agents can load it. */
  providers: Schema.Array(ProviderInstanceId),
  settingsEnabled: Schema.Boolean,
  defaultEnabled: Schema.Boolean,
  enabled: Schema.Boolean,
});
export type AgentToolsSkill = typeof AgentToolsSkill.Type;

export const AgentToolsList = Schema.Struct({
  mcpServers: Schema.Array(AgentToolsMcpServer),
  skills: Schema.Array(AgentToolsSkill),
  drivers: Schema.Array(AgentToolsDriverSupport),
});
export type AgentToolsList = typeof AgentToolsList.Type;

export class AgentToolsListError extends Schema.TaggedError<AgentToolsListError>()(
  "AgentToolsListError",
  {
    message: TrimmedNonEmptyString,
    cause: Schema.optional(Schema.Defect()),
  },
) {}
