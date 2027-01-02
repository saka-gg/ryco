/**
 * Agent Control in a Claude session: the server entry Claude Code gets, the check that it
 * connected, and adding it to a session that is already running.
 *
 * A session that started while Agent Control was off, or lost it when Agent Control was turned
 * off, gets it at its next turn without a restart (`agentControlLateAttach: "live"`): the SDK's
 * `setMcpServers` adds the server to the running CLI.
 *
 * @module ClaudeAdapter.agentControl
 */
import type { McpServerConfig } from "@anthropic-ai/claude-agent-sdk";
import type { ProviderInstanceId, RuntimeSessionId } from "@ryco/contracts";
import { Effect, Option } from "effect";

import {
  AGENT_CONTROL_INTERNAL_SERVER_NAME,
  installLateAgentControlNativeHttp,
  type AgentControlNativeHttpInjection,
  type AgentControlProviderBridge,
} from "../../agentControl/ProviderInjection.ts";
import type { ClaudeQueryRuntime, ClaudeSessionContext } from "./ClaudeAdapter.types.ts";

/** How long Claude Code may take to connect the server before the session goes on without it. */
const AGENT_CONTROL_CONNECT_TIMEOUT = "8 seconds";

/**
 * Sessions with an attach in flight. Checked and set with no yield in between, so two sends that
 * overlap cannot both issue a lease and race their server lists into the CLI.
 */
const attaching = new WeakSet<ClaudeSessionContext>();

/** Loaded up front, not deferred behind tool search: the host context tells the agent to use it. */
export const claudeAgentControlServer = (
  lease: AgentControlNativeHttpInjection,
): McpServerConfig => ({ ...lease.mcpServer, alwaysLoad: true });

/** Whether the running CLI reports the Agent Control server connected. Bounded; never fails. */
export const readAgentControlConnected = (query: ClaudeQueryRuntime): Effect.Effect<boolean> =>
  query.mcpServerStatus === undefined
    ? Effect.succeed(false)
    : Effect.tryPromise(() => query.mcpServerStatus!()).pipe(
        Effect.timeoutOption(AGENT_CONTROL_CONNECT_TIMEOUT),
        Effect.map(
          Option.exists((servers) =>
            servers.some(
              (server) =>
                server.name === AGENT_CONTROL_INTERNAL_SERVER_NAME && server.status === "connected",
            ),
          ),
        ),
        Effect.catch(() => Effect.succeed(false)),
      );

/**
 * Adds Agent Control to a running session that started without it, or lost it when Agent
 * Control was turned off (`missedAgentControl`), so the thread has the tools from this turn on.
 * The payload names every server the session runs with, since `setMcpServers` replaces the whole
 * SDK-set list; servers whose config is unchanged stay connected. A server that does not connect
 * gives its lease back, which ends the session's claim, so it is not tried again on every turn;
 * the turn goes on without it.
 */
export const attachLateAgentControl = (
  context: ClaudeSessionContext,
  input: {
    readonly bridge: AgentControlProviderBridge | undefined;
    readonly providerInstanceId: ProviderInstanceId;
  },
): Effect.Effect<void> =>
  Effect.suspend(() => {
    if (attaching.has(context)) return Effect.void;
    attaching.add(context);
    return attach(context, input).pipe(
      Effect.ensuring(Effect.sync(() => attaching.delete(context))),
    );
  });

const attach = Effect.fnUntraced(function* (
  context: ClaudeSessionContext,
  input: {
    readonly bridge: AgentControlProviderBridge | undefined;
    readonly providerInstanceId: ProviderInstanceId;
  },
) {
  const runtimeSessionId: RuntimeSessionId | undefined = context.session.runtimeSessionId;
  if (context.stopped || context.query.setMcpServers === undefined || !runtimeSessionId) return;
  const threadId = context.session.threadId;
  const lease = Option.getOrUndefined(
    yield* installLateAgentControlNativeHttp(input.bridge, {
      threadId,
      providerInstanceId: input.providerInstanceId,
      runtimeSessionId,
      injectionMode: "claude-http",
      role: context.session.role,
    }),
  );
  if (lease === undefined) return;
  const mcpServers = {
    ...context.mcpServers,
    [AGENT_CONTROL_INTERNAL_SERVER_NAME]: claudeAgentControlServer(lease),
  };
  // One budget for setting the list and confirming the connection: the turn waits on both.
  const connected = yield* Effect.tryPromise(() =>
    // Through the query object: SDK methods rely on `this`.
    context.query.setMcpServers!(mcpServers),
  ).pipe(
    Effect.flatMap((result) =>
      Object.hasOwn(result.errors, AGENT_CONTROL_INTERNAL_SERVER_NAME)
        ? Effect.succeed(false)
        : readAgentControlConnected(context.query),
    ),
    Effect.timeoutOption(AGENT_CONTROL_CONNECT_TIMEOUT),
    Effect.map(Option.getOrElse(() => false)),
    Effect.catch(() => Effect.succeed(false)),
    Effect.onInterrupt(() => lease.revoke("runtime-teardown")),
  );
  if (!connected || context.stopped) {
    yield* lease.revoke("runtime-teardown");
    if (!connected) {
      yield* Effect.logWarning("Agent Control did not connect to the running Claude session", {
        threadId,
      });
    }
    return;
  }
  const previous = context.agentControl;
  context.mcpServers = mcpServers;
  context.agentControl = lease;
  // The next prompt carries the "available" context, replacing the one the session started with.
  context.agentControlHostContext = lease.hostContext;
  context.agentControlHostContextDelivered = false;
  // Already revoked in the registry when Agent Control was turned off; this releases the rest.
  if (previous !== undefined) yield* previous.revoke("runtime-replaced");
  yield* Effect.logInfo("Agent Control added to the running Claude session", { threadId });
});
