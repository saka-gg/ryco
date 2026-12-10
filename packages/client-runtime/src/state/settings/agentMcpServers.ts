/**
 * The editor for Ryco's own MCP servers (`ServerSettings.mcpServers`, `@ryco/contracts`
 * `agentTools.ts`): a form per server, the settings patches it writes, and the project
 * switches. Sensitive values follow the provider-instance environment contract: the node
 * returns them empty with `valueRedacted`, and sending that back unchanged keeps the stored
 * secret.
 */
import type {
  AgentMcpServerConfig,
  AgentMcpServerVariable,
  AgentToolOverrides,
  ServerSettings,
  ServerSettingsPatch,
} from "@ryco/contracts";
import {
  AGENT_MCP_RESERVED_NAME_PREFIX,
  AGENT_MCP_SERVER_NAME_MAX_CHARS,
  AgentMcpServerName,
} from "@ryco/contracts/agent-tools";
import {
  namesEnvironmentVariables,
  normalizeAgentToolOverrides,
  withAgentToolOverride,
  type AgentToolKind,
} from "@ryco/shared/agentTools";
import * as Schema from "effect/Schema";

const isServerName = Schema.is(AgentMcpServerName);
const RESERVED_NAME_PREFIX = AGENT_MCP_RESERVED_NAME_PREFIX;
const ENVIRONMENT_VARIABLE_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
/** Names whose literal value is likely a credential. */
const SECRET_LIKE_NAME = /token|secret|key|password|passwd|auth|bearer|credential|cookie/i;

export type AgentMcpVariableKind = "env" | "headers";

export interface AgentMcpVariableDraft {
  readonly id: string;
  readonly name: string;
  readonly value: string;
  readonly sensitive: boolean;
  /** The node holds this value as a stored secret; `value` stays empty until replaced. */
  readonly valueRedacted: boolean;
  /** The name the stored secret is kept under, when there is one. */
  readonly storedSecretName: string | null;
}

export interface AgentMcpServerForm {
  readonly name: string;
  readonly enabled: boolean;
  readonly transport: "stdio" | "http";
  readonly command: string;
  /** One argument per line. */
  readonly argsText: string;
  readonly url: string;
  readonly env: ReadonlyArray<AgentMcpVariableDraft>;
  readonly headers: ReadonlyArray<AgentMcpVariableDraft>;
}

let variableDraftCount = 0;
const nextVariableDraftId = () => `agent-mcp-variable-${variableDraftCount++}`;

export function emptyAgentMcpServerForm(): AgentMcpServerForm {
  return {
    name: "",
    enabled: true,
    transport: "stdio",
    command: "",
    argsText: "",
    url: "",
    env: [],
    headers: [],
  };
}

export function blankAgentMcpVariableDraft(): AgentMcpVariableDraft {
  return {
    id: nextVariableDraftId(),
    name: "",
    value: "",
    sensitive: false,
    valueRedacted: false,
    storedSecretName: null,
  };
}

function variableDraft(variable: AgentMcpServerVariable): AgentMcpVariableDraft {
  const redacted = variable.valueRedacted === true;
  return {
    id: nextVariableDraftId(),
    name: variable.name,
    value: redacted ? "" : variable.value,
    sensitive: variable.sensitive,
    valueRedacted: redacted,
    storedSecretName: redacted ? variable.name : null,
  };
}

export function agentMcpServerFormFromConfig(
  name: string,
  config: AgentMcpServerConfig,
): AgentMcpServerForm {
  const transport = config.transport;
  return transport.type === "stdio"
    ? {
        ...emptyAgentMcpServerForm(),
        name,
        enabled: config.enabled,
        command: transport.command,
        argsText: transport.args.join("\n"),
        env: transport.env.map(variableDraft),
      }
    : {
        ...emptyAgentMcpServerForm(),
        name,
        enabled: config.enabled,
        transport: "http",
        url: transport.url,
        headers: transport.headers.map(variableDraft),
      };
}

