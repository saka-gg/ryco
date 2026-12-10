import { describe, expect, it } from "vite-plus/test";

import { defaultHtmlRenderTheme } from "./htmlRender.ts";
import {
  clampMcpAppHeight,
  createMcpAppCallLimiter,
  isMcpAppDocumentMessage,
  MCP_APP_MAX_CALL_ARGUMENTS_BYTES,
  MCP_APP_DEFAULT_HEIGHT,
  MCP_APP_DOCUMENT_MESSAGE,
  MCP_APP_MAX_HTML_BYTES,
  mcpAppContentSecurityPolicy,
  mcpAppHostStyles,
  mcpAppToolCallableByApp,
  mcpAppToolResourceUri,
  mcpAppToolVisibility,
  normalizeMcpCallToolResult,
  prepareMcpAppDocument,
  readMcpAppCsp,
  readMcpAppJsonRpc,
  readMcpAppResourceDocument,
  readMcpAppServerRequest,
} from "./mcpApp.ts";

const MIME = "text/html;profile=mcp-app";

describe("readMcpAppCsp", () => {
  it("keeps only scheme-qualified origins, so a declaration cannot widen the policy", () => {
    expect(
      readMcpAppCsp({
        connectDomains: [
          "https://api.example.com",
          "wss://live.example.com:8443",
          "'self'",
          "*",
          "https:",
          "https://example.com/path",
          "https://a.example.com; script-src *",
          42,
        ],
        resourceDomains: ["https://*.cdn.example.com"],
        frameDomains: "https://not-an-array.example.com",
      }),
    ).toEqual({
      connectDomains: ["https://api.example.com", "wss://live.example.com:8443"],
      resourceDomains: ["https://*.cdn.example.com"],
    });
  });

  it("is undefined when nothing usable is declared", () => {
    expect(readMcpAppCsp(undefined)).toBeUndefined();
    expect(readMcpAppCsp({ connectDomains: ["javascript:alert(1)"] })).toBeUndefined();
  });

  it("caps the number of origins", () => {
    const domains = Array.from({ length: 50 }, (_, index) => `https://d${index}.example.com`);
    expect(readMcpAppCsp({ connectDomains: domains })?.connectDomains).toHaveLength(32);
  });
});

describe("mcpAppContentSecurityPolicy", () => {
  it("defaults to no network, no frames and no base URI, and never allows 'self'", () => {
    const policy = mcpAppContentSecurityPolicy(undefined);
    expect(policy).toBe(
      [
        "default-src 'none'",
        "script-src 'unsafe-inline'",
        "style-src 'unsafe-inline'",
        "img-src data: blob:",
        "font-src data:",
        "media-src data: blob:",
        "connect-src 'none'",
        "frame-src 'none'",
        "object-src 'none'",
        "base-uri 'none'",
        "form-action 'none'",
      ].join("; "),
    );
    expect(policy).not.toContain("'self'");
  });

  it("adds declared origins to their directives and filters them again", () => {
    const policy = mcpAppContentSecurityPolicy({
      connectDomains: ["https://api.example.com", "* 'unsafe-eval'"],
      resourceDomains: ["https://cdn.example.com"],
      frameDomains: ["https://player.example.com"],
    });
    expect(policy).toContain("connect-src https://api.example.com;");
    expect(policy).toContain("script-src 'unsafe-inline' https://cdn.example.com;");
    expect(policy).toContain("img-src data: blob: https://cdn.example.com;");
    expect(policy).toContain("frame-src https://player.example.com;");
    expect(policy).not.toContain("unsafe-eval");
  });
});

describe("mcpAppToolResourceUri", () => {
  it("reads `_meta.ui.resourceUri`, then the deprecated flat key, and only ui:// URIs", () => {
    expect(mcpAppToolResourceUri({ ui: { resourceUri: "ui://weather/card" } })).toBe(
      "ui://weather/card",
    );
    expect(mcpAppToolResourceUri({ "ui/resourceUri": "ui://legacy" })).toBe("ui://legacy");
    expect(mcpAppToolResourceUri({ ui: { resourceUri: "https://example.com" } })).toBeUndefined();
    expect(mcpAppToolResourceUri(undefined)).toBeUndefined();
  });
});

