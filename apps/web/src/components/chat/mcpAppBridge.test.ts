import type { McpAppSnapshotDocument } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createMcpAppBridge,
  type McpAppBridgeOptions,
  type McpAppHostContext,
} from "./mcpAppBridge";

const snapshot: McpAppSnapshotDocument = {
  version: 1,
  html: "<p>app</p>",
  tool: { name: "show_weather", inputSchema: { type: "object" } },
  toolInput: { city: "Oslo" },
  toolResult: {
    content: [{ type: "text", text: "19°C" }],
    structuredContent: { city: "Oslo", temperature: 19 },
  },
};

const hostContext: McpAppHostContext = {
  theme: "dark",
  styles: { variables: { "--color-background-primary": "#000" } },
  displayMode: "inline",
  availableDisplayModes: ["inline"],
  containerDimensions: { width: 700, maxHeight: 2000 },
  userAgent: "Ryco",
  platform: "web",
  deviceCapabilities: { touch: false, hover: true },
};

function setup(overrides: Partial<McpAppBridgeOptions> = {}) {
  const sent: Array<Record<string, unknown>> = [];
  const heights: number[] = [];
  const links: string[] = [];
  const messages: unknown[] = [];
  const bridge = createMcpAppBridge({
    snapshot,
    toolCallId: "toolu_1",
    csp: { connectDomains: ["https://api.example.com", "'self'"] },
    hostVersion: "1.2.3",
    hostContext: () => hostContext,
    canSendMessages: true,
    send: (message) => sent.push(message as Record<string, unknown>),
    onContentHeight: (height) => heights.push(height),
    onOpenLink: (request) => links.push(request.url),
    onMessage: (request) => messages.push(request),
    ...overrides,
  });
  const request = (id: number, method: string, params?: unknown) =>
    bridge.receive({ jsonrpc: "2.0", id, method, params });
  const notify = (method: string, params?: unknown) =>
    bridge.receive({ jsonrpc: "2.0", method, params });
  const initialize = () => {
    request(1, "ui/initialize", { protocolVersion: "2026-01-26", appCapabilities: {} });
    notify("ui/notifications/initialized");
  };
  return { bridge, sent, heights, links, messages, request, notify, initialize };
}

describe("createMcpAppBridge", () => {
  it("answers ui/initialize with the host context and only the capabilities it honours", () => {
    const { sent, request } = setup();
    request(1, "ui/initialize", { protocolVersion: "2026-01-26" });
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        id: 1,
        result: {
          protocolVersion: "2026-01-26",
          hostInfo: { name: "Ryco", version: "1.2.3" },
          hostCapabilities: {
            openLinks: {},
            sandbox: { permissions: {}, csp: { connectDomains: ["https://api.example.com"] } },
          },
          hostContext: {
            ...hostContext,
            toolInfo: { id: "toolu_1", tool: snapshot.tool },
          },
        },
      },
    ]);
  });

  it("sends the tool input, then its result, once the app says it is initialized", () => {
    const { sent, request, notify } = setup();
    notify("ui/notifications/initialized");
    expect(sent).toEqual([]);
    request(1, "ui/initialize", {});
    notify("ui/notifications/initialized");
    notify("ui/notifications/initialized");
    expect(sent.slice(1)).toEqual([
      {
        jsonrpc: "2.0",
        method: "ui/notifications/tool-input",
        params: { arguments: { city: "Oslo" } },
      },
      { jsonrpc: "2.0", method: "ui/notifications/tool-result", params: snapshot.toolResult },
    ]);
  });

  it("refuses server requests and anything else it did not advertise", () => {
    const { sent, request, initialize } = setup();
    initialize();
    sent.length = 0;
    request(2, "tools/call", { name: "delete_everything", arguments: {} });
    request(3, "resources/read", { uri: "ui://other" });
    request(4, "ui/update-model-context", { content: [] });
    expect(sent.map((message) => [message.id, (message.error as { code: number }).code])).toEqual([
      [2, -32601],
      [3, -32601],
      [4, -32601],
    ]);
  });

  it("keeps the app inline and answers pings", () => {
    const { sent, request } = setup();
    request(5, "ui/request-display-mode", { mode: "fullscreen" });
    request(6, "ping");
    expect(sent).toEqual([
      { jsonrpc: "2.0", id: 5, result: { mode: "inline" } },
      { jsonrpc: "2.0", id: 6, result: {} },
    ]);
  });

  it("hands valid links and messages to the frame, and refuses the rest itself", () => {
    const { sent, links, messages, request } = setup();
    request(7, "ui/open-link", { url: "https://example.com/docs" });
    request(8, "ui/open-link", { url: "javascript:alert(1)" });
    request(9, "ui/message", { role: "user", content: { type: "text", text: "Pick Oslo" } });
    expect(links).toEqual(["https://example.com/docs"]);
    expect(messages).toEqual([{ id: 9, text: "Pick Oslo" }]);
    expect(sent).toEqual([
      expect.objectContaining({ id: 8, error: expect.objectContaining({ code: -32602 }) }),
    ]);
  });

  it("refuses messages where the app may not send", () => {
    const { sent, messages, request } = setup({ canSendMessages: false });
    request(9, "ui/message", { role: "user", content: [{ type: "text", text: "hi" }] });
    expect(messages).toEqual([]);
    expect(sent).toEqual([expect.objectContaining({ id: 9, error: expect.anything() })]);
  });

  it("reports the app's content height", () => {
    const { heights, notify } = setup();
    notify("ui/notifications/size-changed", { width: 700, height: 412 });
    notify("ui/notifications/size-changed", { height: -1 });
    expect(heights).toEqual([412]);
  });

  it("tells only an initialized app about context changes and teardown, then goes quiet", () => {
    const { bridge, sent, request, initialize } = setup();
    bridge.hostContextChanged({ theme: "light" });
    expect(sent).toEqual([]);
    initialize();
    sent.length = 0;
    bridge.hostContextChanged({ theme: "light" });
    bridge.teardown("closed");
    request(10, "ping");
    expect(sent).toEqual([
      {
        jsonrpc: "2.0",
        method: "ui/notifications/host-context-changed",
        params: { theme: "light" },
      },
      expect.objectContaining({ method: "ui/resource-teardown", params: { reason: "closed" } }),
    ]);
  });
});
