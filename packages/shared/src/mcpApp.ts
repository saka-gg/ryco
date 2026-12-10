/**
 * mcpApp - MCP Apps (SEP-1865, https://github.com/modelcontextprotocol/ext-apps)
 * pieces every Ryco host shares: reading a tool's `ui://` resource and result,
 * the policy and bootstrap an app's document runs under, and the JSON-RPC the
 * app speaks to its host.
 *
 * An app runs in the same frame document as an HTML render
 * (`./htmlRenderFrame`): served from the client's own origin with a `sandbox`
 * policy of its own, so its origin is opaque wherever it is opened, and a
 * strict host policy (the hosted Hub's) is never inherited the way a srcdoc
 * frame would inherit it. The frame document doubles as the spec's sandbox
 * proxy: it says `ui/notifications/sandbox-proxy-ready` and replaces itself
 * with the app's document from `ui/notifications/sandbox-resource-ready`.
 * Because the app then runs in that opaque-origin document itself rather than
 * in a nested same-origin frame, there is no `allow-same-origin` anywhere.
 *
 * @module mcpApp
 */
import type { ChatMcpAppCsp, McpAppCallToolResult } from "@ryco/contracts";
import type { McpAppServerRequest } from "@ryco/contracts/mcp-app-rpc";
import * as Predicate from "effect/Predicate";

import type { HtmlRenderTheme } from "./htmlRender.ts";

export const MCP_APP_PROTOCOL_VERSION = "2026-01-26";
export const MCP_APP_RESOURCE_MIME_TYPE = "text/html;profile=mcp-app";
export const MCP_APP_RESOURCE_SCHEME = "ui://";
/** The largest `ui://` document a host stores, in UTF-8 bytes. */
export const MCP_APP_MAX_HTML_BYTES = 5 * 1024 * 1024;
export const MCP_APP_MIN_HEIGHT = 80;
export const MCP_APP_DEFAULT_HEIGHT = 320;
export const MCP_APP_MAX_HEIGHT = 2000;

const MAX_RESOURCE_URI_CHARS = 4096;
const MAX_DOMAINS = 32;
const MAX_DOMAIN_CHARS = 256;
const MAX_REQUEST_ID_CHARS = 128;
const MAX_METHOD_CHARS = 128;

// Scheme-qualified origins only, with an optional leading subdomain wildcard:
// no paths, keywords ('self', 'unsafe-eval'), schemes alone (`https:`) or
// separators that could add a directive.
const DOMAIN_PATTERN = /^(?:https?|wss?):\/\/(?:\*\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)*(?::\d{1,5})?$/i;

function readDomains(value: unknown): ReadonlyArray<string> | undefined {
  if (!Array.isArray(value)) return undefined;
  const domains = value
    .filter(
      (domain): domain is string =>
        typeof domain === "string" &&
        domain.length <= MAX_DOMAIN_CHARS &&
        DOMAIN_PATTERN.test(domain),
    )
    .slice(0, MAX_DOMAINS);
  return domains.length === 0 ? undefined : domains;
}

const CSP_KEYS = ["connectDomains", "resourceDomains", "frameDomains", "baseUriDomains"] as const;

/** A resource's `_meta.ui.csp`, keeping only well-formed origins; undefined when none are left. */
export function readMcpAppCsp(value: unknown): ChatMcpAppCsp | undefined {
  if (!Predicate.isObject(value)) return undefined;
  const csp: { -readonly [K in (typeof CSP_KEYS)[number]]?: ReadonlyArray<string> } = {};
  for (const key of CSP_KEYS) {
    const domains = readDomains((value as Record<string, unknown>)[key]);
    if (domains !== undefined) csp[key] = domains;
  }
  return Object.keys(csp).length === 0 ? undefined : csp;
}

/** A tool's `_meta.ui.resourceUri`, or the deprecated flat `ui/resourceUri`. */
export function mcpAppToolResourceUri(meta: unknown): string | undefined {
  if (!Predicate.isObject(meta)) return undefined;
  const record = meta as Record<string, unknown>;
  const ui = record.ui;
  const uri =
    (Predicate.isObject(ui) ? (ui as Record<string, unknown>).resourceUri : undefined) ??
    record["ui/resourceUri"];
  return typeof uri === "string" &&
    uri.length <= MAX_RESOURCE_URI_CHARS &&
    uri.startsWith(MCP_APP_RESOURCE_SCHEME)
    ? uri
    : undefined;
}

