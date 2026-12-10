/**
 * The error of an MCP app's call (`mcpApp.call`, `./mcpAppRpc.ts`) and the
 * activity that records the call in its thread. A module of its own, so the
 * node's lazily loaded call path imports it without the RPC group.
 *
 * Exported as `@ryco/contracts/mcp-app-call-error`.
 *
 * @module mcpAppCallError
 */
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import type { McpAppOrigin } from "./mcpApp.ts";

/**
 * Why a call did not produce a result:
 * - `refused`: Ryco or the thread's access mode does not allow it (another
 *   server, a tool not visible to apps, a mode that forbids it).
 * - `declined`: the person declined the approval, or it was cancelled.
 * - `unavailable`: the thread has no running session that can reach the
 *   server (or its provider cannot).
 * - `rateLimited`: too many calls from this app.
 * - `tooLarge`: the result is over the size limit (the tool did run).
 * - `interrupted`: the node lost the call (a restart) and does not know
 *   whether it ran; it is not run again.
 * - `failed`: the server or the provider failed it.
 */
export const McpAppCallErrorReason = Schema.Literals([
  "refused",
  "declined",
  "unavailable",
  "rateLimited",
  "tooLarge",
  "interrupted",
  "failed",
]);
export type McpAppCallErrorReason = typeof McpAppCallErrorReason.Type;

export class McpAppCallError extends Schema.TaggedError<McpAppCallError>()("McpAppCallError", {
  reason: McpAppCallErrorReason,
  message: TrimmedNonEmptyString,
}) {}

/** The activity kind that records an app's call in its thread (one row per call). */
export const MCP_APP_CALL_ACTIVITY_KIND = "mcp-app.call";

/** The payload of an `mcp-app.call` activity: what the app asked and how it ended. */
export interface McpAppCallActivityPayload {
  readonly callId: string;
  readonly app: McpAppOrigin;
  readonly attachmentId: string;
  readonly method: "tools/call" | "resources/read";
  /** The tool name or the resource URI. */
  readonly target: string;
  /** What the row shows: the call's arguments as JSON (cut at 4,000 characters) or its outcome. */
  readonly detail?: string;
  readonly status: "started" | "completed" | "failed";
  readonly reason?: McpAppCallErrorReason;
  /** The tool reported an error result (`isError`). */
  readonly toolError?: boolean;
}
