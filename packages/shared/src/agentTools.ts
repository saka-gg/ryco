/**
 * Resolution of Ryco's own MCP servers and skill switches (`@ryco/contracts` `agentTools.ts`):
 * node settings, then the project's switches, then the thread's. Shared by the node (session
 * starts, `tools.list`, Agent Control) and clients (the composer's tool menu), so both read the
 * same answer.
 */
import type {
  AgentMcpServerConfig,
  AgentMcpServerTransport,
  AgentToolOverrides,
  AgentToolsDriverSupport,
  AgentToolSwitches,
  ProviderDriverKind,
  ServerSettings,
} from "@ryco/contracts";

export type AgentToolKind = keyof AgentToolOverrides;

type ToolSettings = Pick<ServerSettings, "mcpServers" | "disabledSkills" | "projectAgentTools">;

const skillKey = (name: string) => name.toLowerCase();

export function isSkillDisabled(disabledSkills: ReadonlyArray<string>, name: string): boolean {
  const key = skillKey(name);
  return disabledSkills.some((entry) => skillKey(entry) === key);
}

/** A skill's switch in `switches`, matched ignoring case; undefined inherits. */
function skillSwitch(switches: AgentToolSwitches | undefined, name: string): boolean | undefined {
  if (switches === undefined) return undefined;
  if (Object.hasOwn(switches, name)) return switches[name];
  const key = skillKey(name);
  for (const [entry, on] of Object.entries(switches)) if (skillKey(entry) === key) return on;
  return undefined;
}

function serverSwitch(switches: AgentToolSwitches | undefined, name: string): boolean | undefined {
  return switches !== undefined && Object.hasOwn(switches, name) ? switches[name] : undefined;
}

/** One layer's switch for a server (exact name) or skill (ignoring case); undefined inherits. */
export function agentToolSwitch(
  overrides: AgentToolOverrides | undefined,
  kind: AgentToolKind,
  name: string,
): boolean | undefined {
  return kind === "skills"
    ? skillSwitch(overrides?.skills, name)
    : serverSwitch(overrides?.mcpServers, name);
}

/** One server's state in each layer. */
export interface ResolvedAgentMcpServer {
  readonly name: string;
  readonly config: AgentMcpServerConfig;
  readonly settingsEnabled: boolean;
  /** With the project's switch: what a new thread in the project gets. */
  readonly defaultEnabled: boolean;
  /** With the thread's switch too. */
  readonly enabled: boolean;
}

export interface ResolvedAgentTools {
  readonly mcpServers: ReadonlyArray<ResolvedAgentMcpServer>;
  /** Skill names hidden from the thread's sessions, as written in settings or switches. */
  readonly disabledSkills: ReadonlyArray<string>;
}

export interface AgentSkillState {
  readonly settingsEnabled: boolean;
  readonly defaultEnabled: boolean;
  readonly enabled: boolean;
}

/** A skill's state in each layer, for any name (an unlisted skill is on). */
export function resolveAgentSkill(
  settings: ToolSettings,
  projectId: string | null | undefined,
  threadOverrides: AgentToolOverrides | undefined,
  name: string,
): AgentSkillState {
  const settingsEnabled = !isSkillDisabled(settings.disabledSkills, name);
  const project = projectId ? settings.projectAgentTools[projectId] : undefined;
  const defaultEnabled = skillSwitch(project?.skills, name) ?? settingsEnabled;
  const enabled = skillSwitch(threadOverrides?.skills, name) ?? defaultEnabled;
  return { settingsEnabled, defaultEnabled, enabled };
}

/**
 * The servers and skills a thread's sessions get. A switch for a server the node doesn't define
 * is skipped: switches never define one. Project switches are keyed by id, so they apply
 * without reading the project.
 */
