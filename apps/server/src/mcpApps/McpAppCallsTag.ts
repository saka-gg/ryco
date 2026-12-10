/**
 * The node's side of MCP app calls (`mcpApp.call`, `mcpApp.cancel`): an app in a thread asking
 * its own MCP server for a tool call or a `ui://` resource. The implementation
 * (`McpAppCalls.ts`) loads on first use (`McpAppCallsDeferred.ts`).
 *
 * @module mcpApps/McpAppCallsTag
 */
import type { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import type {
  McpAppCallInput,
  McpAppCallResult,
  McpAppCancelInput,
} from "@ryco/contracts/mcp-app-rpc";
import { Context, type Effect } from "effect";

export interface McpAppCallsShape {
  /**
   * Runs the call once per `(threadId, callId)`: a retry joins the running call or gets its
   * result, and a call a previous process started is never run again.
   */
  readonly call: (input: McpAppCallInput) => Effect.Effect<McpAppCallResult, McpAppCallError>;
  /** Cancels calls still running (their approvals are withdrawn). Unknown ids are ignored. */
  readonly cancel: (input: McpAppCancelInput) => Effect.Effect<void>;
}

export class McpAppCalls extends Context.Service<McpAppCalls, McpAppCallsShape>()(
  "ryco/mcpApps/McpAppCalls",
) {}