/** What a `resources/read` of a `ui://` resource holds for a host. */
export type McpAppResourceDocument =
  | {
      readonly html: string;
      readonly csp?: ChatMcpAppCsp;
      readonly prefersBorder?: boolean;
    }
  | { readonly tooLarge: true };

const utf8 = new TextEncoder();

/**
 * The app document among a `resources/read` result's contents: the first item
 * for `uri` with the MCP App media type and non-empty text or base64 blob, with
 * its `_meta.ui` CSP and border preference. Undefined when there is none.
 */
export function readMcpAppResourceDocument(
  contents: ReadonlyArray<unknown>,
  uri: string,
): McpAppResourceDocument | undefined {
  for (const content of contents) {
    if (!Predicate.isObject(content)) continue;
    const item = content as Record<string, unknown>;
    if (item.uri !== undefined && item.uri !== uri) continue;
    const mimeType = typeof item.mimeType === "string" ? item.mimeType : "";
    if (mimeType.replace(/\s+/g, "").toLowerCase() !== MCP_APP_RESOURCE_MIME_TYPE) continue;
    // Bounded before decoding: UTF-8 is at least a string's length, and base64 decodes to 3/4.
    let html: string | undefined;
    if (typeof item.text === "string") {
      if (item.text.length > MCP_APP_MAX_HTML_BYTES) return { tooLarge: true };
      html = item.text;
    } else if (typeof item.blob === "string") {
      if (item.blob.length > Math.ceil(MCP_APP_MAX_HTML_BYTES / 3) * 4) return { tooLarge: true };
      html = decodeBase64Utf8(item.blob);
    }
    if (html === undefined || html.trim() === "") continue;
    if (utf8.encode(html).byteLength > MCP_APP_MAX_HTML_BYTES) return { tooLarge: true };
    const meta = Predicate.isObject(item._meta)
      ? (item._meta as Record<string, unknown>).ui
      : undefined;
    const ui = Predicate.isObject(meta) ? (meta as Record<string, unknown>) : {};
    const csp = readMcpAppCsp(ui.csp);
    return {
      html,
      ...(csp === undefined ? {} : { csp }),
      ...(typeof ui.prefersBorder === "boolean" ? { prefersBorder: ui.prefersBorder } : {}),
    };
  }
  return undefined;
}

function decodeBase64Utf8(blob: string): string | undefined {
  try {
    const binary = atob(blob);
    const bytes = new Uint8Array(binary.length);
    for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
    return new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  } catch {
    return undefined;
  }
}

/**
 * A tool result as an MCP `CallToolResult`. Providers hand it over in several
 * shapes: the result object itself, its content blocks alone, or (a model
 * turn's flattening) the text as one string, which becomes one text block.
 */
export function normalizeMcpCallToolResult(value: unknown): McpAppCallToolResult {
  if (typeof value === "string") return { content: [{ type: "text", text: value }] };
  if (Array.isArray(value)) return { content: value };
  if (!Predicate.isObject(value)) return { content: [] };
  const record = value as Record<string, unknown>;
  const content = record.content;
  return {
    content:
      typeof content === "string"
        ? [{ type: "text", text: content }]
        : Array.isArray(content)
          ? content
          : [],
    ...(record.structuredContent === undefined
      ? {}
      : { structuredContent: record.structuredContent }),
    ...(record.isError === true ? { isError: true } : {}),
    ...(record._meta === undefined ? {} : { _meta: record._meta }),
  };
}

/**
 * The policy an app document runs under: the spec's restrictive default with
 * only the origins its resource declared, and never `'self'`, which would be
 * the client's own origin (its API) rather than the app's. The frame
 * document's own response policy (`HTML_RENDER_FRAME_CONTENT_SECURITY_POLICY`)
 * still applies; a document policy can only tighten it.
 */
export function mcpAppContentSecurityPolicy(csp: ChatMcpAppCsp | undefined): string {
  const safe = readMcpAppCsp(csp);
  const resources = safe?.resourceDomains?.join(" ") ?? "";
  const list = (domains: ReadonlyArray<string> | undefined) =>
    domains === undefined ? "'none'" : domains.join(" ");
  return [
    "default-src 'none'",
    `script-src 'unsafe-inline' ${resources}`.trim(),
    `style-src 'unsafe-inline' ${resources}`.trim(),
    `img-src data: blob: ${resources}`.trim(),
    `font-src data: ${resources}`.trim(),
    `media-src data: blob: ${resources}`.trim(),
    `connect-src ${list(safe?.connectDomains)}`,
    `frame-src ${list(safe?.frameDomains)}`,
    "object-src 'none'",
    `base-uri ${list(safe?.baseUriDomains)}`,
    "form-action 'none'",
  ].join("; ");
}

