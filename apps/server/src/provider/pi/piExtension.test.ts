import { mkdtemp, mkdir, symlink } from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";

import { afterEach, beforeAll, describe, expect, it } from "vitest";

import {
  PI_APPROVAL_MARKER,
  PI_EXTENSION_SOURCE,
  PI_INTERACTION_MODE_COMMAND,
  PI_PLAN_TOOL,
  PI_RUNTIME_MODE_ENV,
  PI_SESSION_TOOLS_ENV,
  PI_SESSION_TOOLS_MARKER,
} from "./piExtension.ts";

type ToolCallHandler = (
  event: { readonly toolName: string; readonly toolCallId: string; readonly input: unknown },
  ctx: {
    readonly cwd: string;
    readonly signal?: AbortSignal;
    readonly ui: { confirm: (title: string, message: string) => Promise<boolean> };
  },
) => Promise<{ block: true; reason: string } | undefined>;

let register: (pi: unknown) => void;
let workspace: string;

beforeAll(async () => {
  const url = `data:text/javascript;base64,${Buffer.from(PI_EXTENSION_SOURCE).toString("base64")}`;
  register = ((await import(/* @vite-ignore */ url)) as { default: (pi: unknown) => void }).default;
  workspace = await mkdtemp(path.join(os.tmpdir(), "ryco-pi-ext-"));
  await mkdir(path.join(workspace, "src"));
  await symlink(os.tmpdir(), path.join(workspace, "escape"));
});

afterEach(() => {
  delete process.env[PI_RUNTIME_MODE_ENV];
  delete process.env[PI_SESSION_TOOLS_ENV];
});

type Handler = (event: unknown, ctx: unknown) => Promise<unknown>;

/** A fuller fake Pi: commands, tools, active tools, MCP registrations and notices. */
function loadFull(
  options: { readonly registerMcpServer?: boolean; readonly failOn?: string } = {},
) {
  const handlers = new Map<string, Handler>();
  const commands = new Map<string, { handler: (args: string) => Promise<void> }>();
  const tools: Array<{ name: string; defaultActive?: boolean; promptGuidelines?: string[] }> = [];
  let active = ["read", "bash", "edit", "write"];
  const registered: Array<{ name: string; config: unknown }> = [];
  const notices: string[] = [];
  const inputs: string[] = [];
  const asked: string[] = [];
  const pi: Record<string, unknown> = {
    on: (event: string, fn: Handler) => handlers.set(event, fn),
    getAllTools: () =>
      ["read", "bash", "edit", "write"].map((name) => ({
        name,
        sourceInfo: { source: "builtin" },
      })),
    registerTool: (tool: (typeof tools)[number]) => tools.push(tool),
    registerCommand: (name: string, command: { handler: (args: string) => Promise<void> }) =>
      commands.set(name, command),
    getActiveTools: () => [...active],
    setActiveTools: (names: string[]) => {
      active = names;
    },
  };
  if (options.registerMcpServer !== false) {
    pi.registerMcpServer = (name: string, config: unknown) => {
      if (name === options.failOn) throw new Error("invalid config");
      registered.push({ name, config });
    };
  }
  register(pi);
  const ctx = (answer: string | undefined) => ({
    cwd: workspace,
    ui: {
      confirm: async (title: string) => {
        asked.push(title);
        return false;
      },
      input: async (title: string) => {
        inputs.push(title);
        return answer;
      },
      notify: (message: string) => notices.push(message),
    },
  });
  const callTool = (toolName: string, input: unknown = {}) =>
    handlers.get("tool_call")!({ toolName, toolCallId: "call_1", input }, ctx(undefined));
  return {
    handlers,
    commands,
    tools,
    active: () => active,
    registered,
    notices,
    inputs,
    asked,
    ctx,
    callTool,
  };
}

/** Loads the extension into a fake Pi and runs one tool call through its hook. */
async function toolCall(
  mode: string | undefined,
  toolName: string,
  input: unknown,
  answer = false,
  source = "builtin",
) {
  if (mode !== undefined) process.env[PI_RUNTIME_MODE_ENV] = mode;
  let handler: ToolCallHandler | undefined;
  register({
    on: (event: string, fn: ToolCallHandler) => {
      if (event === "tool_call") handler = fn;
    },
    getAllTools: () => [{ name: toolName, sourceInfo: { source } }],
  });
  const asked: Array<{ title: string; message: string }> = [];
  const result = await handler!(
    { toolName, toolCallId: "call_1", input },
    {
      cwd: workspace,
      ui: {
        confirm: async (title, message) => {
          asked.push({ title, message });
          return answer;
        },
      },
    },
  );
  return { result, asked };
}