/**
 * A typed value replaces a stored secret; clearing it keeps the stored one, as the provider
 * environment editor does.
 */
export function withAgentMcpVariableValue(
  draft: AgentMcpVariableDraft,
  value: string,
): AgentMcpVariableDraft {
  return value.length === 0 && draft.storedSecretName !== null
    ? { ...draft, value: "", valueRedacted: true }
    : { ...draft, value, valueRedacted: false };
}

/**
 * A hint for a value written into settings in plain text that looks like a credential: it
 * should be sensitive or read from the environment. Null when nothing needs saying.
 */
export function agentMcpVariableHint(draft: AgentMcpVariableDraft): string | null {
  if (draft.sensitive || draft.valueRedacted || draft.value.trim().length === 0) return null;
  if (namesEnvironmentVariables(draft.value)) return null;
  if (!SECRET_LIKE_NAME.test(draft.name)) return null;
  return `Stored in plain text. Mark it sensitive, or use \${${environmentNameSuggestion(draft.name)}} to read it from the environment.`;
}

function environmentNameSuggestion(name: string): string {
  const suggestion = name
    .trim()
    .replace(/[^A-Za-z0-9_]+/g, "_")
    .toUpperCase();
  return ENVIRONMENT_VARIABLE_NAME.test(suggestion) ? suggestion : "TOKEN";
}

function variableIssue(kind: AgentMcpVariableKind, draft: AgentMcpVariableDraft): string | null {
  const name = draft.name.trim();
  const label = kind === "env" ? "variable" : "header";
  if (name.length === 0) return `Enter a name for each ${label}, or remove the empty one.`;
  if (kind === "env" && !ENVIRONMENT_VARIABLE_NAME.test(name)) {
    return `"${name}": variable names may only use letters, digits and underscores, and cannot start with a digit.`;
  }
  if (kind === "headers" && /[\s:]/.test(name)) {
    return `"${name}": header names cannot contain spaces or colons.`;
  }
  // The stored secret lives under its saved name and only as a secret.
  if (draft.valueRedacted && draft.storedSecretName !== null) {
    if (name !== draft.storedSecretName) {
      return `Enter the value of "${name}" again to rename this stored secret.`;
    }
    if (!draft.sensitive) return `Enter a new value for "${name}" to store it as plain text.`;
  }
  return null;
}

function variablesFromDrafts(
  kind: AgentMcpVariableKind,
  drafts: ReadonlyArray<AgentMcpVariableDraft>,
): { readonly variables: AgentMcpServerVariable[] } | { readonly error: string } {
  const variables: AgentMcpServerVariable[] = [];
  const seen = new Set<string>();
  for (const draft of drafts) {
    // A blank new row is ignored rather than refused.
    if (draft.storedSecretName === null && draft.name.trim() === "" && draft.value === "") {
      continue;
    }
    const issue = variableIssue(kind, draft);
    if (issue !== null) return { error: issue };
    const name = draft.name.trim();
    const key = kind === "headers" ? name.toLowerCase() : name;
    if (seen.has(key)) return { error: `"${name}" is listed twice.` };
    seen.add(key);
    variables.push({
      name,
      value: draft.valueRedacted ? "" : draft.value,
      sensitive: draft.sensitive,
      ...(draft.valueRedacted ? { valueRedacted: true } : {}),
    });
  }
  return { variables };
}

function serverNameIssue(name: string): string | null {
  if (name.length === 0) return "Enter a name for the server.";
  const valid: boolean = isServerName(name);
  if (valid) return null;
  if (name.startsWith(RESERVED_NAME_PREFIX)) {
    return `Names starting with "${RESERVED_NAME_PREFIX}" are reserved for Ryco.`;
  }
  return `Use up to ${AGENT_MCP_SERVER_NAME_MAX_CHARS} lowercase letters, digits, - and _, starting with a letter.`;
}

export type AgentMcpServerFormResult =
  | { readonly ok: true; readonly name: string; readonly config: AgentMcpServerConfig }
  | { readonly ok: false; readonly error: string };

