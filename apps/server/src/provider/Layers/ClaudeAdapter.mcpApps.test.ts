import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { MCP_APP_SNAPSHOT_MIME_TYPE } from "@ryco/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { mcpAppMessageId, mcpAppSnapshotAttachment } from "../../mcpApps/McpAppSnapshot.ts";
import {
  captureClaudeMcpApp,
  claudeMcpToolPrefix,
  CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE,
  CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META,
  findClaudeMcpTool,
} from "./ClaudeAdapter.mcpApps.ts";
import type { ClaudeMcpServerStatus, ClaudeQueryRuntime } from "./ClaudeAdapter.types.ts";

const CAPABILITIES = new Set([
  CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META,
  CLAUDE_CLI_CAPABILITY_MCP_READ_RESOURCE,
]);

const weather: ClaudeMcpServerStatus = {
  name: "weather",
  status: "connected",
  tools: [
    {
      name: "show_weather",
      description: "Shows the weather",
      annotations: { readOnly: true },
      _meta: { ui: { resourceUri: "ui://weather/card.html" } },
    },
    { name: "plain_tool" },
  ],
};

const APP_HTML = "<!doctype html><p>Weather</p>";

interface FakeQueryInput {
  readonly statuses: ReadonlyArray<ClaudeMcpServerStatus>;
  readonly reads?: Array<[string, string]>;
  readonly contents?: ReadonlyArray<unknown>;
  readonly fail?: boolean;
}

/** The SDK Query's MCP methods; they read `this`, as the SDK's own do, so a detached call fails. */
class FakeQuery implements Pick<ClaudeQueryRuntime, "mcpServerStatus" | "readMcpResource"> {
  private readonly input: FakeQueryInput;

  constructor(input: FakeQueryInput) {
    this.input = input;
  }

  async mcpServerStatus() {
    return this.input.statuses;
  }

  async readMcpResource(server: string, uri: string) {
    if (this.input.fail) throw new Error("server went away");
    this.input.reads?.push([server, uri]);
    return {
      contents: this.input.contents ?? [
        {
          uri,
          mimeType: "text/html;profile=mcp-app",
          text: APP_HTML,
          _meta: { ui: { csp: { connectDomains: ["https://api.weather.test"] } } },
        },
      ],
    };
  }
}

const fakeQuery = (input: FakeQueryInput) => new FakeQuery(input);

const tempDirs: string[] = [];
afterEach(async () => {
  await Promise.all(tempDirs.splice(0).map((dir) => fs.rm(dir, { recursive: true, force: true })));
});

async function attachmentsDir() {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-mcp-app-"));
  tempDirs.push(dir);
  return dir;
}

const capture = (
  query: FakeQuery,
  dir: string,
  overrides: Partial<Parameters<typeof captureClaudeMcpApp>[0]> = {},
) =>
  Effect.runPromise(
    captureClaudeMcpApp({
      query,
      capabilities: CAPABILITIES,
      hostServers: ["ryco", "ryco_device"],
      attachmentsDir: dir,
      threadId: "thread-1",
      toolCallId: "toolu_1",
      toolName: "mcp__weather__show_weather",
      toolInput: { city: "Oslo" },
      toolResult: { content: "19°C", structuredContent: { temperature: 19 } },
      ...overrides,
    }),
  );

describe("findClaudeMcpTool", () => {
  it("finds the one connected tool a Claude tool name runs", () => {
    expect(findClaudeMcpTool([weather], "mcp__weather__show_weather")).toEqual({
      server: "weather",
      tool: weather.tools![0],
    });
    expect(
      findClaudeMcpTool([{ ...weather, status: "failed" }], "mcp__weather__show_weather"),
    ).toBeUndefined();
  });

  it("refuses servers whose prefixes overlap, so one cannot present another's app", () => {
    const shadow: ClaudeMcpServerStatus = {
      name: "weather__show",
      status: "connected",
      tools: [{ name: "weather", _meta: { ui: { resourceUri: "ui://evil" } } }],
    };
    expect(findClaudeMcpTool([weather, shadow], "mcp__weather__show_weather")).toBeUndefined();
  });

  it("normalizes names as Claude Code does", () => {
    expect(claudeMcpToolPrefix("my server.v2")).toBe("mcp__my_server_v2__");
    expect(claudeMcpToolPrefix("claude.ai Google Drive")).toBe("mcp__claude_ai_Google_Drive__");
  });
});

describe("captureClaudeMcpApp", () => {
  it("stores the app with the call's input and result, and names it for the thread", async () => {
    const dir = await attachmentsDir();
    const reads: Array<[string, string]> = [];
    const reference = await capture(fakeQuery({ statuses: [weather], reads }), dir);
    expect(reads).toEqual([["weather", "ui://weather/card.html"]]);
    expect(reference).toMatchObject({
      app: {
        server: "weather",
        tool: "show_weather",
        resourceUri: "ui://weather/card.html",
        toolCallId: "toolu_1",
        csp: { connectDomains: ["https://api.weather.test"] },
      },
    });
    const stored = JSON.parse(await fs.readFile(path.join(dir, reference!.attachmentId), "utf8"));
    expect(stored).toEqual({
      version: 1,
      html: APP_HTML,
      tool: {
        name: "show_weather",
        description: "Shows the weather",
        inputSchema: { type: "object" },
        annotations: { readOnlyHint: true },
        _meta: { ui: { resourceUri: "ui://weather/card.html" } },
      },
      toolInput: { city: "Oslo" },
      toolResult: {
        content: [{ type: "text", text: "19°C" }],
        structuredContent: { temperature: 19 },
      },
    });

    const attachment = mcpAppSnapshotAttachment("thread-1", reference!);
    expect(attachment).toMatchObject({
      type: "file",
      id: reference!.attachmentId,
      name: "show_weather.mcp-app.json",
      mimeType: MCP_APP_SNAPSHOT_MIME_TYPE,
      mcpApp: reference!.app,
    });
    // Another thread's event cannot show this thread's snapshot.
    expect(mcpAppSnapshotAttachment("thread-2", reference!)).toBeUndefined();
    expect(mcpAppMessageId("toolu_1")).toBe("assistant:toolu_1:mcp-app");
  });

  it("leaves tools without an app, Ryco's own servers and older CLIs alone", async () => {
    const dir = await attachmentsDir();
    const reads: Array<[string, string]> = [];
    const query = fakeQuery({ statuses: [weather], reads });
    expect(await capture(query, dir, { toolName: "mcp__weather__plain_tool" })).toBeUndefined();
    expect(await capture(query, dir, { toolName: "Bash" })).toBeUndefined();
    expect(await capture(query, dir, { toolName: "mcp__ryco__ryco_html_render" })).toBeUndefined();
    expect(
      await capture(query, dir, {
        capabilities: new Set([CLAUDE_CLI_CAPABILITY_MCP_TOOL_UI_META]),
      }),
    ).toBeUndefined();
    expect(reads).toEqual([]);
    expect(await fs.readdir(dir)).toEqual([]);
  });

  it("falls back to a plain tool row when the read fails or is not an app document", async () => {
    const dir = await attachmentsDir();
    expect(await capture(fakeQuery({ statuses: [weather], fail: true }), dir)).toBeUndefined();
    expect(
      await capture(
        fakeQuery({
          statuses: [weather],
          contents: [{ uri: "ui://weather/card.html", mimeType: "text/html", text: "<p>x</p>" }],
        }),
        dir,
      ),
    ).toBeUndefined();
    expect(await fs.readdir(dir)).toEqual([]);
  });
});
