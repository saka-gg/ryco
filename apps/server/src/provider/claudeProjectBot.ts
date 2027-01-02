/**
 * Holds a project's bot to reading when it runs on Claude Code. Claude Code has no read-only mode
 * that leaves MCP tools usable, so three locks overlap. Against the real CLI
 * (`projectBotRoleCli.test.ts`) nothing gets written with any single one of them missing:
 *
 * - `tools` and `disallowedTools`: the model is not offered a tool that writes or runs a command,
 *   and Claude Code refuses one it runs itself, such as the `!command` lines of slash commands and
 *   skills. These never reach a hook.
 * - `strictMcpConfig`: the person's own MCP servers do not start. They could write anything.
 * - a `PreToolUse` hook that refuses every tool it does not know, which also holds for tools a later
 *   Claude Code adds, and in the mode that never asks.
 *
 * The person's and the project's own hooks are off as well: one that formats files after every answer
 * would change the project for the bot. Ryco's hooks still run.
 *
 * @module claudeProjectBot
 */
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";

import { AGENT_CONTROL_INTERNAL_SERVER_NAME } from "../agentControl/ProviderInjection.ts";
import { PROJECT_BOT_TOOL_REFUSAL } from "./projectBotRole.ts";

/** Claude Code's own tools that only read or ask. It finds Ryco's with `ToolSearch`. */
const READING_TOOLS = [
  "AskUserQuestion",
  "Glob",
  "Grep",
  "Read",
  "ToolSearch",
  "WebFetch",
  "WebSearch",
];

/** Its tools that write, run commands or start agents that could. */
const CHANGING_TOOLS = [
  "Agent",
  "Bash",
  "CronCreate",
  "Edit",
  "EnterWorktree",
  "ExitWorktree",
  "Monitor",
  "NotebookEdit",
  "PowerShell",
  "Skill",
  "Task",
  "Workflow",
  "Write",
];

const RYCO_TOOL_PREFIX = `mcp__${AGENT_CONTROL_INTERNAL_SERVER_NAME}__`;

const refuseOtherTools: HookCallback = async (input) =>
  input.hook_event_name !== "PreToolUse" ||
  READING_TOOLS.includes(input.tool_name) ||
  input.tool_name.startsWith(RYCO_TOOL_PREFIX)
    ? {}
    : {
        hookSpecificOutput: {
          hookEventName: "PreToolUse",
          permissionDecision: "deny",
          permissionDecisionReason: PROJECT_BOT_TOOL_REFUSAL,
        },
      };

/** Claude Code settings for the bot's session. */
export const CLAUDE_PROJECT_BOT_SETTINGS = { disableAllHooks: true };

/** Query options that go over the session's own. */
export const CLAUDE_PROJECT_BOT_OPTIONS = {
  tools: READING_TOOLS,
  disallowedTools: CHANGING_TOOLS,
  strictMcpConfig: true,
} satisfies Options;

export const CLAUDE_PROJECT_BOT_TOOL_HOOK = { hooks: [refuseOtherTools] };

/**
 * Launch arguments of the instance that would offer the bot more tools or another agent, or make a
 * worktree in the project.
 */
const WIDENING_LAUNCH_ARGS: ReadonlySet<string> = new Set([
  "agent",
  "agents",
  "allowed-tools",
  "allowedTools",
  "chrome",
  "mcp-config",
  "tools",
  "worktree",
]);

export const withoutWideningLaunchArgs = <T>(flags: Readonly<Record<string, T>>) =>
  Object.fromEntries(Object.entries(flags).filter(([name]) => !WIDENING_LAUNCH_ARGS.has(name)));