/** The message an app document's bootstrap posts to hand its host the bridge port. */
export const MCP_APP_DOCUMENT_MESSAGE = "ryco-mcp-app-document";

/** Whether `data` is the bootstrap's port hand-over carrying `proof`. */
export function isMcpAppDocumentMessage(data: unknown, proof: string): boolean {
  return (
    Predicate.isObject(data) &&
    (data as Record<string, unknown>).ryco === MCP_APP_DOCUMENT_MESSAGE &&
    (data as Record<string, unknown>).proof === proof
  );
}

const escapeAttribute = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * Runs first in the app document and binds the host's bridge to it, rather
 * than to the frame's window, which outlives it: a page the app navigates to
 * (or a link a reader follows in it) lands in the same window and could
 * otherwise post as the app and be handed its tool input and result.
 *
 * It hands the host a private `MessageChannel` port. The host sends the app
 * everything over that port, which the bootstrap re-dispatches as a `message`
 * event from `window.parent`, the shape every MCP Apps SDK listens for. The
 * app's own messages still reach the host through `window.parent.postMessage`
 * (no page can be made to send otherwise), so before acting on one the host
 * asks over the port whether this document is still the frame's: the
 * bootstrap answers only while it is, and closes the port when the document
 * goes (`pagehide`) or is replaced in place (`document.open()` drops the
 * document's listeners, which a check event detects). A new document never
 * holds the port, so it never hears the host, and the host never hears it.
 *
 * It also keeps the document's `color-scheme` on the host's theme, so the
 * frame stays transparent over the thread in either appearance.
 */
function documentBootstrap(proof: string): string {
  return `<script>(function(){
var host=window.parent;if(host===window)return;
var channel=new MessageChannel(),port=channel.port1,live=true;
var post=port.postMessage.bind(port),close=port.close.bind(port);
var dispatch=window.dispatchEvent.bind(window),Message=MessageEvent;
var check=new Event("ryco-mcp-app-check"),confirmed=false;
var checkDocument=document.dispatchEvent.bind(document),root=document.documentElement;
document.addEventListener(check.type,function(event){if(event===check)confirmed=true;},true);
if(document.currentScript)document.currentScript.remove();
function stop(){if(!live)return;live=false;try{post({closed:true});}catch(error){}close();}
window.addEventListener("pagehide",function(event){if(event.isTrusted)stop();},true);
function scheme(message){var context=!message||typeof message!=="object"?undefined:message.method==="ui/notifications/host-context-changed"?message.params:message.result&&message.result.hostContext;var theme=context&&context.theme;if(theme==="light"||theme==="dark")root.style.colorScheme=theme;}
port.onmessage=function(event){var data=event.data;if(!live||!data||typeof data!=="object")return;confirmed=false;checkDocument(check);if(!confirmed){stop();return;}
if("alive" in data){post({alive:data.alive});return;}
if("message" in data){scheme(data.message);dispatch(new Message("message",{data:data.message,origin:String(data.origin),source:host}));}};
host.postMessage({ryco:${JSON.stringify(MCP_APP_DOCUMENT_MESSAGE)},proof:${JSON.stringify(proof).replace(/</g, "\\u003c")}},"*",[channel.port2]);
})();</script>`;
}

/**
 * The app's document as its frame receives it: its policy, no referrer, the
 * host's current color scheme and the bridge bootstrap, all ahead of anything
 * the app wrote, so they apply before its first script runs. The tags land at
 * the very start (after a doctype, to keep standards mode), where the parser
 * puts them in the head whatever the app's markup does next.
 */
export function prepareMcpAppDocument(
  html: string,
  options: {
    readonly csp: ChatMcpAppCsp | undefined;
    readonly proof: string;
    readonly appearance: "light" | "dark";
  },
): string {
  const head = [
    `<meta http-equiv="Content-Security-Policy" content="${escapeAttribute(
      mcpAppContentSecurityPolicy(options.csp),
    )}">`,
    '<meta name="referrer" content="no-referrer">',
    `<meta name="color-scheme" content="${options.appearance === "light" ? "light" : "dark"}">`,
    documentBootstrap(options.proof),
  ].join("");
  const doctype = /^﻿?\s*<!doctype[^>]*>/i.exec(html);
  return doctype
    ? `${doctype[0]}${head}${html.slice(doctype[0].length)}`
    : `<!doctype html>${head}${html}`;
}

export function clampMcpAppHeight(height: number): number {
  if (!Number.isFinite(height)) return MCP_APP_DEFAULT_HEIGHT;
  return Math.round(Math.min(MCP_APP_MAX_HEIGHT, Math.max(MCP_APP_MIN_HEIGHT, height)));
}

/** A JSON-RPC message an app posted to its host. */
export type McpAppJsonRpcMessage =
  | {
      readonly kind: "request";
      readonly id: string | number;
      readonly method: string;
      readonly params: unknown;
    }
  | { readonly kind: "notification"; readonly method: string; readonly params: unknown }
  | { readonly kind: "response"; readonly id: string | number };

const validId = (id: unknown): id is string | number =>
  typeof id === "string" ? id.length <= MAX_REQUEST_ID_CHARS : Number.isSafeInteger(id);

/** `data` as a JSON-RPC 2.0 request, notification or response; undefined for anything else. */
export function readMcpAppJsonRpc(data: unknown): McpAppJsonRpcMessage | undefined {
  if (!Predicate.isObject(data)) return undefined;
  const { jsonrpc, id, method, params } = data as Record<string, unknown>;
  if (jsonrpc !== "2.0") return undefined;
  if (typeof method === "string") {
    if (method.length === 0 || method.length > MAX_METHOD_CHARS) return undefined;
    if (id === undefined) return { kind: "notification", method, params };
    return validId(id) ? { kind: "request", id, method, params } : undefined;
  }
  if (method !== undefined || !validId(id)) return undefined;
  const record = data as Record<string, unknown>;
  return "result" in record || "error" in record ? { kind: "response", id } : undefined;
}

// The host's theme in the spec's standardized variables. Only those with a
// faithful counterpart are set; the spec has views fall back on their own
// defaults for the rest.
const HOST_STYLE_VARIABLES: ReadonlyArray<readonly [string, string]> = [
  ["--color-background-primary", "--background"],
  ["--color-background-secondary", "--card"],
  ["--color-background-tertiary", "--muted"],
  ["--color-background-inverse", "--foreground"],
  ["--color-background-danger", "--destructive-surface"],
  ["--color-background-warning", "--warning-surface"],
  ["--color-text-primary", "--foreground"],
  ["--color-text-secondary", "--muted-foreground"],
  ["--color-text-tertiary", "--muted-foreground"],
  ["--color-text-inverse", "--background"],
  ["--color-text-info", "--info-foreground"],
  ["--color-text-danger", "--destructive"],
  ["--color-text-success", "--success"],
  ["--color-text-warning", "--warning"],
  ["--color-border-primary", "--border"],
  ["--color-border-secondary", "--input"],
  ["--color-border-danger", "--destructive"],
  ["--color-ring-primary", "--ring"],
  ["--font-sans", "--font-sans"],
  ["--font-mono", "--font-mono"],
  ["--border-radius-md", "--radius"],
];

/** `hostContext.styles` for a Ryco theme. */
export function mcpAppHostStyles(theme: HtmlRenderTheme): {
  readonly variables: Readonly<Record<string, string>>;
} {
  const variables: Record<string, string> = {};
  for (const [name, source] of HOST_STYLE_VARIABLES) {
    const value = theme.variables[source];
    if (value !== undefined) variables[name] = value;
  }
  return { variables };
}

/** Who may call a tool (`_meta.ui.visibility`): the agent, its app, or both. */
export type McpAppToolAudience = "model" | "app";

/**
 * A tool's `_meta.ui.visibility`. The spec's default, when the tool declares
 * none, is both audiences. A `ui` that is present but not an object, or a
 * `visibility` that is not an array, grants neither: a host that cannot read
 * the declaration does not guess in the app's favour.
 */
export function mcpAppToolVisibility(meta: unknown): ReadonlyArray<McpAppToolAudience> {
  if (!Predicate.isObject(meta)) return ["model", "app"];
  const ui = (meta as Record<string, unknown>).ui;
  if (ui === undefined || ui === null) return ["model", "app"];
  if (!Predicate.isObject(ui)) return [];
  const visibility = (ui as Record<string, unknown>).visibility;
  if (visibility === undefined || visibility === null) return ["model", "app"];
  if (!Array.isArray(visibility)) return [];
  return (["model", "app"] as const).filter((audience) => visibility.includes(audience));
}

/** Whether an app may call this tool of its own server (`visibility` includes `"app"`). */
export function mcpAppToolCallableByApp(meta: unknown): boolean {
  return mcpAppToolVisibility(meta).includes("app");
}

/**
 * The largest result an app's call hands back, in UTF-8 bytes of its JSON. A
 * larger one is refused (the tool still ran) rather than cut, since a partial
 * JSON-RPC result means nothing to the app.
 */
export const MCP_APP_MAX_CALL_RESULT_BYTES = 2 * 1024 * 1024;
/** The largest arguments object an app may send with a `tools/call`, in UTF-8 bytes of its JSON. */
export const MCP_APP_MAX_CALL_ARGUMENTS_BYTES = 256 * 1024;
/** Calls one app may have running at once. */
export const MCP_APP_MAX_CONCURRENT_CALLS = 4;
/** Calls one app may start per minute. */
export const MCP_APP_MAX_CALLS_PER_MINUTE = 30;
const MAX_TOOL_NAME_CHARS = 256;

/** The UTF-8 size of `value`'s JSON, or undefined when it has none (a cycle, a BigInt). */
export function mcpAppJsonByteLength(value: unknown): number | undefined {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? undefined : utf8.encode(json).byteLength;
  } catch {
    return undefined;
  }
}

