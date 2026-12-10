/**
 * Where a Pi instance keeps its sessions, resolved the way Pi 1.9 resolves it, for the local
 * history import (reached only through `ProviderSourceLayout.ts`, which loads on first use).
 *
 * Pi's precedence: `PI_CODING_AGENT_SESSION_DIR`, else the `sessionDir` setting in
 * `<agentDir>/settings.json`, else `<agentDir>/sessions`, where the agent directory is
 * `piAgentDir` (`PI_CODING_AGENT_DIR` or `~/.pi/agent`). A custom session directory holds its sessions flat;
 * the default one groups them per working directory (`--<encoded cwd>--`). Only the user-level
 * settings are read: a project's own `.pi/settings.json` cannot name a store, and a relative
 * `sessionDir` (Pi resolves it against each project folder) falls back to the default store.
 *
 * @module piSessionStore
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import * as OS from "node:os";
import * as Path from "node:path";

import { piAgentDir } from "./piConfigPaths.ts";

export interface PiSessionStore {
  /** The session directory, absolute but not yet resolved to its real path. */
  readonly root: string;
  /** A custom session directory keeps every session directly inside it. */
  readonly custom: boolean;
}

const SETTINGS_MAX_BYTES = 1024 * 1024;

function expandHome(value: string, home: string): string {
  if (value === "~") return home;
  if (value.startsWith("~/") || value.startsWith("~\\")) return Path.join(home, value.slice(2));
  return value;
}

async function readSessionDirSetting(file: string): Promise<string | undefined> {
  let handle;
  try {
    handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0));
  } catch (error) {
    if ((error as { code?: unknown }).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.size > SETTINGS_MAX_BYTES)
      throw new Error("Pi settings are not a readable file.");
    const settings: unknown = JSON.parse(await handle.readFile("utf8"));
    const value =
      settings !== null && typeof settings === "object" && !Array.isArray(settings)
        ? (settings as Record<string, unknown>).sessionDir
        : undefined;
    return typeof value === "string" && value.trim() ? value.trim() : undefined;
  } finally {
    await handle.close();
  }
}

/** The instance's session store; `environment` is the instance's merged over the node's. */
export async function resolvePiSessionStore(
  environment: NodeJS.ProcessEnv,
): Promise<PiSessionStore> {
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim() || OS.homedir();
  // Pi resolves a relative session directory against the folder it runs in, so it names no
  // one store: the variable is refused, the setting falls back to the default store.
  const absolute = (value: string) => {
    const expanded = expandHome(value.trim(), home);
    return Path.isAbsolute(expanded) ? Path.resolve(expanded) : undefined;
  };
  const variable = environment.PI_CODING_AGENT_SESSION_DIR?.trim();
  if (variable) {
    const root = absolute(variable);
    if (root === undefined) throw new Error("PI_CODING_AGENT_SESSION_DIR must be absolute.");
    return { root, custom: true };
  }
  const agentDir = piAgentDir(environment);
  if (agentDir === undefined) throw new Error("PI_CODING_AGENT_DIR must be absolute.");
  const setting = await readSessionDirSetting(Path.join(agentDir, "settings.json"));
  const root = setting === undefined ? undefined : absolute(setting);
  return root === undefined
    ? { root: Path.join(agentDir, "sessions"), custom: false }
    : { root, custom: true };
}

/** Pi's per-folder directory name under the default store: `--<cwd without its root, / \ : as ->--`. */
export function piEncodedCwd(cwd: string): string {
  return `--${cwd.replace(/^[/\\]/, "").replace(/[/\\:]/g, "-")}--`;
}

/** The directory Pi writes a new session for `cwd` into; `root` is the store's real path. */
export function piSessionDirectory(
  store: Pick<PiSessionStore, "custom">,
  root: string,
  cwd: string,
): string {
  return store.custom ? root : Path.join(root, piEncodedCwd(cwd));
}
