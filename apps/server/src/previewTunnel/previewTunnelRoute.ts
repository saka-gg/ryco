/**
 * The preview tunnel's route (`@ryco/shared/previewTunnel`): a WebSocket on the node's own origin
 * that carries one TCP connection to one of the node's loopback ports.
 *
 * Every check runs before the upgrade, and each refusal is an HTTP status with the refusal
 * header, so the desktop forwarder can tell "nothing listens on that port" from "the node is
 * gone":
 *
 * 1. the upgrade is authenticated like every socket (origin check and `wsToken`);
 * 2. the session is of the terminal tier (`operator` or `owner`): a forwarded port reaches what
 *    a terminal on the node reaches, and nothing more;
 * 3. `previewPortForwarding` is on;
 * 4. the request names exactly one port and nothing else (never a host);
 * 5. the port is not the node's own server, whose loopback peers it treats as local;
 * 6. the session and the node are under their tunnel limits;
 * 7. `127.0.0.1` or `::1` accepts the connection.
 *
 * An open tunnel ends with its session (revocation, expiry), when the setting is turned off, and
 * when either side closes. Only direct connections reach this route: a Hub relay channel carries
 * RPC, never the node's HTTP routes.
 *
 * @module previewTunnelRoute
 */
import type * as Http from "node:http";

import {
  PREVIEW_TUNNEL_MAX_OPEN,
  PREVIEW_TUNNEL_MAX_PER_SESSION,
  PREVIEW_TUNNEL_REFUSAL_HEADER,
  PREVIEW_TUNNEL_REFUSAL_STATUS,
  PREVIEW_TUNNEL_WS_PATH,
  type PreviewTunnelRefusal,
  parsePreviewTunnelRequest,
} from "@ryco/shared/previewTunnel";
import { Effect, Layer, Option, Stream } from "effect";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { respondToAuthError } from "../auth/http.ts";
import { ServerAuth } from "../auth/Services/ServerAuth.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import { authorizeRpcPrincipal } from "../auth/wsAuthorization.ts";
import { ServerConfig } from "../config.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import { directRpcPrincipal } from "../ws/RpcPrincipal.ts";
import type { PreviewTunnelAdmission, TunnelSocket } from "./previewTunnelPump.ts";

/**
 * The pump (the loopback connect, the byte relay and the admission counts) loads with the first
 * tunnel the checks admit, so a node nobody forwards ports from never evaluates it
 * (serverBundleBoundaries.test.ts).
 */
const loadPump = Effect.promise(() => import("./previewTunnelPump.ts"));
let admission: PreviewTunnelAdmission | null = null;

export const refusePreviewTunnel = (reason: PreviewTunnelRefusal) =>
  HttpServerResponse.text(reason, {
    status: PREVIEW_TUNNEL_REFUSAL_STATUS[reason],
    headers: { [PREVIEW_TUNNEL_REFUSAL_HEADER]: reason, "cache-control": "no-store" },
  });

/** Whether `port` is one the node's own server listens on (configured, or this request's). */
export function isOwnServerPort(
  port: number,
  configuredPort: number,
  request: HttpServerRequest.HttpServerRequest,
): boolean {
  const localPort = (request.source as Partial<Http.IncomingMessage> | undefined)?.socket
    ?.localPort;
  return port === configuredPort || port === localPort;
}

export const previewTunnelRouteLayer = Layer.effectDiscard(
  Effect.gen(function* () {
    const router = yield* HttpRouter.HttpRouter;
    yield* router.add(
      "GET",
      PREVIEW_TUNNEL_WS_PATH,
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const serverAuth = yield* ServerAuth;
        const sessions = yield* SessionCredentialService;
        const settings = yield* ServerSettingsService;
        const config = yield* ServerConfig;
        const session = yield* serverAuth.authenticateWebSocketUpgrade(request);
        const terminalTier = yield* authorizeRpcPrincipal(
          directRpcPrincipal(session),
          "operator",
          PREVIEW_TUNNEL_WS_PATH,
        ).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (!terminalTier) return refusePreviewTunnel("forbidden");
        // Settings that cannot be read count as off.
        const enabled = yield* settings.getSettings.pipe(
          Effect.map((current) => current.previewPortForwarding),
          Effect.orElseSucceed(() => false),
        );
        if (!enabled) return refusePreviewTunnel("disabled");
        const parsed = parsePreviewTunnelRequest(
          Option.match(HttpServerRequest.toURL(request), {
            onNone: () => new URLSearchParams("invalid"),
            onSome: (url) => url.searchParams,
          }),
        );
        if ("refusal" in parsed) return refusePreviewTunnel(parsed.refusal);
        if (isOwnServerPort(parsed.port, config.port, request)) {
          return refusePreviewTunnel("forbidden-port");
        }
        const { connectLoopback, MAX_UNSENT_BYTES, PreviewTunnelAdmission, pumpPreviewTunnel } =
          yield* loadPump;
        admission ??= new PreviewTunnelAdmission(
          PREVIEW_TUNNEL_MAX_PER_SESSION,
          PREVIEW_TUNNEL_MAX_OPEN,
        );
        const release = admission.acquire(session.sessionId);
        if (release === null) return refusePreviewTunnel("capacity");
        return yield* Effect.gen(function* () {
          // Uninterruptible until the connection is either refused or owned by the scope below.
          const tcp = yield* Effect.uninterruptible(connectLoopback(parsed.port));
          if (tcp === null) return refusePreviewTunnel("not-listening");
          // From here on the connection ends with this handler, however it ends.
          yield* Effect.addFinalizer(() => Effect.sync(() => tcp.destroy()));
          const upgraded = yield* request.upgrade;
          // Reading opens the socket; until then a write, a close included, waits.
          const { pull } = yield* upgraded.reader;
          const writer = yield* upgraded.writer;
          // Effect's socket keeps no send buffer of its own: Node's socket holds what is unsent.
          const connection = (request.source as Partial<Http.IncomingMessage> | undefined)?.socket;
          const socket: TunnelSocket = {
            pull,
            write: writer.write,
            bufferedBytes: () => connection?.writableLength ?? 0,
            drained: Effect.callback<void>((resume) => {
              if (!connection || connection.destroyed) return resume(Effect.void);
              if (connection.writableLength <= MAX_UNSENT_BYTES) return resume(Effect.void);
              const done = () => {
                connection.off("drain", done);
                connection.off("close", done);
                resume(Effect.void);
              };
              connection.once("drain", done);
              connection.once("close", done);
              return Effect.sync(() => {
                connection.off("drain", done);
                connection.off("close", done);
              });
            }),
          };
          // Only a change that turns forwarding off ends the tunnel; the stream ending does not.
          const turnedOff = settings.streamChanges.pipe(
            Stream.filter((current) => !current.previewPortForwarding),
            Stream.runHead,
            Effect.flatMap((change) => (Option.isSome(change) ? Effect.void : Effect.never)),
          );
          // The first to end ends the tunnel: either side, the session, or the setting.
          yield* Effect.raceAll([
            pumpPreviewTunnel(socket, tcp),
            sessions.awaitEnd({ sessionId: session.sessionId, chainId: session.chainId }),
            turnedOff,
          ]);
          return HttpServerResponse.empty();
        }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(release)));
      }).pipe(
        Effect.catchTag("AuthError", respondToAuthError),
        Effect.catchCause((cause) =>
          Effect.as(
            Effect.logDebug("preview tunnel closed", { cause: String(cause) }),
            HttpServerResponse.empty(),
          ),
        ),
      ),
    );
  }),
);
