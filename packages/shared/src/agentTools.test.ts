import { describe, expect, it } from "vite-plus/test";
import type { AgentMcpServerConfig, ServerSettings } from "@ryco/contracts";

import {
  agentToolsSupportForDriver,
  agentToolSwitch,
  agentWrittenMcpServerProblem,
  environmentReferenceNames,
  expandEnvironmentReferences,
  namesEnvironmentVariables,
  resolveAgentTools,
  withAgentToolOverride,
} from "./agentTools.ts";

const stdio = (enabled: boolean): AgentMcpServerConfig => ({
  enabled,
  transport: { type: "stdio", command: "npx", args: ["-y", "server"], env: [] },
});

const settings = (
  overrides: Partial<Pick<ServerSettings, "mcpServers" | "disabledSkills" | "projectAgentTools">>,
): Pick<ServerSettings, "mcpServers" | "disabledSkills" | "projectAgentTools"> => ({
  mcpServers: {},
  disabledSkills: [],
  projectAgentTools: {},
  ...overrides,
});

describe("resolveAgentTools", () => {
  it("applies node, project and thread switches in that order", () => {
    const resolved = resolveAgentTools(
      settings({
        mcpServers: { docs: stdio(true), search: stdio(false), tracker: stdio(true) },
        projectAgentTools: { p1: { mcpServers: { docs: false, search: true } } },
      }),
      "p1",
      { mcpServers: { docs: true, tracker: false, unknown: true } },
    );
    expect(
      resolved.mcpServers.map(({ name, settingsEnabled, defaultEnabled, enabled }) => ({
        name,
        settingsEnabled,
        defaultEnabled,
        enabled,
      })),
    ).toEqual([
      { name: "docs", settingsEnabled: true, defaultEnabled: false, enabled: true },
      { name: "search", settingsEnabled: false, defaultEnabled: true, enabled: true },
      { name: "tracker", settingsEnabled: true, defaultEnabled: true, enabled: false },
    ]);
  });

  it("hides skills ignoring case, and a later layer turns one back on", () => {
    const resolved = resolveAgentTools(
      settings({
        disabledSkills: ["Deploy", "lint"],
        projectAgentTools: { p1: { skills: { review: false } } },
      }),
      "p1",
      { skills: { LINT: true } },
    );
    expect(resolved.disabledSkills).toEqual(["Deploy", "review"]);
  });

  it("ignores another project's switches", () => {
    const resolved = resolveAgentTools(
      settings({
        mcpServers: { docs: stdio(true) },
        projectAgentTools: { other: { mcpServers: { docs: false } } },
      }),
      "p1",
      undefined,
    );
    expect(resolved.mcpServers[0]?.enabled).toBe(true);
  });
});

describe("withAgentToolOverride", () => {
  it("drops a switch equal to what the layer below gives", () => {
    const on = withAgentToolOverride(undefined, "mcpServers", "docs", false, true);
    expect(on).toEqual({ mcpServers: { docs: false } });
    expect(withAgentToolOverride(on, "mcpServers", "docs", true, true)).toEqual({});
  });

  it("replaces every spelling of a skill", () => {
    expect(
      withAgentToolOverride({ skills: { Deploy: false } }, "skills", "deploy", true, false),
    ).toEqual({ skills: { deploy: true } });
    expect(agentToolSwitch({ skills: { Deploy: false } }, "skills", "DEPLOY")).toBe(false);
  });
});

describe("environment references", () => {
  it("expands names, defaults and env: prefixes, and reports missing ones", () => {
    const missing = new Set<string>();
    const lookup = (name: string) => ({ TOKEN: "t0k", EMPTY: "" })[name];
    expect(
      expandEnvironmentReferences(
        "Bearer ${TOKEN} ${env:TOKEN} ${EMPTY:-fallback} ${GONE:-x} ${GONE}",
        lookup,
        missing,
      ),
    ).toBe("Bearer t0k t0k fallback x ");
    expect([...missing]).toEqual(["GONE"]);
  });

  it("lists names without a default once", () => {
    expect(
      environmentReferenceNames({
        type: "http",
        url: "https://${HOST:-mcp.example}/${PATH_ID}",
        headers: [
          { name: "Authorization", value: "Bearer ${TOKEN}", sensitive: false },
          { name: "X-Again", value: "${TOKEN}", sensitive: false },
        ],
      }),
    ).toEqual(["PATH_ID", "TOKEN"]);
  });

  it("tells a reference from a value", () => {
    expect(namesEnvironmentVariables("${API_KEY}")).toBe(true);
    expect(namesEnvironmentVariables("Bearer ${API_KEY}")).toBe(true);
    expect(namesEnvironmentVariables("${env:A}${B}")).toBe(true);
    expect(namesEnvironmentVariables("sk-live-123")).toBe(false);
    expect(namesEnvironmentVariables("${API_KEY:-sk-live-123}")).toBe(false);
    expect(namesEnvironmentVariables("${API_KEY}sk")).toBe(false);
  });
});

describe("agentWrittenMcpServerProblem", () => {
  const http = (
    headers: Array<{ name: string; value: string; sensitive?: boolean }>,
    url = "https://mcp.example",
  ) =>
    ({
      enabled: true,
      transport: {
        type: "http",
        url,
        headers: headers.map((header) => ({ sensitive: false, ...header })),
      },
    }) as AgentMcpServerConfig;

  it("accepts servers that only name where their secrets are", () => {
    expect(
      agentWrittenMcpServerProblem(http([{ name: "Authorization", value: "Bearer ${TOKEN}" }])),
    ).toBeUndefined();
    expect(agentWrittenMcpServerProblem(http([], "https://${HOST}/mcp"))).toBeUndefined();
  });

  it("refuses a literal or sensitive value and credentials in the URL", () => {
    expect(
      agentWrittenMcpServerProblem(http([{ name: "Authorization", value: "Bearer sk-1" }])),
    ).toContain("must only name environment variables");
    expect(
      agentWrittenMcpServerProblem(
        http([{ name: "Authorization", value: "${TOKEN}", sensitive: true }]),
      ),
    ).toContain("cannot be sensitive");
    expect(agentWrittenMcpServerProblem(http([], "https://user:pw@mcp.example"))).toContain(
      "user name or password",
    );
  });
});

describe("agentToolsSupportForDriver", () => {
  it("applies nothing on OpenCode or an unknown driver", () => {
    expect(agentToolsSupportForDriver("opencode").mcpServers).toBe("unsupported");
    expect(agentToolsSupportForDriver("someday").skills).toBe("unsupported");
    expect(agentToolsSupportForDriver("claudeAgent")).toMatchObject({
      mcpServers: "session",
      skills: "session",
    });
  });

  it("gives Devin the thread's servers per ACP session but no skill switch", () => {
    expect(agentToolsSupportForDriver("devin")).toMatchObject({
      mcpServers: "session",
      skills: "unsupported",
    });
  });
});