describe("Ryco's Pi extension", () => {
  it("asks nothing in full access, and treats a missing mode as full access", async () => {
    expect(await toolCall("full-access", "bash", { command: "rm -rf /" })).toEqual({
      result: undefined,
      asked: [],
    });
    expect((await toolCall(undefined, "bash", { command: "ls" })).asked).toEqual([]);
  });

  it("asks before bash, with the marker the adapter looks for, and blocks a refusal", async () => {
    const { result, asked } = await toolCall("approval-required", "bash", { command: "ls" });
    expect(asked[0]?.title).toBe("Allow bash?");
    expect(JSON.parse(asked[0]!.message)).toEqual({
      marker: PI_APPROVAL_MARKER,
      toolName: "bash",
      toolCallId: "call_1",
      input: '{"command":"ls"}',
    });
    expect(result).toEqual({ block: true, reason: "Declined in Ryco: bash did not run." });
    expect((await toolCall("approval-required", "bash", { command: "ls" }, true)).result).toBe(
      undefined,
    );
  });

  it("lets Pi's own read-only tools run, but not a same-named tool from elsewhere", async () => {
    expect((await toolCall("approval-required", "read", { path: "a" })).asked).toEqual([]);
    expect(
      (await toolCall("approval-required", "read", { path: "a" }, false, "extension")).asked,
    ).toHaveLength(1);
  });

  it("auto-accepts edits inside the workspace only", async () => {
    expect((await toolCall("auto-accept-edits", "write", { path: "src/a.ts" })).asked).toEqual([]);
    expect((await toolCall("auto-accept-edits", "edit", { path: "@src/new/b.ts" })).asked).toEqual(
      [],
    );
    expect(
      (await toolCall("auto-accept-edits", "write", { path: "../outside.ts" })).asked,
    ).toHaveLength(1);
    expect(
      (await toolCall("auto-accept-edits", "write", { path: "escape/through-link.ts" })).asked,
    ).toHaveLength(1);
    expect((await toolCall("auto-accept-edits", "write", { path: "~/x" })).asked).toHaveLength(1);
    expect((await toolCall("auto-accept-edits", "bash", { command: "ls" })).asked).toHaveLength(1);
    expect((await toolCall("approval-required", "write", { path: "src/a.ts" })).asked).toHaveLength(
      1,
    );
  });

  it("asks like approval-required in Ryco's auto mode", async () => {
    expect((await toolCall("auto", "edit", { path: "src/a.ts" })).asked).toHaveLength(1);
  });

  it("cuts long tool input", async () => {
    const { asked } = await toolCall("approval-required", "bash", { command: "x".repeat(10_000) });
    const input = (JSON.parse(asked[0]!.message) as { input: string }).input;
    expect(input.length).toBe(4_001);
    expect(input.endsWith("…")).toBe(true);
  });
});

describe("Ryco's Pi extension plan mode", () => {
  it("registers its command and an inactive plan tool", () => {
    const pi = loadFull();
    expect([...pi.commands.keys()]).toEqual([PI_INTERACTION_MODE_COMMAND]);
    expect(pi.tools.map((tool) => [tool.name, tool.defaultActive])).toEqual([
      [PI_PLAN_TOOL, false],
    ]);
    expect(pi.active()).not.toContain(PI_PLAN_TOOL);
  });

  it("blocks file changes, asks for the rest even in full access, and offers the plan tool", async () => {
    process.env[PI_RUNTIME_MODE_ENV] = "full-access";
    const pi = loadFull();
    await pi.commands.get(PI_INTERACTION_MODE_COMMAND)!.handler("plan");
    expect(pi.active()).toContain(PI_PLAN_TOOL);

    expect(await pi.callTool("read", { path: "a" })).toBeUndefined();
    expect(await pi.callTool(PI_PLAN_TOOL, { plan: "1. x" })).toBeUndefined();
    expect(await pi.callTool("write", { path: "src/a.ts" })).toMatchObject({ block: true });
    expect(await pi.callTool("edit", { path: "src/a.ts" })).toMatchObject({ block: true });
    expect(pi.asked).toEqual([]);
    expect(await pi.callTool("bash", { command: "ls" })).toMatchObject({ block: true });
    expect(pi.asked).toEqual(["Allow bash?"]);

    await pi.commands.get(PI_INTERACTION_MODE_COMMAND)!.handler("default");
    expect(pi.active()).not.toContain(PI_PLAN_TOOL);
    expect(await pi.callTool("write", { path: "src/a.ts" })).toBeUndefined();
    expect(await pi.callTool("bash", { command: "ls" })).toBeUndefined();
  });
});

describe("Ryco's Pi extension session MCP servers", () => {
  const servers = [
    {
      name: "ryco",
      config: { url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer x" } },
    },
    { name: "files", config: { command: "files-mcp", args: [], env: {} } },
  ];

  it("asks Ryco only when the session has servers, and registers what Ryco answers", async () => {
    const quiet = loadFull();
    await quiet.handlers.get("session_start")!(
      { reason: "startup" },
      quiet.ctx(JSON.stringify(servers)),
    );
    expect(quiet.inputs).toEqual([]);

    process.env[PI_SESSION_TOOLS_ENV] = "1";
    const pi = loadFull();
    await pi.handlers.get("session_start")!({ reason: "startup" }, pi.ctx(JSON.stringify(servers)));
    expect(pi.inputs).toEqual([PI_SESSION_TOOLS_MARKER]);
    expect(pi.registered).toEqual(servers);
  });

  it("reports a server Pi refuses, and a Pi that cannot register servers", async () => {
    process.env[PI_SESSION_TOOLS_ENV] = "1";
    const failing = loadFull({ failOn: "files" });
    await failing.handlers.get("session_start")!({}, failing.ctx(JSON.stringify(servers)));
    expect(failing.registered.map((server) => server.name)).toEqual(["ryco"]);
    expect(failing.notices).toEqual(["Pi did not add the MCP server files: invalid config"]);

    const old = loadFull({ registerMcpServer: false });
    await old.handlers.get("session_start")!({}, old.ctx(JSON.stringify(servers)));
    expect(old.inputs).toEqual([]);
    expect(old.notices[0]).toContain("cannot add MCP servers");
  });

  it("ignores a cancelled or malformed answer", async () => {
    process.env[PI_SESSION_TOOLS_ENV] = "1";
    const pi = loadFull();
    await pi.handlers.get("session_start")!({}, pi.ctx(undefined));
    await pi.handlers.get("session_start")!({}, pi.ctx("not json"));
    expect(pi.registered).toEqual([]);
  });

  it("never writes a file or sets an environment variable", () => {
    expect(PI_EXTENSION_SOURCE).not.toMatch(
      /writeFile|appendFile|createWriteStream|process\.env\[[^\]]+\]\s*=/,
    );
  });
});