/**
 * The server a form describes. `existingNames` are the node's other servers: a new server
 * cannot take one of their names.
 */
export function agentMcpServerConfigFromForm(
  form: AgentMcpServerForm,
  options: { readonly existingNames: ReadonlyArray<string>; readonly editing: boolean },
): AgentMcpServerFormResult {
  const name = form.name.trim();
  const nameIssue = serverNameIssue(name);
  if (nameIssue !== null) return { ok: false, error: nameIssue };
  if (!options.editing && options.existingNames.includes(name)) {
    return { ok: false, error: `A server named "${name}" already exists.` };
  }
  if (form.transport === "stdio") {
    const command = form.command.trim();
    if (command.length === 0) return { ok: false, error: "Enter the command that starts it." };
    const env = variablesFromDrafts("env", form.env);
    if ("error" in env) return { ok: false, error: env.error };
    const args = form.argsText
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);
    return {
      ok: true,
      name,
      config: {
        enabled: form.enabled,
        transport: { type: "stdio", command, args, env: env.variables },
      },
    };
  }
  const url = form.url.trim();
  if (url.length === 0) return { ok: false, error: "Enter the server's URL." };
  if (!/^https?:\/\//i.test(url) && !url.startsWith("${")) {
    return { ok: false, error: "The URL must start with http:// or https://." };
  }
  const headers = variablesFromDrafts("headers", form.headers);
  if ("error" in headers) return { ok: false, error: headers.error };
  return {
    ok: true,
    name,
    config: { enabled: form.enabled, transport: { type: "http", url, headers: headers.variables } },
  };
}

// ── Settings patches ─────────────────────────────────────────────────

/** Adds or replaces one server whole. */
export function agentMcpServerUpsertPatch(
  name: string,
  config: AgentMcpServerConfig,
): ServerSettingsPatch {
  return { mcpServers: { [name]: config } };
}

/** Removes one server and its stored secrets. */
export function agentMcpServerRemovePatch(name: string): ServerSettingsPatch {
  return { mcpServers: { [name]: null } };
}

/**
 * "On for new threads": the server sent back as the node returned it, so its redacted secrets
 * are kept.
 */
export function agentMcpServerEnabledPatch(
  name: string,
  config: AgentMcpServerConfig,
  enabled: boolean,
): ServerSettingsPatch {
  return { mcpServers: { [name]: { ...config, enabled } } };
}

/** The disabled skill list with one name added or removed, ignoring case. */
export function disabledSkillsWith(
  disabledSkills: ReadonlyArray<string>,
  name: string,
  disabled: boolean,
): ReadonlyArray<string> {
  const trimmed = name.trim();
  const key = trimmed.toLowerCase();
  const rest = disabledSkills.filter((entry) => entry.toLowerCase() !== key);
  return disabled && trimmed.length > 0 ? [...rest, trimmed].toSorted() : rest;
}

// ── Project switches ─────────────────────────────────────────────────

/** A project's switches as settings hold them. */
export function projectAgentToolOverrides(
  settings: Pick<ServerSettings, "projectAgentTools">,
  projectId: string,
): AgentToolOverrides | undefined {
  return settings.projectAgentTools[projectId];
}

/**
 * The patch that sets one project switch. A switch equal to the node setting (`settingsOn`) is
 * dropped, so the project follows the setting again; no switch left clears the project.
 */
export function projectAgentToolPatch(input: {
  readonly settings: Pick<ServerSettings, "projectAgentTools">;
  readonly projectId: string;
  readonly kind: AgentToolKind;
  readonly name: string;
  readonly on: boolean;
  readonly settingsOn: boolean;
}): ServerSettingsPatch {
  const next = normalizeAgentToolOverrides(
    withAgentToolOverride(
      projectAgentToolOverrides(input.settings, input.projectId),
      input.kind,
      input.name,
      input.on,
      input.settingsOn,
    ),
  );
  return { projectAgentTools: { [input.projectId]: next ?? null } };
}
