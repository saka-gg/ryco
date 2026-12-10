/**
 * MCP app calls to their own server (MCP Apps `tools/call` and `resources/read`;
 * docs/mcp-apps.md): which tools an app may call, how its requests are read,
 * and the limits both the web bridge and the node apply.
 *
 * Kept apart from `mcpApp.ts`, which the thread view loads to show apps, so
 * only the app frame (loaded on demand) and the node's call path carry it.
 *
 * @module mcpAppCalls
 */
import type { McpAppServerRequest } from "@ryco/contracts/mcp-app-rpc";
import * as Predicate from "effect/Predicate";

import { MCP_APP_MAX_RESOURCE_URI_CHARS, MCP_APP_RESOURCE_SCHEME } from "./mcpApp.ts";

const utf8 = new TextEncoder();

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
 * An app's `tools/call` (kind `tool`) or `resources/read` (kind `resource`)
 * params as a server request, or a reason it is refused. The shapes are MCP's `CallToolRequest` and
 * `ReadResourceRequest` params; `_meta` (progress tokens, which the host does
 * not relay) is dropped, and only `ui://` resources are read: they are the
 * app's own documents, and Claude Code reads no other scheme for a host.
 */
export function readMcpAppServerRequest(
  kind: McpAppServerRequest["kind"],
  params: unknown,
): McpAppServerRequest | { readonly invalid: string } {
  if (kind === "tool") {
    if (!Predicate.isObject(params)) return { invalid: "A tool call needs params." };
    const { name, arguments: args } = params as Record<string, unknown>;
    if (typeof name !== "string" || name.length === 0 || name.length > MAX_TOOL_NAME_CHARS) {
      return { invalid: "A tool call needs a tool name." };
    }
    if (args !== undefined && (!Predicate.isObject(args) || Array.isArray(args))) {
      return { invalid: "A tool call's arguments must be an object." };
    }
    const value = (args ?? {}) as Record<string, unknown>;
    const size = mcpAppJsonByteLength(value);
    if (size === undefined || size > MCP_APP_MAX_CALL_ARGUMENTS_BYTES) {
      return { invalid: "A tool call's arguments are too large." };
    }
    return { kind, name, arguments: value };
  }
  if (!Predicate.isObject(params)) return { invalid: "A resource read needs params." };
  const { uri } = params as Record<string, unknown>;
  if (
    typeof uri !== "string" ||
    uri.length > MCP_APP_MAX_RESOURCE_URI_CHARS ||
    !uri.startsWith(MCP_APP_RESOURCE_SCHEME)
  ) {
    return { invalid: "Only ui:// resources of the app's own server can be read." };
  }
  return { kind, uri };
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