export function resolveAgentTools(
  settings: ToolSettings,
  projectId: string | null | undefined,
  threadOverrides: AgentToolOverrides | undefined,
): ResolvedAgentTools {
  const project = projectId ? settings.projectAgentTools[projectId] : undefined;
  const mcpServers = Object.entries(settings.mcpServers)
    .map(([name, config]) => {
      const settingsEnabled = config.enabled;
      const defaultEnabled = serverSwitch(project?.mcpServers, name) ?? settingsEnabled;
      const enabled = serverSwitch(threadOverrides?.mcpServers, name) ?? defaultEnabled;
      return { name, config, settingsEnabled, defaultEnabled, enabled };
    })
    .toSorted((left, right) => left.name.localeCompare(right.name));
  const names = new Map<string, string>();
  for (const name of [
    ...settings.disabledSkills,
    ...Object.keys(project?.skills ?? {}),
    ...Object.keys(threadOverrides?.skills ?? {}),
  ]) {
    if (!names.has(skillKey(name))) names.set(skillKey(name), name);
  }
  const disabledSkills = [...names.values()]
    .filter((name) => !resolveAgentSkill(settings, projectId, threadOverrides, name).enabled)
    .toSorted();
  return { mcpServers, disabledSkills };
}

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

/**
 * Overrides with one switch set. A switch equal to what the layer below gives (`inheritedOn`) is
 * dropped, so the layer follows that one again instead of pinning today's value.
 */
export function withAgentToolOverride(
  overrides: AgentToolOverrides | undefined,
  kind: AgentToolKind,
  name: string,
  on: boolean,
  inheritedOn: boolean,
): AgentToolOverrides {
  // Skill names match ignoring case, so a change clears every spelling of one.
  const same = (key: string) =>
    kind === "skills" ? skillKey(key) === skillKey(name) : key === name;
  const rest = Object.fromEntries(
    Object.entries(overrides?.[kind] ?? {}).filter(([key]) => !same(key)),
  );
  const switches = on === inheritedOn ? rest : { ...rest, [name]: on };
  const { [kind]: _dropped, ...others } = overrides ?? {};
  return Object.keys(switches).length === 0 ? others : { ...others, [kind]: switches };
}

/** What a row shows for a server: its command line or URL as written, never a secret. */
export function agentMcpServerSummary(transport: AgentMcpServerTransport): string {
  return transport.type === "stdio"
    ? [transport.command, ...transport.args].join(" ")
    : transport.url;
}

// ── Environment variable references ──────────────────────────────────

/** `${NAME}` and `${NAME:-default}` as in Claude Code's .mcp.json, and `${env:NAME}` as in Cursor's. */
const ENVIRONMENT_REFERENCE = /\$\{(?:env:)?([A-Za-z_][A-Za-z0-9_]*)(?::-([^}]*))?\}/g;

/**
 * Whether a value only names environment variables, so it holds no secret: references, with at
 * most an auth scheme such as `Bearer ` in front. A `:-` default or any other literal text may be
 * a secret.
 */
export function namesEnvironmentVariables(value: string): boolean {
  const matches = [...value.matchAll(ENVIRONMENT_REFERENCE)];
  if (matches.length === 0 || matches.some((match) => match[2] !== undefined)) return false;
  return /^(?:[A-Za-z]+ )?$/.test(value.replace(ENVIRONMENT_REFERENCE, ""));
}

function transportValues(transport: AgentMcpServerTransport): ReadonlyArray<string> {
  return transport.type === "stdio"
    ? [transport.command, ...transport.args, ...transport.env.map((variable) => variable.value)]
    : [transport.url, ...transport.headers.map((variable) => variable.value)];
}

/** The environment variables a server names without a default, each once. */
export function environmentReferenceNames(
  transport: AgentMcpServerTransport,
): ReadonlyArray<string> {
  const names = new Set<string>();
  for (const value of transportValues(transport)) {
    for (const match of value.matchAll(ENVIRONMENT_REFERENCE)) {
      if (match[2] === undefined) names.add(match[1]!);
    }
  }
  return [...names];
}

/**
 * `value` with each reference replaced. As in a shell, a default also stands in for an empty
 * variable. Names that are unset and have no default are reported in `missing`.
 */