describe("readMcpAppResourceDocument", () => {
  it("takes the first app document for the URI, with its CSP and border preference", () => {
    expect(
      readMcpAppResourceDocument(
        [
          { uri: "ui://other", mimeType: MIME, text: "<p>other</p>" },
          { uri: "ui://card", mimeType: "text/html", text: "<p>plain html</p>" },
          {
            uri: "ui://card",
            mimeType: "text/html; profile=mcp-app",
            text: "<p>app</p>",
            _meta: {
              ui: {
                csp: { connectDomains: ["https://api.example.com", "'self'"] },
                prefersBorder: false,
              },
            },
          },
        ],
        "ui://card",
      ),
    ).toEqual({
      html: "<p>app</p>",
      csp: { connectDomains: ["https://api.example.com"] },
      prefersBorder: false,
    });
  });

  it("decodes a base64 blob as UTF-8", () => {
    const blob = Buffer.from("<p>héllo</p>", "utf8").toString("base64");
    expect(readMcpAppResourceDocument([{ mimeType: MIME, blob }], "ui://card")).toEqual({
      html: "<p>héllo</p>",
    });
  });

  it("refuses a document over the size limit and skips empty ones", () => {
    expect(
      readMcpAppResourceDocument(
        [{ mimeType: MIME, text: "x".repeat(MCP_APP_MAX_HTML_BYTES + 1) }],
        "ui://card",
      ),
    ).toEqual({ tooLarge: true });
    expect(readMcpAppResourceDocument([{ mimeType: MIME, text: "  " }], "ui://card")).toBe(
      undefined,
    );
  });
});

describe("normalizeMcpCallToolResult", () => {
  it("rebuilds a flattened text result as one text block", () => {
    expect(normalizeMcpCallToolResult("19°C")).toEqual({
      content: [{ type: "text", text: "19°C" }],
    });
    expect(
      normalizeMcpCallToolResult({ content: "19°C", structuredContent: { temperature: 19 } }),
    ).toEqual({
      content: [{ type: "text", text: "19°C" }],
      structuredContent: { temperature: 19 },
    });
  });

  it("keeps content blocks, structured content, errors and _meta", () => {
    const content = [{ type: "text", text: "a" }];
    expect(normalizeMcpCallToolResult(content)).toEqual({ content });
    expect(
      normalizeMcpCallToolResult({ content, isError: true, _meta: { trace: "x" }, extra: 1 }),
    ).toEqual({ content, isError: true, _meta: { trace: "x" } });
    expect(normalizeMcpCallToolResult(null)).toEqual({ content: [] });
  });
});

describe("prepareMcpAppDocument", () => {
  const prepare = (html: string, proof = "proof-1") =>
    prepareMcpAppDocument(html, {
      csp: { connectDomains: ["https://api.example.com"] },
      proof,
      appearance: "dark",
    });

  it("puts the policy and the bootstrap ahead of everything the app wrote", () => {
    const html = prepare("<!DOCTYPE html><html><head><script>app()</script></head></html>");
    expect(html.startsWith('<!DOCTYPE html><meta http-equiv="Content-Security-Policy"')).toBe(true);
    expect(html).toContain("connect-src https://api.example.com");
    expect(html).toContain('<meta name="referrer" content="no-referrer">');
    expect(html).toContain('<meta name="color-scheme" content="dark">');
    expect(html.indexOf(MCP_APP_DOCUMENT_MESSAGE)).toBeLessThan(html.indexOf("app()"));
  });

  it("adds a doctype when the app has none", () => {
    expect(prepare("<p>hi</p>").startsWith("<!doctype html><meta")).toBe(true);
  });

  it("keeps a hostile proof inside its script string", () => {
    const html = prepare("<p>hi</p>", '"</script><script>evil()</script>');
    expect(html).not.toContain("</script><script>evil()");
  });
});

describe("isMcpAppDocumentMessage", () => {
  it("needs the document's own proof", () => {
    expect(isMcpAppDocumentMessage({ ryco: MCP_APP_DOCUMENT_MESSAGE, proof: "a" }, "a")).toBe(true);
    expect(isMcpAppDocumentMessage({ ryco: MCP_APP_DOCUMENT_MESSAGE, proof: "b" }, "a")).toBe(
      false,
    );
    expect(isMcpAppDocumentMessage("a", "a")).toBe(false);
  });
});

