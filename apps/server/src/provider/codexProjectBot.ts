/**
 * Holds a project's bot to reading when it runs on Codex. Commands run in a sandbox that can only
 * read, and nothing can lift it:
 *
 * - The approval policy refuses every request to leave it instead of asking. Only MCP tools may
 *   still ask, since Ryco's own tools do.
 * - A command the person or the project always allows (`prefix_rule` in a `.rules` file) would
 *   otherwise skip Codex's plain read-only sandbox. It stays inside one that also denies reading
 *   something, so the bot gets a permission profile of its own that denies Codex's sign-in file.
 * - Codex adds what a config file says about a profile to what its thread says, so a repository
 *   could widen one it can name. Each session therefore makes up a new name for its profile, and a
 *   thread that does not run under exactly that profile is refused.
 *
 * MCP servers and hooks run outside any sandbox. So the person's and the project's are off, and so
 * are the plugins and apps that bring more. Codex adds a thread's servers to the configured ones
 * and has no switch for all of them, so each configured one is turned off by name.
 *
 * @module codexProjectBot
 */
import { randomUUID } from "node:crypto";

import { Schema } from "effect";
import type * as EffectCodexSchema from "effect-codex-app-server/schema";

import { satisfiesCliVersionRange } from "./cliVersion.ts";
import { PROJECT_BOT_ROLE_INSTRUCTIONS } from "./projectBotRole.ts";

export const CODEX_PROJECT_BOT_APPROVAL_POLICY = {
  granular: {
    mcp_elicitations: true,
    request_permissions: false,
    rules: false,
    sandbox_approval: false,
    skill_approval: false,
  },
} satisfies EffectCodexSchema.V2ThreadStartParams__AskForApproval;

/** A name for a session's permission profile. Its config defines it, and every turn repeats it. */
export const makeCodexProjectBotPermissions = (): string =>
  `ryco_project_bot_${randomUUID().replaceAll("-", "")}`;

/** Older ones don't take a permission profile from a thread's config. */
const CODEX_PROJECT_BOT_VERSIONS = ">=0.156.0";

/** Why this Codex cannot run a bot, from its answer to `initialize`. */
export function codexProjectBotVersionIssue(userAgent: string): string | undefined {
  const version = /\/([^\s]+)/.exec(userAgent)?.[1] ?? "unknown";
  return satisfiesCliVersionRange(version, CODEX_PROJECT_BOT_VERSIONS)
    ? undefined
    : `A project's bot needs Codex ${CODEX_PROJECT_BOT_VERSIONS.slice(2)} or newer, and this is version ${version}. Update Codex and try again.`;
}

const ActivePermissions = Schema.Struct({
  activePermissionProfile: Schema.Struct({
    id: Schema.String,
    extends: Schema.optional(Schema.Null),
  }),
  sandbox: Schema.Struct({ type: Schema.Literal("readOnly") }),
});
const isActivePermissions = Schema.is(ActivePermissions);

/** Whether an opened thread runs under that profile alone and can only read. */
export const isCodexProjectBotThread = (response: unknown, permissions: string): boolean =>
  isActivePermissions(response) && response.activePermissionProfile.id === permissions;

export interface CodexProjectBotSetup {
  /** From `makeCodexProjectBotPermissions`. */
  readonly permissions: string;
  /** The MCP servers in the person's and the project's config. */
  readonly configuredMcpServers: ReadonlyArray<string>;
  /** Codex's sign-in file. It need not exist: that the profile denies a path is what counts. */
  readonly loginFile: string;
}

/** Thread config: read-only, no servers but the ones added to it, no hooks and no subagents. */
export const codexProjectBotConfig = ({
  permissions,
  configuredMcpServers,
  loginFile,
}: CodexProjectBotSetup) => ({
  settings: {
    default_permissions: permissions,
    [`permissions.${permissions}`]: {
      filesystem: { ":root": "read", [loginFile]: "deny" },
    },
    // GPT-6 models have subagents whatever the two `multi_agent` features say.
    "agents.enabled": false,
    "features.apps": false,
    "features.browser_use": false,
    "features.computer_use": false,
    "features.hooks": false,
    "features.in_app_browser": false,
    "features.multi_agent": false,
    "features.multi_agent_v2": false,
    "features.plugins": false,
    "features.skill_mcp_dependency_install": false,
  },
  mcpServers: Object.fromEntries(
    configuredMcpServers.map((name) => [name, { enabled: false }] as const),
  ),
});

/** The names of the MCP servers in a `config/read` answer, from the person's and project's files. */
export function readConfiguredMcpServers(response: unknown): ReadonlyArray<string> {
  const servers = (response as { readonly config?: { readonly mcp_servers?: unknown } } | null)
    ?.config?.mcp_servers;
  return typeof servers === "object" && servers !== null ? Object.keys(servers) : [];
}

/**
 * Carries the bot's instructions with each turn, next to the collaboration mode: for GPT-6 models
 * Codex silently drops what a client says for its "default" mode. Codex adds this text to the
 * conversation once, and again after a compaction took it out.
 */
export const codexProjectBotContext = (instructions: string) => ({
  ryco_project_bot: { kind: "application" as const, value: instructions },
});

/** Codex knows no such mode: it rides on its "default" one, as Ask does. */
export const CODEX_PROJECT_BOT_DEVELOPER_INSTRUCTIONS = `<collaboration_mode># Collaboration Mode: Project bot

You are now this project's bot. Any previous instructions for other modes (e.g. Default, Plan or Ask mode) are no longer active.

Your active mode changes only when new developer instructions with a different \`<collaboration_mode>...</collaboration_mode>\` change it; user requests or tool descriptions do not change mode by themselves.

${PROJECT_BOT_ROLE_INSTRUCTIONS}

Your commands run in a read-only sandbox without network access. Use them to look: list, search and print files, and read Git history. One that would write fails, and asking for more permissions is refused. Do not try it another way.
</collaboration_mode>`;
