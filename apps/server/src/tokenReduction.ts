import type { AgentTokenMode } from "@ryco/contracts";

import { runProcess } from "./processRunner.ts";

export interface RtkAvailability {
  readonly installed: boolean;
  readonly version?: string | undefined;
  readonly detail?: string | undefined;
}

let rtkAvailabilityCache: Promise<RtkAvailability> | undefined;

function parseRtkVersion(output: string): string | undefined {
  const trimmed = output.trim();
  if (!trimmed) return undefined;
  return trimmed.split(/\s+/).find((part) => /\d+\.\d+/.test(part)) ?? trimmed.split(/\r?\n/)[0];
}

async function loadRtkAvailability(): Promise<RtkAvailability> {
  try {
    const result = await runProcess("rtk", ["--version"], {
      timeoutMs: 3_000,
      maxBufferBytes: 16 * 1024,
      outputMode: "truncate",
    });
    const output = `${result.stdout}\n${result.stderr}`.trim();
    const version = parseRtkVersion(output);
    return {
      installed: true,
      ...(version ? { version } : {}),
    };
  } catch (cause) {
    return {
      installed: false,
      detail: cause instanceof Error ? cause.message : "rtk is not available on PATH.",
    };
  }
}

export function checkRtkAvailability(): Promise<RtkAvailability> {
  rtkAvailabilityCache ??= loadRtkAvailability();
  return rtkAvailabilityCache;
}

export function invalidateRtkAvailabilityCache(): void {
  rtkAvailabilityCache = undefined;
}

export const RTK_RUNTIME_INSTRUCTIONS =
  "Token optimization: RTK is installed. For read-heavy shell commands that commonly produce large output, prefer `rtk <command>` when it preserves the user's intent. This is most useful for git, package-manager, docker, cargo, and broad search commands. Use the raw command when exact byte-for-byte output, interactive behavior, stdin/stdout piping, or tool-specific side effects matter.";

/**
 * What keeps installed token-saving plugins out of one agent session while the node's token saving
 * is off. Each is the tool's own documented switch, set for Ryco's session alone: nothing in the
 * person's provider homes changes, and the plugins keep working outside Ryco.
 *
 * - Caveman: `CAVEMAN_DEFAULT_MODE=off` starts no session with its voice (its INSTALL.md), in
 *   Claude Code and through its Codex hook.
 * - LeanCTX: `LEAN_CTX_DISABLED=1` makes its hooks and shell wrappers do nothing.
 * - RTK: `RTK_DISABLED=1` stops its filter of tool results. Its command hook in Claude Code and
 *   Codex reads the variable only inside a command, so that one goes on
 *   (`rtkHookRemovalCommands` finds it and the settings say so).
 */
const TOKEN_PLUGINS_OFF_ENV: Readonly<Record<string, string>> = {
  CAVEMAN_DEFAULT_MODE: "off",
  LEAN_CTX_DISABLED: "1",
  RTK_DISABLED: "1",
};

/** An agent's environment, with installed token-saving plugins off unless `tokenSaving` is on. */
export function withTokenSavingEnvironment(
  env: NodeJS.ProcessEnv,
  tokenSaving: boolean | undefined,
): NodeJS.ProcessEnv {
  return tokenSaving === false ? { ...env, ...TOKEN_PLUGINS_OFF_ENV } : env;
}

/**
 * The same for Claude Code's plugins, for the settings Ryco passes to one session: they are not
 * loaded at all. A plugin that is not installed is ignored.
 */
export const CLAUDE_TOKEN_PLUGINS_OFF: Readonly<Record<string, false>> = {
  "caveman@caveman": false,
  "token-optimizer@alexgreensh-token-optimizer": false,
};

const TOKEN_MODE_INSTRUCTIONS: Record<AgentTokenMode, string | undefined> = {
  off: undefined,
  balanced:
    "Token mode: balanced. Keep responses focused on the user's objective, avoid restating tool output unless it changes the decision, and prefer targeted file reads or searches over broad dumps. Preserve important caveats, exact errors, file paths, and verification results.",
  aggressive:
    "Token mode: aggressive. Minimize nonessential prose and avoid copying large command, file, or log output into responses. Use targeted searches, small file windows, and summaries by default. Still include exact commands, paths, errors, and decisions when they are needed for correctness or auditability.",
};

export function buildAgentTokenModeInstructions(mode: AgentTokenMode): string | undefined {
  return TOKEN_MODE_INSTRUCTIONS[mode];
}

export function buildTokenReductionInstructions(input: {
  readonly tokenMode: AgentTokenMode;
  readonly rtkInstalled: boolean;
}): string | undefined {
  if (input.tokenMode === "off") {
    return undefined;
  }

  const instructions = [
    buildAgentTokenModeInstructions(input.tokenMode),
    input.rtkInstalled ? RTK_RUNTIME_INSTRUCTIONS : undefined,
  ].filter((value): value is string => value !== undefined && value.trim().length > 0);

  return instructions.length > 0 ? instructions.join("\n\n") : undefined;
}
