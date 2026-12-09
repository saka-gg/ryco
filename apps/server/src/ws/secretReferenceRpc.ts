import { SecretReferencesError, WS_METHODS } from "@ryco/contracts";
import { Effect, Option } from "effect";

import { observeRpcEffect } from "../observability/RpcInstrumentation.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/**
 * `secrets.checkReferences`: whether settings' secret references resolve on the node now, for
 * the owner's Settings. The answer holds each reference's provider and state and, when it does
 * not resolve, why; the value a reference resolves to stays in the node's short-lived cache and
 * is never part of the response, a span attribute or a log line.
 */
export const makeSecretReferenceHandlers = (ctx: WsRpcContext) =>
  defineWsHandlers({
    [WS_METHODS.secretsCheckReferences]: (input) =>
      observeRpcEffect(
        WS_METHODS.secretsCheckReferences,
        ctx.ownerEffect(
          WS_METHODS.secretsCheckReferences,
          Option.match(ctx.secretResolver, {
            onNone: () =>
              Effect.fail(
                new SecretReferencesError({
                  message: "This node cannot resolve secret references.",
                }),
              ),
            onSome: (resolver) =>
              resolver
                .check(input.references, input.refresh === true ? { refresh: true } : undefined)
                .pipe(Effect.map((statuses) => ({ statuses }))),
          }),
        ),
        {
          "rpc.aggregate": "secret-references",
          "rpc.operation": input.refresh === true ? "refresh" : "check",
        },
      ),
  });
