/**
 * agentControlRestart - Whether a live session restarts to get Agent Control.
 *
 * A session that started while Agent Control was off, or lost it when Agent Control was turned
 * off, gets it once Agent Control is on again (`missedAgentControl`). An adapter that can add it
 * to the running session does so itself (`agentControlLateAttach: "live"`); one that takes MCP
 * servers only at a start is restarted and resumed before the thread's next turn
 * (`agentControlLateAttach: "restart"`), the same way a runtime-mode change restarts it.
 *
 * @module agentControlRestart
 */
import type { ProviderSession } from "@ryco/contracts";
import { Effect, Option } from "effect";

import type { AgentControlSessionRegistryShape } from "../agentControl/Services/AgentControlSessionRegistry.ts";
import type { ProviderServiceShape } from "../provider/Services/ProviderService.ts";

export const agentControlRestartDue = (input: {
  readonly registry: Option.Option<Pick<AgentControlSessionRegistryShape, "missedAgentControl">>;
  readonly providerService: Pick<ProviderServiceShape, "getCapabilities">;
  readonly session: ProviderSession | undefined;
}): Effect.Effect<boolean> => {
  const { session } = input;
  if (
    Option.isNone(input.registry) ||
    session?.runtimeSessionId === undefined ||
    session.providerInstanceId === undefined
  ) {
    return Effect.succeed(false);
  }
  const providerInstanceId = session.providerInstanceId;
  return input.registry.value
    .missedAgentControl({ threadId: session.threadId, runtimeSessionId: session.runtimeSessionId })
    .pipe(
      Effect.flatMap((missed) =>
        missed
          ? input.providerService.getCapabilities(providerInstanceId).pipe(
              Effect.map((capabilities) => capabilities.agentControlLateAttach === "restart"),
              Effect.catch(() => Effect.succeed(false)),
            )
          : Effect.succeed(false),
      ),
    );
};
