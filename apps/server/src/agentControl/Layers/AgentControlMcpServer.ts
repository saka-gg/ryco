import { Cause, Effect, Exit, Layer, Option, Scope, Stream } from "effect";
import * as Semaphore from "effect/Semaphore";

import { ServerConfig } from "../../config.ts";
import { onFirstUse } from "../../onFirstUse.ts";
import { ServerSettingsService } from "../../serverSettings.ts";
import { trackStartupPhase } from "../../startupStallMonitor.ts";
import type { makeAgentControlToolset } from "../Mcp/agentControlToolset.ts";
import { makeAgentControlMcpListener } from "../Mcp/listener.ts";
import {
  AgentControlSessionRegistry,
  type AgentControlLeaseRevocationReason,
} from "../Services/AgentControlSessionRegistry.ts";

/**
 * AgentControlMcpServer - Lifecycle owner of the private Agent Control
 * MCP listener.
 *
 * Starts the loopback listener when `agentControl.enabled` is on, tears
 * it down (revoking every lease) when the setting turns off or the server
 * shuts down, and publishes the bound endpoint exclusively into the
 * session registry. Listener startup failure is contained: the server
 * keeps running, no endpoint is published, and provider adapters start
 * their runtimes without Agent Control rather than advertising tools that
 * do not exist.
 *
 * This layer deliberately produces no service — nothing outside the
 * registry may learn the endpoint, and no browser/client-visible state is
 * derived from it.
 *
 * @module AgentControlMcpServer
 */

/** The services the tool catalogue is built with, captured when this layer is built. */
type AgentControlToolsetServices = Exclude<
  Effect.Services<typeof makeAgentControlToolset>,
  Scope.Scope
>;

const makeAgentControlMcpServer = Effect.gen(function* () {
  const registry = yield* AgentControlSessionRegistry;
  const serverSettings = yield* ServerSettingsService;
  const config = yield* Effect.serviceOption(ServerConfig);
  // The whole context, so the catalogue sees the optional services this layer has too.
  const services = yield* Effect.context<AgentControlToolsetServices>();
  const scope = yield* Effect.scope;
  // The tool catalogue loads with the first `tools/list` or `tools/call`, in this layer's scope (its
  // attachment delivery and Computer use bridge end with the server, as before). A failed load
  // fails that request and is retried by the next one.
  const tools = yield* onFirstUse(
    Effect.promise(() => import("../Mcp/agentControlToolset.ts")).pipe(
      Effect.flatMap((module) => module.makeAgentControlToolset),
      Effect.provideContext(services),
      Scope.provide(scope),
      Effect.tapCause((cause) =>
        Cause.hasInterruptsOnly(cause)
          ? Effect.void
          : Effect.logError("Agent Control tools could not be loaded", { cause }),
      ),
    ),
  );
  // Desktop's native Computer use bridge starts with the server, as before.
  if (Option.isSome(config) && config.value.computerUseBridge?.native) yield* tools;

  // Start/stop transitions are serialized so a rapid settings flip cannot
  // interleave a start with a teardown. `shuttingDown` latches inside the
  // semaphore during the shutdown finalizer: scope finalizers run LIFO, so
  // the settings watcher fiber (forked before the finalizer registration)
  // is still alive when shutdown runs and a buffered settings event could
  // otherwise restart the listener after the final teardown.
  const transitions = yield* Semaphore.make(1);
  let listenerScope: Scope.Closeable | null = null;
  let shuttingDown = false;

  const startListener = Effect.gen(function* () {
    if (shuttingDown || listenerScope !== null) return;
    const scope = yield* Scope.make("sequential");
    const started = yield* makeAgentControlMcpListener({ registry, tools }).pipe(
      Scope.provide(scope),
      Effect.exit,
    );
    if (Exit.isFailure(started)) {
      yield* Scope.close(scope, Exit.void);
      // Contained failure: no endpoint, no injection, no false claims.
      yield* Effect.logWarning("Agent Control MCP listener failed to start", {
        cause: started.cause,
      });
      return;
    }
    listenerScope = scope;
    yield* registry.publishEndpoint({ url: started.value.url });
    yield* Effect.logInfo("Agent Control MCP listener started", { port: started.value.port });
  });

  const stopListener = (reason: AgentControlLeaseRevocationReason) =>
    Effect.gen(function* () {
      if (listenerScope === null) return;
      const scope = listenerScope;
      listenerScope = null;
      yield* registry.clearEndpoint;
      yield* registry.revokeAll(reason);
      yield* Scope.close(scope, Exit.void);
      yield* Effect.logInfo("Agent Control MCP listener stopped", { reason });
    });

  const converge = (enabled: boolean, reason: AgentControlLeaseRevocationReason) =>
    transitions.withPermits(1)(enabled ? startListener : stopListener(reason));

  const initiallyEnabled = yield* serverSettings.getSettings.pipe(
    Effect.map((settings) => settings.agentControl.enabled),
    Effect.catch(() => Effect.succeed(false)),
  );
  yield* trackStartupPhase(
    "agent-control.listener.start",
    converge(initiallyEnabled, "feature-disabled"),
  );

  yield* serverSettings.streamChanges.pipe(
    Stream.runForEach((settings) =>
      converge(settings.agentControl.enabled, "feature-disabled").pipe(
        Effect.catchCause((cause) =>
          Effect.logError("Agent Control MCP listener reconcile failed", cause),
        ),
      ),
    ),
    Effect.forkScoped,
  );

  yield* Effect.addFinalizer(() =>
    transitions
      .withPermits(1)(
        Effect.gen(function* () {
          shuttingDown = true;
          yield* stopListener("server-shutdown");
        }),
      )
      .pipe(Effect.ignore),
  );
});

export const AgentControlMcpServerLive = Layer.effectDiscard(makeAgentControlMcpServer);
