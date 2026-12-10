import { describe, expect, it } from "vite-plus/test";

import {
  createMcpAppCallLimiter,
  MCP_APP_MAX_CALL_ARGUMENTS_BYTES,
  mcpAppToolCallableByApp,
  mcpAppToolVisibility,
  readMcpAppServerRequest,
} from "./mcpAppCalls.ts";

describe("mcpAppToolVisibility", () => {
  it("defaults to both audiences when the tool declares none", () => {
    expect(mcpAppToolVisibility(undefined)).toEqual(["model", "app"]);
    expect(mcpAppToolVisibility({ ui: { resourceUri: "ui://a" } })).toEqual(["model", "app"]);
    expect(mcpAppToolCallableByApp({})).toBe(true);
  });

  it("keeps only the audiences the tool lists", () => {
    expect(mcpAppToolVisibility({ ui: { visibility: ["app"] } })).toEqual(["app"]);
    expect(mcpAppToolCallableByApp({ ui: { visibility: ["model"] } })).toBe(false);
    expect(mcpAppToolCallableByApp({ ui: { visibility: [] } })).toBe(false);
  });

  it("grants nothing for a declaration it cannot read", () => {
    expect(mcpAppToolVisibility({ ui: "app" })).toEqual([]);
    expect(mcpAppToolVisibility({ ui: { visibility: "app" } })).toEqual([]);
  });
});

describe("readMcpAppServerRequest", () => {
  it("reads a tool call and drops what the host does not relay", () => {
    expect(
      readMcpAppServerRequest("tool", {
        name: "refresh",
        arguments: { city: "Oslo" },
        _meta: { progressToken: 1 },
      }),
    ).toEqual({ kind: "tool", name: "refresh", arguments: { city: "Oslo" } });
    expect(readMcpAppServerRequest("tool", { name: "refresh" })).toEqual({
      kind: "tool",
      name: "refresh",
      arguments: {},
    });
  });

  it("refuses malformed and oversized tool calls", () => {
    expect(readMcpAppServerRequest("tool", undefined)).toHaveProperty("invalid");
    expect(readMcpAppServerRequest("tool", { name: "" })).toHaveProperty("invalid");
    expect(readMcpAppServerRequest("tool", { name: "a", arguments: [1] })).toHaveProperty(
      "invalid",
    );
    expect(
      readMcpAppServerRequest("tool", {
        name: "a",
        arguments: { text: "x".repeat(MCP_APP_MAX_CALL_ARGUMENTS_BYTES) },
      }),
    ).toHaveProperty("invalid");
  });

  it("reads only ui:// resources", () => {
    expect(readMcpAppServerRequest("resource", { uri: "ui://app/view" })).toEqual({
      kind: "resource",
      uri: "ui://app/view",
    });
    expect(readMcpAppServerRequest("resource", { uri: "file:///etc/passwd" })).toHaveProperty(
      "invalid",
    );
  });
});

describe("createMcpAppCallLimiter", () => {
  it("bounds the calls running at once", () => {
    const limiter = createMcpAppCallLimiter({ maxConcurrent: 2, maxPerMinute: 10 });
    const first = limiter.start();
    expect(limiter.start()).toBeDefined();
    expect(limiter.start()).toBeUndefined();
    first?.();
    first?.();
    expect(limiter.start()).toBeDefined();
    expect(limiter.start()).toBeUndefined();
  });

  it("bounds the calls started per minute", () => {
    let now = 0;
    const limiter = createMcpAppCallLimiter({ now: () => now, maxConcurrent: 10, maxPerMinute: 2 });
    limiter.start()?.();
    limiter.start()?.();
    expect(limiter.start()).toBeUndefined();
    now = 60_000;
    expect(limiter.start()).toBeDefined();
  });
});
