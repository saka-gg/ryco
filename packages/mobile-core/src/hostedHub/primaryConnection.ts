import {
  createEnvironmentConnection,
  hostedDeviceFrameSources,
  type EnvironmentConnection,
  type EnvironmentConnectionSupervisor,
  type OrchestrationHandlers,
} from "@ryco/client-runtime/connection";
import {
  getHostedEnvironmentSessions,
  hostedEnvironmentResumeReadiness,
  hostedShellLifecycle,
  hostedHubController,
  hostedHubStore,
  markHostedSessionReady,
  markHostedSessionReplaying,
  reportHostedShellSnapshotFailure,
  type HostedHubNode,
} from "@ryco/client-runtime/authorization";
import {
  createKnownEnvironment,
  type KnownEnvironment,
} from "@ryco/client-runtime/knownEnvironment";
import {
  bindHostedDispatchReplay,
  createHostedEnvironmentAttemptFactory,
  hostedDispatchLineage,
  type HostedDirectSocket,
} from "@ryco/client-runtime/relay";
import {
  bindHostedGitActionDelivery,
  createDeviceRpcClient,
  createWsRpcClient,
  writeEnvironmentServerConfig,
  WsTransport,
} from "@ryco/client-runtime/rpc";
import { NOOP_OBSERVABILITY } from "@ryco/client-runtime/platform";

import { readMobileHostedConnectionCoordinator } from "../connection/hostedConnectionCoordinator.ts";
import {
  disposeMobileRelaySocketContext,
  issueMobileRelayAttempt,
  prepareMobileRelaySocketContext,
} from "./accountE2eeAttempt.ts";
import type { MobileE2eeAttemptTarget } from "./e2eeAttempt.ts";
import { mobileHostedRelayUrl, openMobileEarlyRelaySocket } from "./relaySocket.ts";
import { getMobileHostedConfig } from "./runtimeConfig.ts";
import { getMobileNativeE2eeEnrollmentCoordinator } from "./e2eeEnrollment.ts";
import {
  mobileLinkedDirectAccess,
  subscribeMobileRouteTriggers,
} from "./linkedDirectAccessRuntime.ts";
import { capLinkedRole } from "./linkedDirectAccess.ts";
import { setMobileDirectRoute } from "./linkedDirectAccessState.ts";
import { hubPlane } from "../platform/hubHost.ts";
import { mobileSocket } from "../platform/socket.ts";

/**
 * The supervisor's stream handlers a hosted node connection feeds. The
 * connection driver hands them to its primary connection factory; the hosted
 * node lifecycle builds them from the supervisor that registers the connection.
 */
export interface HostedPrimaryConnectionDeps
  extends
    Pick<OrchestrationHandlers, "applyShellEvent" | "applyTerminalEvent" | "resetShellProjection">,
    Required<Pick<OrchestrationHandlers, "readShellResumeSequence" | "skipShellEvent">> {
  readonly syncShellSnapshot: EnvironmentConnectionSupervisor["syncShellSnapshot"];
  readonly pushSequenceMonitor: Parameters<
    typeof createEnvironmentConnection
  >[0]["pushSequenceMonitor"];
}

export interface HostedEnvironmentConnectionInput extends HostedPrimaryConnectionDeps {
  readonly node: HostedHubNode;
  /** The environment session's record generation this connection belongs to. */
  readonly generation: number;
}

/**
 * Builds one hosted environment's node connection, which runs **through the Hub
 * relay**.
 *
 * Only the hosted node lifecycle's `connectEnvironment` port calls this, and
 * only the hosted controller's `acquireEnvironment` reaches that port, so no
 * connection exists outside the controller's bounded connect path. The
 * connection belongs to one record generation of the environment's session:
 * its relay binding admits requests and reconnects from that record alone —
 * never from the selected node, so a warm environment that is not selected
 * keeps working — and every callback is fenced by the generation, so a
 * connection whose record was replaced or released publishes nothing. Its E2EE
 * attempt is prepared for its own node and generation. The relay attempt
 * factory owns the ticket lifecycle — a fresh ticket per attempt, never reused.
 */
