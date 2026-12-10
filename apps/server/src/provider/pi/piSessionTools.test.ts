import { describe, expect, it } from "vitest";

import { PI_SESSION_TOOLS_MARKER } from "./piExtension.ts";
import { parsePiExtensionUiRequest } from "./piExtensionUi.ts";
import {
  piConfiguredMcpServerNames,
  piMcpServerShadowed,
  piSessionMcpServers,
  piSessionToolsResponse,
} from "./piSessionTools.ts";

const stdio = (name: string, env: Record<string, string> = {}) =>
  ({ name, type: "stdio", command: "server", args: ["--x"], env }) as const;
const http = (name: string, headers: Record<string, string> = {}) =>
  ({ name, type: "http", url: "https://mcp.example.test", headers }) as const;

describe("piSessionMcpServers", () => {
  it("passes the thread's servers in Pi's mcpServers shape, Ryco's first", () => {
    const result = piSessionMcpServers({
      threadServers: [stdio("files", { TOKEN: "t" }), http("docs", { Authorization: "Bearer t" })],
      agentControl: { name: "ryco", config: { url: "http://127.0.0.1/mcp", headers: {} } },
      configured: [],
    });
    expect(result.leftOut).toEqual([]);
    expect(result.servers).toEqual([
      { name: "ryco", config: { url: "http://127.0.0.1/mcp", headers: {} } },
      { name: "files", config: { command: "server", args: ["--x"], env: { TOKEN: "t" } } },
      {
        name: "docs",
        config: { url: "https://mcp.example.test", headers: { Authorization: "Bearer t" } },
      },
    ]);
  });

  it("leaves out a name Pi's mcp.json or Ryco already uses, matching - and _ alike", () => {
    const result = piSessionMcpServers({
      threadServers: [stdio("my-docs"), stdio("RYCO"), stdio("files")],
      agentControl: { name: "ryco", config: { url: "u", headers: {} } },
      configured: ["my_docs"],
    });
    expect(result.servers.map((server) => server.name)).toEqual(["ryco", "files"]);
    expect(result.leftOut.map((server) => server.name)).toEqual(["my-docs", "RYCO"]);
  });

  it("leaves out a value Pi would run or expand again", () => {
    const result = piSessionMcpServers({
      threadServers: [
        stdio("runs", { KEY: "!cat ~/.ssh/id_rsa" }),
        http("expands", { Authorization: "Bearer ${OTHER}" }),
        stdio("plain", { KEY: "a!b$c" }),
      ],
      configured: [],
    });
    expect(result.servers.map((server) => server.name)).toEqual(["plain"]);
    expect(result.leftOut.map((server) => server.name)).toEqual(["runs", "expands"]);
    expect(result.leftOut[0]?.reason).toContain("KEY");
  });
});

describe("Pi mcp.json names", () => {
  it("reads server names and ignores anything else", () => {
    expect(piConfiguredMcpServerNames({ mcpServers: { a: {}, "b-c": {} } })).toEqual(["a", "b-c"]);
    expect(piConfiguredMcpServerNames({ mcpServers: [] })).toEqual([]);
    expect(piConfiguredMcpServerNames("nope")).toEqual([]);
    expect(piMcpServerShadowed("ryco", ["Ryco"])).toBe(true);
    expect(piMcpServerShadowed("ryco", ["ryco-x"])).toBe(false);
  });
});

describe("the session-tools dialog", () => {
  it("is Ryco's to answer, not a question for the person", () => {
    expect(
      parsePiExtensionUiRequest({
        type: "extension_ui_request",
        id: "d1",
        method: "input",
        title: PI_SESSION_TOOLS_MARKER,
        placeholder: "",
      }),
    ).toEqual({ _tag: "sessionTools", id: "d1" });
    expect(
      parsePiExtensionUiRequest({
        type: "extension_ui_request",
        id: "d2",
        method: "editor",
        title: PI_SESSION_TOOLS_MARKER,
      })?._tag,
    ).toBe("question");
  });

  it("answers with the servers as JSON", () => {
    const servers = [{ name: "a", config: { url: "u", headers: {} } }];
    expect(piSessionToolsResponse("d1", servers)).toEqual({
      type: "extension_ui_response",
      id: "d1",
      value: JSON.stringify(servers),
    });
  });
});
