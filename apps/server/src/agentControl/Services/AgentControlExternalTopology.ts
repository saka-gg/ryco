/**
 * AgentControlExternalTopology - Whether external Agent Control integrations
 * may run in this process, and the hand-off to the Hub connector.
 *
 * External integrations need a provably local listener. Unless the process
 * owner opts into local MCP alongside Hub, they yield to the relay. A connector
 * with an identity starts Hub-connected. A Desktop standby connector holds no
 * identity and opens no socket until the user signs in or enrolls. It calls
 * yieldToHub before opening its first relay connection.
 *
 * @module AgentControlExternalTopology
 */
import type { AgentControlExternalTopology } from "@ryco/contracts";
import { Context } from "effect";
import type { Effect } from "effect";

export interface AgentControlExternalTopologyShape {
  /** Where external integrations stand right now. */
  readonly current: () => AgentControlExternalTopology;
  /**
   * By default this permanently disables external integrations and closes all
   * listeners and accepted connections. Idempotent. A host that explicitly
   * opted into local MCP alongside Hub keeps its original restrictions.
   */
  readonly yieldToHub: Effect.Effect<void>;
  /**
   * Register the procedure `yieldToHub` runs to close an external listener.
   * It must tolerate running when nothing is listening.
   */
  readonly onYieldToHub: (close: Effect.Effect<void>) => Effect.Effect<void>;
}

export class AgentControlExternalTopologyService extends Context.Service<
  AgentControlExternalTopologyService,
  AgentControlExternalTopologyShape
>()("ryco/agentControl/Services/AgentControlExternalTopology") {}