export function createHostedEnvironmentConnection(
  input: HostedEnvironmentConnectionInput,
): EnvironmentConnection {
  const { node, generation } = input;
  const { environmentId } = node;
  const sessions = getHostedEnvironmentSessions();
  const acceptsEvent = () => sessions.isCurrentGeneration(environmentId, generation);
  const target: MobileE2eeAttemptTarget = {
    nodeId: node.id,
    nodeLabel: node.label,
    environmentId,
    generation,
    isCurrent: acceptsEvent,
  };

  // The machine's linked direct routes (`linkedDirectAccess.ts`): each attempt
  // asks them first; this factory stays the attempt's lifecycle owner.
  const linked = mobileLinkedDirectAccess();
  const machine = { environmentId, label: node.label };
  const { factory: attemptFactory } = createHostedEnvironmentAttemptFactory({
    sessions,
    environmentId,
    nodeId: node.id,
    generation,
    readShared: () => hostedHubStore.getState(),
    subscribeShared: (listener) => hostedHubStore.subscribe(listener),
    // A dropped channel reconnects by itself only while the app still wants
    // this environment; otherwise the coordinator releases it.
    isDemanded: () => readMobileHostedConnectionCoordinator()?.isDemanded(environmentId) ?? true,
    // The channel's E2EE context and ticket are prepared for this node and
    // generation. The relay URL and the socket, which takes the §4.4 provider
    // from that context, are the hosted runtime's (`runtime.ts`).
    ports: {
      prepareSocketContext: () => prepareMobileRelaySocketContext(target),
      issueRelayAttempt: (attempt) => issueMobileRelayAttempt(attempt),
      disposeSocketContext: disposeMobileRelaySocketContext,
      openEarlyRelaySocket: () => openMobileEarlyRelaySocket(),
      // Only the Hub's enrollment frame speaks for this device, and only when it
      // names this device's enrollment. A `revoked`, `node_revoked`, or
      // `grant_revoked` close ends one node's channel — node removal, key
      // rotation, a grant change — and invalidating the device enrollment for
      // it took every other node down with it.
      onFailure: (failure) => {
        if (failure.enrollmentRevoked !== undefined) {
          getMobileNativeE2eeEnrollmentCoordinator()?.applyRevocation(failure.enrollmentRevoked);
        }
      },
      resolveDirectRoute: async (signal) => {
        const route = await linked.resolveRoute(machine, signal);
        if (route === null) return null;
        const directoryRole =
          hostedHubStore
            .getState()
            .nodes.find((entry) => entry.id === node.id && entry.revokedAt === null)
            ?.effectiveRole ?? null;
        const role = capLinkedRole(route.role, directoryRole);
        return role === null ? null : { ...route, role };
      },
      createDirectSocket: (url) => new WebSocket(url) as unknown as HostedDirectSocket,
      directRouteHold: linked.directRouteHold(environmentId),
    },
  });
  // Environment-scoped, not generation-scoped: the replay may give up, and a
  // Git action fail, after this connection's generation has been replaced.
  const markUncertain = () => hostedHubController.markEnvironmentDeliveryUnknown(environmentId);
  const dispatchReplay = bindHostedDispatchReplay({
    environmentId,
    lineage: hostedDispatchLineage(hostedHubStore.getState()),
    markUncertain,
  });
  // The connection's Git action recovery answers for its actions' delivery.
  const gitActionDelivery = bindHostedGitActionDelivery(markUncertain);
  const transport = new WsTransport(
    () => attemptFactory.nextUrl(),
    { observability: NOOP_OBSERVABILITY, socket: mobileSocket },
    {
      ...attemptFactory.lifecycleHandlers(dispatchReplay, gitActionDelivery),
      getConnectionLabel: () => node.label,
      getEnvironmentId: () => environmentId,
    },
  );
  // Device previews and input borrow the relay socket; its lifecycle owner manages it.
  // Video and live input ride the relay channel's frame tunnel (`hostedDeviceFrameSources`).
  hubPlane().bindClientVisibility();
  const client = dispatchReplay.wrap(
    createWsRpcClient(
      transport,
      createDeviceRpcClient(transport, {
        manageTransport: false,
        openFrameSource: hostedDeviceFrameSources({
          channel: () => attemptFactory.currentFrameTunnelChannel(),
          readiness: hostedEnvironmentResumeReadiness(sessions, environmentId, generation),
        }),
        frameSourceNeedsRelayTunnel: true,
      }),
    ),
  );

  // The node is reached only through the relay, so the "target" is the Hub's
  // relay endpoint rather than any node-owned address — the app never learns
  // one, which is the point of the hosted plane.
  const knownEnvironment: KnownEnvironment = {
    ...createKnownEnvironment({
      id: environmentId,
      label: node.label,
      source: "hub-hosted",
      target: {
        httpBaseUrl: getMobileHostedConfig()?.hubOrigin ?? "",
        wsBaseUrl: mobileHostedRelayUrl(),
      },
    }),
    environmentId,
  };

  // Either ownership boundary can end first: explicit disposal or a new session generation.
  let stopRouteUpgrades: (() => void) | undefined;
  const connection = createEnvironmentConnection({
    onDispose: () => stopRouteUpgrades?.(),
    // The supervisor keeps hosted node connections as "primary" ones.
    kind: "primary",
    knownEnvironment,
    client,
    // The environment's session record owns the generation: once it is
    // replaced or released, this connection's config is neither published nor
    // read.
    lifecycleGeneration: hostedShellLifecycle(sessions, environmentId, generation),
    // A dropped Git action is followed again only once this generation's session is adoptable.
    resumeReadiness: hostedEnvironmentResumeReadiness(sessions, environmentId, generation),
    gitActionDelivery,
    onConfigUpdated: (config) => {
      if (!acceptsEvent()) return;
      writeEnvironmentServerConfig(environmentId, config);
    },
    pushSequenceMonitor: input.pushSequenceMonitor,
    resetShellProjection: (eventEnvironmentId) => {
      if (!acceptsEvent()) return;
      input.resetShellProjection(eventEnvironmentId);
    },
    // Session callbacks name this record generation; the controller fences them
    // per environment.
    onResubscribe: (eventEnvironmentId) =>
      markHostedSessionReplaying(eventEnvironmentId, generation),
    onShellError: (eventEnvironmentId) =>
      reportHostedShellSnapshotFailure(eventEnvironmentId, generation),
    applyShellEvent: (event, eventEnvironmentId) => {
      if (!acceptsEvent()) return;
      input.applyShellEvent(event, eventEnvironmentId);
    },
    // A reconnect of this generation resumes the thread list it already
    // accepted; a new generation is a new connection and starts from a snapshot.
    readShellResumeSequence: (eventEnvironmentId) =>
      acceptsEvent() ? input.readShellResumeSequence(eventEnvironmentId) : null,
    skipShellEvent: (sequence, eventEnvironmentId) => {
      if (!acceptsEvent()) return;
      input.skipShellEvent(sequence, eventEnvironmentId);
    },
    // A resume the node verified (it holds every event since the list this
    // connection accepted, and replays them next) counts as the current list.
    onShellResumed: (eventEnvironmentId) => {
      if (!acceptsEvent()) return;
      markHostedSessionReady(eventEnvironmentId, generation);
    },
    syncShellSnapshot: (snapshot, eventEnvironmentId) => {
      if (!acceptsEvent()) return;
      const ready = () => markHostedSessionReady(eventEnvironmentId, generation);
      input.syncShellSnapshot(snapshot, eventEnvironmentId, { onCurrent: ready, onReady: ready });
    },
    // A superseded generation publishes no started snapshot, output, activity,
    // exit or error into the terminal store.
    applyTerminalEvent: (event, eventEnvironmentId) => {
      if (!acceptsEvent()) return;
      input.applyTerminalEvent(event, eventEnvironmentId);
    },
  });
  // The row's "Direct" label, from the route this generation's open socket took.
  // A newer generation publishes its own; a released environment shows none.
  let stopRouteLabel: (() => void) | null = null;
  const publishRouteLabel = () => {
    const current = sessions.read(environmentId);
    if (current === undefined) setMobileDirectRoute(environmentId, null);
    if (current?.generation !== generation) {
      stopRouteUpgrades?.();
      stopRouteLabel?.();
      stopRouteLabel = null;
      return;
    }
    const routeKey = current.transportStatus === "online" ? attemptFactory.activeRouteKey() : null;
    setMobileDirectRoute(
      environmentId,
      routeKey !== null && routeKey !== "relay" ? routeKey : null,
    );
  };
  stopRouteLabel = sessions.subscribe(publishRouteLabel);
  // While on the relay: better routes are checked, and the link renewed when due.
  // It stops once this generation is replaced or released.
  stopRouteUpgrades = linked.keepUpgraded({
    machine,
    readActiveRouteKey: () => attemptFactory.activeRouteKey(),
    mayUpgrade: () =>
      attemptFactory.mayTakeDirectRoutes() &&
      sessions.read(environmentId)?.sessionStatus === "ready",
    relayReady: () => {
      const record = sessions.read(environmentId);
      return (
        record?.generation === generation &&
        record.transportStatus === "online" &&
        record.sessionStatus === "ready"
      );
    },
    isCurrent: acceptsEvent,
    reconnect: () => void connection.reconnect().catch(() => undefined),
    subscribeTriggers: subscribeMobileRouteTriggers,
  });
  return connection;
}
