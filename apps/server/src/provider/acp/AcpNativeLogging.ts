import type { ProviderDriverKind, ThreadId } from "@ryco/contracts";
import { Cause, Effect } from "effect";
import type * as EffectAcpProtocol from "effect-acp/protocol";

import type { EventNdjsonLogger } from "../Layers/EventNdjsonLogger.ts";
import type { AcpSessionRequestLogEvent, AcpSessionRuntimeOptions } from "./AcpSessionRuntime.ts";
import { redactAgentControlSecrets } from "../../agentControl/ProviderInjection.ts";
import { redactSessionMcpSecrets } from "../../agentTools/providerSessionTools.ts";

function writeNativeAcpLog(input: {
  readonly nativeEventLogger: EventNdjsonLogger | undefined;
  readonly provider: ProviderDriverKind;
  readonly threadId: ThreadId;
  readonly kind: "request" | "protocol";
  readonly payload: unknown;
}): Effect.Effect<void, never> {
  return Effect.gen(function* () {
    if (!input.nativeEventLogger) return;
    const observedAt = new Date().toISOString();
    yield* input.nativeEventLogger.write(
      {
        observedAt,
        event: {
          id: crypto.randomUUID(),
          kind: input.kind,
          provider: input.provider,
          createdAt: observedAt,
          threadId: input.threadId,
          payload: input.payload,
        },
      },
      input.threadId,
    );
  });
}

function formatRequestLogPayload(
  event: AcpSessionRequestLogEvent,
  mcpSecrets: ReadonlyArray<string>,
) {
  return redactLogValue(
    {
      method: event.method,
      status: event.status,
      request: event.payload,
      ...(event.result !== undefined ? { result: event.result } : {}),
      ...(event.cause !== undefined ? { cause: Cause.pretty(event.cause) } : {}),
    },
    mcpSecrets,
  );
}

/** Agent Control tokens and the session's MCP server variables (`agentTools`) out. */
const redactLogValue = (value: unknown, mcpSecrets: ReadonlyArray<string>) =>
  redactSessionMcpSecrets(redactAgentControlSecrets(value), mcpSecrets);

export function makeAcpNativeLoggers(input: {
  readonly nativeEventLogger: EventNdjsonLogger | undefined;
  readonly provider: ProviderDriverKind;
  readonly threadId: ThreadId;
  /** `sessionMcpSecretValues` of the session's Ryco MCP servers. */
  readonly mcpSecrets?: ReadonlyArray<string>;
}): Pick<AcpSessionRuntimeOptions, "requestLogger" | "protocolLogging"> {
  const mcpSecrets = input.mcpSecrets ?? [];
  return {
    requestLogger: (event) =>
      writeNativeAcpLog({
        nativeEventLogger: input.nativeEventLogger,
        provider: input.provider,
        threadId: input.threadId,
        kind: "request",
        payload: formatRequestLogPayload(event, mcpSecrets),
      }),
    ...(input.nativeEventLogger
      ? {
          protocolLogging: {
            logIncoming: true,
            logOutgoing: true,
            logger: (event: EffectAcpProtocol.AcpProtocolLogEvent) =>
              writeNativeAcpLog({
                nativeEventLogger: input.nativeEventLogger,
                provider: input.provider,
                threadId: input.threadId,
                kind: "protocol",
                payload: redactLogValue(event, mcpSecrets),
              }),
          } satisfies NonNullable<AcpSessionRuntimeOptions["protocolLogging"]>,
        }
      : {}),
  };
}
