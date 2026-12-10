import { Effect, Option } from "effect";
import { WS_METHODS } from "@ryco/contracts";
import { McpAppCallError } from "@ryco/contracts/mcp-app-call-error";
import type { McpAppCallsShape } from "../mcpApps/McpAppCallsTag.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/** An MCP app's own requests of its server (docs/mcp-apps.md): operator tier, like a turn. */
export function makeMcpAppHandlers(ctx: Pick<WsRpcContext, "ownerEffect" | "mcpAppCalls">) {
  const calls: Effect.Effect<McpAppCallsShape, McpAppCallError> = Option.match(ctx.mcpAppCalls, {
    onNone: () =>
      Effect.fail(
        new McpAppCallError({
          reason: "unavailable",
          message: "This node cannot reach an app's MCP server.",
        }),
      ),
    onSome: Effect.succeed,
  });
  return defineWsHandlers({
    [WS_METHODS.mcpAppCall]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.mcpAppCall,
        calls.pipe(Effect.flatMap((service) => service.call(input))),
      ),
    [WS_METHODS.mcpAppCancel]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.mcpAppCancel,
        Option.match(ctx.mcpAppCalls, {
          onNone: () => Effect.void,
          onSome: (service) => service.cancel(input),
        }).pipe(Effect.as({})),
      ),
  });
}
