import { AgentToolsListError, WS_METHODS } from "@ryco/contracts";
import { Effect, Option } from "effect";

import { buildAgentToolsList } from "../agentTools/agentToolsList.ts";
import { readProcessOrLoginShellEnvironment } from "../agentTools/sessionAgentTools.ts";
import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/** `tools.list`: what a thread's sessions (or a new thread in a project) get. */
export function makeAgentToolsHandlers(ctx: WsRpcContext) {
  return defineWsHandlers({
    [WS_METHODS.toolsList]: (input) =>
      observeRpcEffect(
        WS_METHODS.toolsList,
        ctx.withAccess(
          "viewer",
          WS_METHODS.toolsList,
          Effect.gen(function* () {
            const settings = yield* ctx.serverSettings.getSettings;
            const thread =
              input.threadId === undefined
                ? undefined
                : yield* ctx.projectionSnapshotQuery.getThreadShellById(input.threadId).pipe(
                    Effect.mapError(
                      (cause) =>
                        new AgentToolsListError({ message: "Could not read the thread.", cause }),
                    ),
                    Effect.flatMap(
                      Option.match({
                        onNone: () =>
                          Effect.fail(new AgentToolsListError({ message: "Thread not found." })),
                        onSome: Effect.succeed,
                      }),
                    ),
                  );
            const providers = yield* ctx.providerRegistry.getProviders;
            return yield* buildAgentToolsList({
              settings,
              projectId: thread?.projectId ?? input.projectId,
              toolOverrides: thread?.toolOverrides,
              providers,
              readEnvironment: readProcessOrLoginShellEnvironment,
            });
          }),
        ),
        { "rpc.aggregate": "server" },
      ),
  });
}
