import { Effect, Layer } from "effect";
import { WsDeviceRpcGroup } from "@ryco/contracts";
import { WsNodeRpcGroup } from "@ryco/contracts/node-rpc";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";
import { RpcSerialization, RpcServer } from "effect/rpc";

import * as ProviderMaintenanceRunner from "./provider/providerMaintenanceRunner.ts";
import { ChatAttachmentUploadsLive } from "./attachmentUpload.ts";
import { ServerAuth, type AuthenticatedSession } from "./auth/Services/ServerAuth.ts";
import { ServerSecretStoreLive } from "./auth/Layers/ServerSecretStore.ts";
import { AtlassianConnectionRepositoryLive } from "./persistence/Layers/AtlassianConnections.ts";
import { layerConfig as SqlitePersistenceLayerLive } from "./persistence/Layers/Sqlite.ts";
import * as SourceControlDiscoveryLayer from "./sourceControl/SourceControlDiscovery.ts";
import * as ForgejoApi from "./sourceControl/ForgejoApi.ts";
import * as SourceControlProviderRegistry from "./sourceControl/SourceControlProviderRegistry.ts";
import * as GitVcsDriver from "./vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "./vcs/VcsDriverRegistry.ts";
import * as VcsProjectConfig from "./vcs/VcsProjectConfig.ts";
import * as VcsProcess from "./vcs/VcsProcess.ts";
import { respondToAuthError } from "./auth/http.ts";
import {
  SessionCredentialService,
  type SessionCredentialServiceShape,
} from "./auth/Services/SessionCredentialService.ts";
import { makeDeviceWsRpcLayer, makeWsRpcLayer } from "./ws/index.ts";
import { makeGuestShareWsRpcLayer } from "./ws/guestShareRpc.ts";
import { directConnectionOf, directRpcPrincipal, type RpcPrincipal } from "./ws/RpcPrincipal.ts";
import { ContextHandoffInspectionDeferredLive } from "./orchestration/Layers/ContextHandoffInspectionDeferred.ts";
import { ContextHandoffRepositoryLive } from "./persistence/Layers/ContextHandoffs.ts";
import { DIRECT_SOCKET_SILENCE_TIMEOUT_MS, makeSilentSocketWatch } from "./ws/silentSocketWatch.ts";

/**
 * Per-connection RPC layer. `SourceControlDiscovery`, `ProviderMaintenanceRunner`
 * and `ContextHandoffInspection` are also built once in the server runtime
 * graph. Connections (direct and relay) build this layer from the runtime's
 * context, whose memo map they fork, so they reuse those process-wide
 * instances and their caches instead of constructing new ones. The provisions
 * below only take effect where no runtime graph exists (route tests).
 */
export const makeServerWsRpcLayer = (principal: RpcPrincipal) =>
  makeWsRpcLayer(principal).pipe(
    Layer.provide(
      ContextHandoffInspectionDeferredLive.pipe(
        Layer.provide(ContextHandoffRepositoryLive),
        Layer.provide(SqlitePersistenceLayerLive),
      ),
    ),
    Layer.provideMerge(ChatAttachmentUploadsLive),
    Layer.provideMerge(RpcSerialization.layerJson),
    Layer.provide(ProviderMaintenanceRunner.layer),
    Layer.provide(
      SourceControlDiscoveryLayer.layer.pipe(
        Layer.provide(
          SourceControlProviderRegistry.layer.pipe(
            Layer.provide(ForgejoApi.layer),
            Layer.provideMerge(AtlassianConnectionRepositoryLive),
            Layer.provideMerge(SqlitePersistenceLayerLive),
            Layer.provide(ServerSecretStoreLive),
            Layer.provideMerge(GitVcsDriver.layer),
            Layer.provide(VcsDriverRegistry.layer.pipe(Layer.provide(VcsProjectConfig.layer))),
          ),
        ),
        Layer.provide(VcsProcess.layer),
      ),
    ),
  );

/**
 * Serves a direct socket until it closes, its session ends (the pairing was
 * revoked, or a Hub-linked session reached its end) or its client went silent
 * (`silentSocketWatch.ts`). A revoked client or link then loses its live
 * connection at once, not at its next connect, and a client that vanished
 * from the network no longer holds subscriptions and queues on the server.
 */
const serveUntilSessionEnds = <E, R>(
  sessions: SessionCredentialServiceShape,
  session: AuthenticatedSession,
  request: HttpServerRequest.HttpServerRequest,
  serve: Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
) =>
  Effect.gen(function* () {
    const watch = yield* makeSilentSocketWatch(request);
    return yield* Effect.acquireUseRelease(
      sessions.markConnected(session.sessionId),
      () =>
        Effect.raceAllFirst([
          serve.pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, watch.request)),
          sessions
            .awaitEnd({ sessionId: session.sessionId, chainId: session.chainId })
            .pipe(Effect.as(HttpServerResponse.empty())),
          watch.silent.pipe(
            Effect.andThen(
              Effect.logInfo("closing a direct connection whose client went silent", {
                sessionId: session.sessionId,
                silentForMs: DIRECT_SOCKET_SILENCE_TIMEOUT_MS,
              }),
            ),
            Effect.as(HttpServerResponse.empty()),
          ),
        ]),
      () => sessions.markDisconnected(session.sessionId),
    );
  });

/**
 * The main socket serves the application group and the simulator control group
 * together, as the hosted relay channel already does, so a direct client needs
 * no second socket or ws-token for device control. Older clients send only
 * application RPCs and are unaffected; `/ws/device` stays for them.
 */
export const websocketRpcRouteLayer = Layer.unwrap(
  Effect.succeed(
    HttpRouter.add(
      "GET",
      "/ws",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const serverAuth = yield* ServerAuth;
        const sessions = yield* SessionCredentialService;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request);
        const principal = { ...directRpcPrincipal(session), ...directConnectionOf(request) };
        const rpcWebSocketHttpEffect = yield* RpcServer.toHttpEffectWebsocket(WsNodeRpcGroup, {
          spanPrefix: "ws.rpc",
          spanAttributes: {
            "rpc.transport": "websocket",
            "rpc.system": "effect-rpc",
          },
        }).pipe(
          Effect.provide(
            Layer.merge(
              Layer.merge(makeServerWsRpcLayer(principal), makeDeviceWsRpcLayer(principal)),
              makeGuestShareWsRpcLayer(principal),
            ),
          ),
        );
        return yield* serveUntilSessionEnds(sessions, session, request, rpcWebSocketHttpEffect);
      }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
    ),
  ),
);

/**
 * The dedicated simulator control socket, kept for clients that predate device
 * control on the main socket. Current clients use it only when the main socket
 * answers a device RPC with "Unknown request tag" (an older server).
 */
export const deviceWebsocketRpcRouteLayer = Layer.unwrap(
  Effect.succeed(
    HttpRouter.add(
      "GET",
      "/ws/device",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const serverAuth = yield* ServerAuth;
        const sessions = yield* SessionCredentialService;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request);
        const rpcWebSocketHttpEffect = yield* RpcServer.toHttpEffectWebsocket(WsDeviceRpcGroup, {
          spanPrefix: "device.ws.rpc",
          spanAttributes: {
            "rpc.transport": "websocket",
            "rpc.system": "effect-rpc",
            "rpc.channel": "device",
          },
        }).pipe(Effect.provide(makeDeviceWsRpcLayer(directRpcPrincipal(session))));
        return yield* serveUntilSessionEnds(sessions, session, request, rpcWebSocketHttpEffect);
      }).pipe(Effect.catchTag("AuthError", respondToAuthError)),
    ),
  ),
);
