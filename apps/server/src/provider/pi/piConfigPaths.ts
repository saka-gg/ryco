/**
 * Where Pi keeps its configuration, resolved from an instance's environment the way Pi does
 * (`docs/environment-variables.md` of `@earendil-works/pi-coding-agent`): `PI_CODING_AGENT_DIR`,
 * else `~/.pi/agent`. A leading `~` is the home directory, as Pi expands it.
 *
 * @module piConfigPaths
 */
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

export const PI_AGENT_DIR_ENV = "PI_CODING_AGENT_DIR";

function homeDirectory(environment: NodeJS.ProcessEnv): string {
  const home = environment.HOME?.trim() || environment.USERPROFILE?.trim();
  return home && home.length > 0 ? home : NodeOS.homedir();
}

function expandHome(value: string, environment: NodeJS.ProcessEnv): string {
  if (value === "~") return homeDirectory(environment);
  if (value.startsWith("~/") || value.startsWith("~\\"))
    return NodePath.join(homeDirectory(environment), value.slice(2));
  return value;
}

/** Pi's agent directory (`mcp.json`, `settings.json`, `sessions/`) for this environment. */
export function piAgentDir(environment: NodeJS.ProcessEnv): string {
  const configured = environment[PI_AGENT_DIR_ENV]?.trim();
  return NodePath.resolve(
    configured && configured.length > 0
      ? expandHome(configured, environment)
      : NodePath.join(homeDirectory(environment), ".pi", "agent"),
  );
}

/** The `mcp.json` files Pi reads MCP servers from: the user's, then the project's. */
export function piMcpConfigFiles(
  environment: NodeJS.ProcessEnv,
  cwd: string,
): ReadonlyArray<string> {
  return [
    NodePath.join(piAgentDir(environment), "mcp.json"),
    NodePath.join(cwd, ".pi", "mcp.json"),
  ];
}