export function expandEnvironmentReferences(
  value: string,
  lookup: (name: string) => string | undefined,
  missing: Set<string>,
): string {
  return value.replace(
    ENVIRONMENT_REFERENCE,
    (_match, name: string, fallback: string | undefined) => {
      const variable = lookup(name);
      if (fallback !== undefined)
        return variable === undefined || variable === "" ? fallback : variable;
      if (variable === undefined) missing.add(name);
      return variable ?? "";
    },
  );
}

// ── Per-driver support ───────────────────────────────────────────────

const unsupported = (driver: string, note: string): AgentToolsDriverSupport => ({
  driver: driver as ProviderDriverKind,
  mcpServers: "unsupported",
  skills: "unsupported",
  note,
});

/**
 * Which drivers apply Ryco's servers and skill switches to one thread's sessions. A driver
 * whose MCP configuration is shared by every thread (OpenCode's is per directory) gets none,
 * rather than leaking one thread's servers into another's.
 */
export const AGENT_TOOLS_DRIVER_SUPPORT: ReadonlyArray<AgentToolsDriverSupport> = [
  { driver: "claudeAgent" as ProviderDriverKind, mcpServers: "session", skills: "session" },
  { driver: "codex" as ProviderDriverKind, mcpServers: "session", skills: "session" },
  { driver: "copilot" as ProviderDriverKind, mcpServers: "session", skills: "session" },
  {
    driver: "cursor" as ProviderDriverKind,
    mcpServers: "session",
    skills: "unsupported",
    note: "Cursor gets URL servers only when its agent advertises them, and has no way to hide one skill.",
  },
  {
    driver: "acpRegistry" as ProviderDriverKind,
    mcpServers: "session",
    skills: "unsupported",
    note: "ACP agents get URL servers only when they advertise them, and have no way to hide one skill.",
  },
  unsupported(
    "opencode",
    "OpenCode's MCP servers and skills are configured per directory and shared by every thread there, so Ryco adds none.",
  ),
  unsupported("grok", "Grok has no per-session MCP or skill configuration."),
  unsupported("antigravity", "Antigravity has no per-session MCP or skill configuration."),
  unsupported("devin", "Ryco does not pass MCP servers or skill switches to Devin sessions yet."),
  unsupported("pi", "Pi has no per-session MCP or skill configuration Ryco can use."),
];

export function agentToolsSupportForDriver(driver: string): AgentToolsDriverSupport {
  return (
    AGENT_TOOLS_DRIVER_SUPPORT.find((entry) => entry.driver === driver) ??
    unsupported(driver, "This provider has no per-session MCP or skill configuration Ryco can use.")
  );
}

/**
 * Why an agent may not write `config` (Agent Control): a variable that holds a value instead of
 * naming environment variables, a sensitive or redacted variable, or a URL carrying a user name
 * or password. Undefined when it only names where the secrets are.
 */
export function agentWrittenMcpServerProblem(config: AgentMcpServerConfig): string | undefined {
  const transport = config.transport;
  const variables = transport.type === "stdio" ? transport.env : transport.headers;
  const what = transport.type === "stdio" ? "environment variable" : "header";
  for (const variable of variables) {
    if (variable.sensitive || variable.valueRedacted === true) {
      return `The ${what} ${variable.name} cannot be sensitive: name the environment variable that holds it, like \${${variable.name.toUpperCase().replace(/[^A-Z0-9_]/g, "_")}}.`;
    }
    if (!namesEnvironmentVariables(variable.value)) {
      return `The ${what} ${variable.name} must only name environment variables, like \${API_KEY} or "Bearer \${API_KEY}", never hold a value.`;
    }
  }
  if (transport.type === "http") {
    try {
      const url = new URL(transport.url.replace(ENVIRONMENT_REFERENCE, "x"));
      if (url.username || url.password) return "The URL cannot carry a user name or password.";
      if (url.protocol !== "https:" && url.protocol !== "http:")
        return "The URL must be http or https.";
    } catch {
      return "The URL is not valid.";
    }
  }
  return undefined;
}
