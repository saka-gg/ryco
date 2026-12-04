/**
 * terminalShellProfiles - the shells a node offers its terminals, so a user can open a
 * terminal in another shell than the default one.
 *
 * Windows has several that are genuinely different: PowerShell 7, Windows PowerShell, the
 * Command Prompt, Git Bash and WSL. Other platforms offer no choice yet; their terminals keep
 * starting in the login shell.
 *
 * @module terminalShellProfiles
 */
import { existsSync } from "node:fs";
import path from "node:path";

import type { TerminalShells } from "@ryco/contracts";
import { resolveCommandPath } from "@ryco/shared/shell";

import {
  type ShellCandidate,
  shellCandidateFromCommand,
  windowsCmdPath,
  windowsPowerShellPath,
  windowsSystemRoot,
} from "./terminalShell.ts";

export interface TerminalShellProfileDefinition {
  readonly id: string;
  readonly label: string;
  /** How the shell is started for an interactive session. */
  readonly candidate: ShellCandidate;
}

export interface TerminalShellProfileSet {
  readonly profiles: ReadonlyArray<TerminalShellProfileDefinition>;
  /** The profile a terminal that names none starts in (the terminal manager's default shell). */
  readonly defaultId: string;
}

export interface TerminalShellProfileProbes {
  /** Whether a file exists; `existsSync` by default. */
  readonly exists?: (filePath: string) => boolean;
  /** A command's path on PATH; `resolveCommandPath` by default. */
  readonly resolveCommand?: (command: string) => string | null;
}

const EMPTY_PROFILE_SET: TerminalShellProfileSet = { profiles: [], defaultId: "" };

/** Git for Windows' `bash.exe`, from where `git.exe` is on PATH or the usual install folders. */
function findGitBash(
  env: NodeJS.ProcessEnv,
  exists: (filePath: string) => boolean,
  resolveCommand: (command: string) => string | null,
): string | null {
  const roots: string[] = [];
  const git = resolveCommand("git.exe");
  if (git) {
    // `<root>\cmd\git.exe`, `<root>\bin\git.exe` or `<root>\mingw64\bin\git.exe`.
    let folder = path.win32.dirname(git);
    for (let depth = 0; depth < 3; depth += 1) {
      folder = path.win32.dirname(folder);
      roots.push(folder);
    }
  }
  for (const base of [env.ProgramFiles, env.ProgramW6432, env["ProgramFiles(x86)"]]) {
    if (base?.trim()) roots.push(path.win32.join(base.trim(), "Git"));
  }
  if (env.LOCALAPPDATA?.trim()) {
    roots.push(path.win32.join(env.LOCALAPPDATA.trim(), "Programs", "Git"));
  }
  for (const root of roots) {
    const bash = path.win32.join(root, "bin", "bash.exe");
    if (exists(bash)) return bash;
  }
  return null;
}

/**
 * The shells installed on this node, the default one first among equals. Empty where the node
 * offers no choice (every platform but Windows, or a Windows node with a single shell).
 */
export function resolveTerminalShellProfiles(
  platform: NodeJS.Platform = process.platform,
  env: NodeJS.ProcessEnv = process.env,
  probes: TerminalShellProfileProbes = {},
): TerminalShellProfileSet {
  if (platform !== "win32") return EMPTY_PROFILE_SET;
  const exists = probes.exists ?? existsSync;
  const resolveCommand =
    probes.resolveCommand ?? ((command: string) => resolveCommandPath(command, { platform, env }));
  const candidate = (command: string): ShellCandidate =>
    shellCandidateFromCommand(command, platform) ?? { shell: command };

  const profiles: TerminalShellProfileDefinition[] = [];
  const pwsh = resolveCommand("pwsh.exe");
  if (pwsh) profiles.push({ id: "pwsh", label: "PowerShell 7", candidate: candidate(pwsh) });
  const windowsPowerShell = windowsPowerShellPath(env);
  if (exists(windowsPowerShell)) {
    profiles.push({
      id: "powershell",
      label: "Windows PowerShell",
      candidate: candidate(windowsPowerShell),
    });
  }
  const cmd = windowsCmdPath(env);
  if (exists(cmd)) {
    profiles.push({ id: "cmd", label: "Command Prompt", candidate: candidate(cmd) });
  }
  const gitBash = findGitBash(env, exists, resolveCommand);
  if (gitBash) {
    profiles.push({
      id: "git-bash",
      label: "Git Bash",
      candidate: { shell: gitBash, args: ["--login", "-i"] },
    });
  }
  const wsl = path.win32.join(windowsSystemRoot(env), "System32", "wsl.exe");
  if (exists(wsl)) profiles.push({ id: "wsl", label: "WSL", candidate: { shell: wsl } });

  if (profiles.length < 2) return EMPTY_PROFILE_SET;
  // The terminal manager starts `pwsh.exe` by default and falls back to Windows PowerShell.
  const defaultId = profiles[0]!.id;
  return { profiles, defaultId };
}

/** How long one scan is reused: `server.getConfig` asks on every call. */
const PROFILE_CACHE_TTL_MS = 5 * 60_000;
let cachedProfiles: { readonly at: number; readonly set: TerminalShellProfileSet } | null = null;

/** {@link resolveTerminalShellProfiles} for this process, cached for a few minutes. */
export function readTerminalShellProfiles(): TerminalShellProfileSet {
  const now = Date.now();
  if (cachedProfiles === null || now - cachedProfiles.at >= PROFILE_CACHE_TTL_MS) {
    cachedProfiles = { at: now, set: resolveTerminalShellProfiles() };
  }
  return cachedProfiles.set;
}

/** The profiles as `ServerConfig.terminalShells`; undefined where the node offers no choice. */
export function terminalShellsCapability(set: TerminalShellProfileSet): TerminalShells | undefined {
  if (set.profiles.length < 2) return undefined;
  return {
    profiles: set.profiles.map((profile) => ({ id: profile.id, label: profile.label })),
    defaultId: set.defaultId,
  };
}
