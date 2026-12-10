import * as path from "node:path";

import { describe, expect, it } from "vitest";

import { piAgentDir, piMcpConfigFiles } from "./piConfigPaths.ts";

const home = path.resolve("/home/me");
const project = path.resolve("/work/app");

describe("Pi config paths", () => {
  it("uses ~/.pi/agent, or PI_CODING_AGENT_DIR with ~ expanded", () => {
    expect(piAgentDir({ HOME: home })).toBe(path.join(home, ".pi", "agent"));
    expect(piAgentDir({ HOME: home, PI_CODING_AGENT_DIR: "~/pi" })).toBe(path.join(home, "pi"));
  });

  it("resolves a relative PI_CODING_AGENT_DIR against the session folder only", () => {
    const environment = { HOME: home, PI_CODING_AGENT_DIR: "config/pi" };
    expect(piAgentDir(environment)).toBeUndefined();
    expect(piMcpConfigFiles(environment, project)).toEqual([
      path.join(project, "config", "pi", "mcp.json"),
      path.join(project, ".pi", "mcp.json"),
    ]);
  });
});