describe("readMcpAppJsonRpc", () => {
  it("tells requests, notifications and responses apart", () => {
    expect(readMcpAppJsonRpc({ jsonrpc: "2.0", id: 1, method: "ui/initialize" })).toEqual({
      kind: "request",
      id: 1,
      method: "ui/initialize",
      params: undefined,
    });
    expect(
      readMcpAppJsonRpc({ jsonrpc: "2.0", method: "ui/notifications/initialized", params: {} }),
    ).toEqual({ kind: "notification", method: "ui/notifications/initialized", params: {} });
    expect(readMcpAppJsonRpc({ jsonrpc: "2.0", id: "t", result: {} })).toEqual({
      kind: "response",
      id: "t",
    });
  });

  it("drops malformed messages", () => {
    expect(readMcpAppJsonRpc({ id: 1, method: "ui/initialize" })).toBeUndefined();
    expect(readMcpAppJsonRpc({ jsonrpc: "2.0", id: 1.5, method: "ping" })).toBeUndefined();
    expect(readMcpAppJsonRpc({ jsonrpc: "2.0", id: "x".repeat(200), method: "ping" })).toBe(
      undefined,
    );
    expect(readMcpAppJsonRpc({ jsonrpc: "2.0", id: 1 })).toBeUndefined();
    expect(readMcpAppJsonRpc({ jsonrpc: "2.0", method: "" })).toBeUndefined();
  });
});

describe("mcpAppHostStyles", () => {
  it("maps the Ryco theme onto the spec's standardized variables", () => {
    const theme = defaultHtmlRenderTheme("dark");
    const { variables } = mcpAppHostStyles(theme);
    expect(variables["--color-background-primary"]).toBe(theme.variables["--background"]);
    expect(variables["--color-text-primary"]).toBe(theme.variables["--foreground"]);
    expect(variables["--font-sans"]).toBe(theme.variables["--font-sans"]);
    expect(Object.keys(variables).every((name) => !name.startsWith("--background"))).toBe(true);
  });
});

describe("clampMcpAppHeight", () => {
  it("bounds heights and falls back on the default", () => {
    expect(clampMcpAppHeight(10)).toBe(80);
    expect(clampMcpAppHeight(5000)).toBe(2000);
    expect(clampMcpAppHeight(Number.NaN)).toBe(MCP_APP_DEFAULT_HEIGHT);
  });
});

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
  it("reads a tools/call and drops what the host does not relay", () => {
    expect(
      readMcpAppServerRequest("tools/call", {
        name: "refresh",
        arguments: { city: "Oslo" },
        _meta: { progressToken: 1 },
      }),
    ).toEqual({ method: "tools/call", name: "refresh", arguments: { city: "Oslo" } });
    expect(readMcpAppServerRequest("tools/call", { name: "refresh" })).toEqual({
      method: "tools/call",
      name: "refresh",
      arguments: {},
    });
  });

  it("refuses malformed and oversized tool calls", () => {
    expect(readMcpAppServerRequest("tools/call", undefined)).toHaveProperty("invalid");
    expect(readMcpAppServerRequest("tools/call", { name: "" })).toHaveProperty("invalid");
    expect(readMcpAppServerRequest("tools/call", { name: "a", arguments: [1] })).toHaveProperty(
      "invalid",
    );
    expect(
      readMcpAppServerRequest("tools/call", {
        name: "a",
        arguments: { text: "x".repeat(MCP_APP_MAX_CALL_ARGUMENTS_BYTES) },
      }),
    ).toHaveProperty("invalid");
  });

  it("reads only ui:// resources", () => {
    expect(readMcpAppServerRequest("resources/read", { uri: "ui://app/view" })).toEqual({
      method: "resources/read",
      uri: "ui://app/view",
    });
    expect(readMcpAppServerRequest("resources/read", { uri: "file:///etc/passwd" })).toHaveProperty(
      "invalid",
    );
  });

  it("is undefined for any other method", () => {
    expect(readMcpAppServerRequest("resources/list", {})).toBeUndefined();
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