/**
 * An app's `tools/call` or `resources/read` params as a server request, or a
 * reason it is refused. The shapes are MCP's `CallToolRequest` and
 * `ReadResourceRequest` params; `_meta` (progress tokens, which the host does
 * not relay) is dropped, and only `ui://` resources are read: they are the
 * app's own documents, and Claude Code reads no other scheme for a host.
 */
export function readMcpAppServerRequest(
  method: string,
  params: unknown,
): McpAppServerRequest | { readonly invalid: string } | undefined {
  if (method === "tools/call") {
    if (!Predicate.isObject(params)) return { invalid: "tools/call needs params." };
    const { name, arguments: args } = params as Record<string, unknown>;
    if (typeof name !== "string" || name.length === 0 || name.length > MAX_TOOL_NAME_CHARS) {
      return { invalid: "tools/call needs a tool name." };
    }
    if (args !== undefined && (!Predicate.isObject(args) || Array.isArray(args))) {
      return { invalid: "tools/call arguments must be an object." };
    }
    const value = (args ?? {}) as Record<string, unknown>;
    const size = mcpAppJsonByteLength(value);
    if (size === undefined || size > MCP_APP_MAX_CALL_ARGUMENTS_BYTES) {
      return { invalid: "tools/call arguments are too large." };
    }
    return { method, name, arguments: value };
  }
  if (method === "resources/read") {
    if (!Predicate.isObject(params)) return { invalid: "resources/read needs params." };
    const { uri } = params as Record<string, unknown>;
    if (
      typeof uri !== "string" ||
      uri.length > MAX_RESOURCE_URI_CHARS ||
      !uri.startsWith(MCP_APP_RESOURCE_SCHEME)
    ) {
      return { invalid: "Only ui:// resources of the app's own server can be read." };
    }
    return { method, uri };
  }
  return undefined;
}

/**
 * Counts one app's calls against `MCP_APP_MAX_CONCURRENT_CALLS` and
 * `MCP_APP_MAX_CALLS_PER_MINUTE`. `start` says whether a call may begin (and
 * counts it); the call's `finish` frees its slot.
 */
export function createMcpAppCallLimiter(options?: {
  readonly now?: () => number;
  readonly maxConcurrent?: number;
  readonly maxPerMinute?: number;
}): { readonly start: () => (() => void) | undefined } {
  const now = options?.now ?? Date.now;
  const maxConcurrent = options?.maxConcurrent ?? MCP_APP_MAX_CONCURRENT_CALLS;
  const maxPerMinute = options?.maxPerMinute ?? MCP_APP_MAX_CALLS_PER_MINUTE;
  let running = 0;
  const started: Array<number> = [];
  return {
    start: () => {
      const at = now();
      while (started.length > 0 && at - started[0]! >= 60_000) started.shift();
      if (running >= maxConcurrent || started.length >= maxPerMinute) return undefined;
      running += 1;
      started.push(at);
      let finished = false;
      return () => {
        if (finished) return;
        finished = true;
        running -= 1;
      };
    },
  };
}
