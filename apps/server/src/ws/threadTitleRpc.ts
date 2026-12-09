import { ThreadTitleRegenerationError, WS_METHODS } from "@ryco/contracts";
import { Effect, Option } from "effect";

import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/**
 * `threads.regenerateTitle`. Operator access is checked first; the regeneration is admitted like
 * every other mutation, once startup command readiness allows it, and then runs outside the
 * startup queue, so its model call never holds up commands queued behind it.
 */
export const makeThreadTitleHandlers = (ctx: WsRpcContext) =>
  defineWsHandlers({
    [WS_METHODS.threadsRegenerateTitle]: (input) =>
      observeRpcEffect(
        WS_METHODS.threadsRegenerateTitle,
        ctx.ownerEffect(
          WS_METHODS.threadsRegenerateTitle,
          Option.match(ctx.threadTitleRegeneration, {
            onNone: () =>
              Effect.fail(
                new ThreadTitleRegenerationError({
                  reason: "failed",
                  message: "Title regeneration is unavailable on this server.",
                }),
              ),
            onSome: (service) =>
              ctx.enqueueStartupCommand(Effect.void).pipe(
                Effect.catchTag("ServerRuntimeStartupError", (error) =>
                  Effect.fail(
                    new ThreadTitleRegenerationError({
                      reason: "busy",
                      message: `The server is not ready yet: ${error.message}`,
                    }),
                  ),
                ),
                Effect.andThen(service.regenerate(input.threadId)),
              ),
          }),
        ),
        { "rpc.aggregate": "orchestration", "rpc.operation": "regenerate-title" },
      ),
  });
