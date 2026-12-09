import { describe, expect, it } from "vite-plus/test";

import {
  agentMcpServerConfigFromForm,
  agentMcpServerFormFromConfig,
  agentMcpVariableHint,
  blankAgentMcpVariableDraft,
  disabledSkillsWith,
  emptyAgentMcpServerForm,
  projectAgentToolPatch,
  withAgentMcpVariableValue,
} from "./agentMcpServers.ts";

const options = { existingNames: ["github"], editing: false } as const;

describe("agentMcpServerConfigFromForm", () => {
  it("builds a command server, one argument per line", () => {
    const result = agentMcpServerConfigFromForm(
      {
        ...emptyAgentMcpServerForm(),
        name: "fs",
        command: " npx ",
        argsText: "-y\n\n@modelcontextprotocol/server-filesystem\n",
        env: [{ ...blankAgentMcpVariableDraft(), name: "TOKEN", value: "${MY_TOKEN}" }],
      },
      options,
    );
    expect(result).toEqual({
      ok: true,
      name: "fs",
      config: {
        enabled: true,
        transport: {
          type: "stdio",
          command: "npx",
          args: ["-y", "@modelcontextprotocol/server-filesystem"],
          env: [{ name: "TOKEN", value: "${MY_TOKEN}", sensitive: false }],
        },
      },
    });
  });

  it("refuses reserved, invalid and taken names", () => {
    const form = { ...emptyAgentMcpServerForm(), command: "npx" };
    expect(agentMcpServerConfigFromForm({ ...form, name: "ryco_x" }, options)).toMatchObject({
      ok: false,
    });
    expect(agentMcpServerConfigFromForm({ ...form, name: "Bad Name" }, options)).toMatchObject({
      ok: false,
    });
    expect(agentMcpServerConfigFromForm({ ...form, name: "github" }, options)).toEqual({
      ok: false,
      error: 'A server named "github" already exists.',
    });
  });

  it("sends a stored secret back redacted, and refuses to rename it without a value", () => {
    const form = agentMcpServerFormFromConfig("api", {
      enabled: false,
      transport: {
        type: "http",
        url: "https://mcp.example.com",
        headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
      },
    });
    const editing = { existingNames: ["api"], editing: true } as const;
    expect(agentMcpServerConfigFromForm(form, editing)).toMatchObject({
      ok: true,
      config: {
        enabled: false,
        transport: {
          headers: [{ name: "Authorization", value: "", sensitive: true, valueRedacted: true }],
        },
      },
    });
    const renamed = { ...form, headers: [{ ...form.headers[0]!, name: "X-Token" }] };
    expect(agentMcpServerConfigFromForm(renamed, editing)).toMatchObject({ ok: false });
    const replaced = {
      ...renamed,
      headers: [withAgentMcpVariableValue(renamed.headers[0]!, "Bearer new")],
    };
    expect(agentMcpServerConfigFromForm(replaced, editing)).toMatchObject({
      ok: true,
      config: {
        transport: { headers: [{ name: "X-Token", value: "Bearer new", sensitive: true }] },
      },
    });
  });
});

describe("agentMcpVariableHint", () => {
  it("suggests a reference for a plain-text credential only", () => {
    const draft = { ...blankAgentMcpVariableDraft(), name: "api-key", value: "abc" };
    expect(agentMcpVariableHint(draft)).toContain("${API_KEY}");
    expect(agentMcpVariableHint({ ...draft, value: "${API_KEY}" })).toBeNull();
    expect(agentMcpVariableHint({ ...draft, sensitive: true })).toBeNull();
    expect(agentMcpVariableHint({ ...draft, name: "BASE_URL" })).toBeNull();
  });
});

describe("disabledSkillsWith", () => {
  it("adds and removes ignoring case", () => {
    expect(disabledSkillsWith(["Review"], "deploy", true)).toEqual(["Review", "deploy"]);
    expect(disabledSkillsWith(["Review"], "review", false)).toEqual([]);
  });
});

describe("projectAgentToolPatch", () => {
  it("drops a switch equal to the device setting", () => {
    const settings = { projectAgentTools: { p: { mcpServers: { github: false } } } };
    expect(
      projectAgentToolPatch({
        settings,
        projectId: "p",
        kind: "mcpServers",
        name: "github",
        on: true,
        settingsOn: true,
      }),
    ).toEqual({ projectAgentTools: { p: null } });
    expect(
      projectAgentToolPatch({
        settings: { projectAgentTools: {} },
        projectId: "p",
        kind: "skills",
        name: "review",
        on: true,
        settingsOn: false,
      }),
    ).toEqual({ projectAgentTools: { p: { skills: { review: true } } } });
  });
});
