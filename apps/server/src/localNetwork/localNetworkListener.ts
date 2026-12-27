/**
 * localNetworkListener - This node's own app over TLS, on its private
 * addresses (`docs/environment-routes.md`, "The local network").
 *
 * It ends TLS with the node's own certificate and hands each request to the
 * node's HTTP server, so routes, authentication and the socket are the ones
 * every direct address has, and the peer's address and `encrypted` stay on the
 * socket for the checks that read them. Only what a linked device needs is
 * handed on; the web app and every other route stay where they were.
 *
 * @module localNetworkListener
 */
import type * as Http from "node:http";
import * as Https from "node:https";
import type { Socket } from "node:net";

import { DIRECT_ROUTE_IDENTITY_PATH } from "@ryco/contracts/direct-route-identity";
import { isPrivateLanIpv4 } from "@ryco/shared/privateAddress";

import type { LocalNetworkCertificate } from "./localNetworkCertificate.ts";

/** The first port tried by a node that has none yet; it then keeps the one it got. */
export const LOCAL_NETWORK_PORT = 3783;
const LOCAL_NETWORK_PORT_ATTEMPTS = 10;
const HANDSHAKE_TIMEOUT_MS = 10_000;
/** Far above one person's devices; a flood on the network stops here. */
const MAX_CONNECTIONS_PER_ADDRESS = 64;

const REQUEST_PATHS: ReadonlySet<string> = new Set([
  "/.well-known/ryco/environment",
  DIRECT_ROUTE_IDENTITY_PATH,
  "/api/auth/bootstrap/bearer",
  "/api/auth/session",
  "/api/auth/ws-token",
]);
const SOCKET_PATH = "/ws";

const pathOf = (url: string | undefined) => (url ?? "").split("?", 1)[0]!;

const peerAddress = (address: string | undefined) =>
  address?.startsWith("::ffff:") ? address.slice(7) : (address ?? "");

export interface LocalNetworkListener {
  /** Listens on exactly these addresses; one that cannot be bound is left out. */
  readonly sync: (addresses: ReadonlyArray<string>) => Promise<void>;
  /** The addresses it listens on now. */
  readonly addresses: () => ReadonlyArray<string>;
  /** The port every address shares; `null` before the first one is bound. */
  readonly port: () => number | null;
  readonly close: () => Promise<void>;
}

export function createLocalNetworkListener(input: {
  readonly server: Http.Server;
  readonly certificate: LocalNetworkCertificate;
  /** The port this node had before, so an address a device knows stays good. */
  readonly port: number | null;
  /** Test seam: a test has no private address of its own. */
  readonly acceptsPeer?: (address: string) => boolean;
}): LocalNetworkListener {
  const acceptsPeer = input.acceptsPeer ?? isPrivateLanIpv4;
  const listening = new Map<string, Https.Server>();
  /** Every open connection of a server; an upgraded one leaves the HTTP server's own books. */
  const connections = new WeakMap<Https.Server, Set<Socket>>();
  let port = input.port;
  let closed = false;

  const createServer = () => {
    const server = Https.createServer({
      cert: input.certificate.certificatePem,
      key: input.certificate.privateKeyPem,
      minVersion: "TLSv1.3",
      handshakeTimeout: HANDSHAKE_TIMEOUT_MS,
      headersTimeout: HANDSHAKE_TIMEOUT_MS,
    });
    server.maxConnections = MAX_CONNECTIONS_PER_ADDRESS;
    // Before TLS: a peer that is not on a private network is no device of this one.
    const open = new Set<Socket>();
    connections.set(server, open);
    server.on("connection", (socket: Socket) => {
      if (!acceptsPeer(peerAddress(socket.remoteAddress))) {
        socket.destroy();
        return;
      }
      open.add(socket);
      socket.once("close", () => open.delete(socket));
    });
    server.on("request", (request, response) => {
      if (REQUEST_PATHS.has(pathOf(request.url))) {
        input.server.emit("request", request, response);
        return;
      }
      response.writeHead(404, { "Cache-Control": "no-store", Connection: "close" }).end();
    });
    server.on("upgrade", (request, socket, head) => {
      if (pathOf(request.url) === SOCKET_PATH) input.server.emit("upgrade", request, socket, head);
      else socket.destroy();
    });
    // A refused handshake is the peer's business.
    server.on("tlsClientError", () => undefined);
    return server;
  };

  const listen = (address: string, on: number): Promise<Https.Server | null> =>
    new Promise((resolve) => {
      const server = createServer();
      const failed = () => {
        server.close();
        resolve(null);
      };
      server.once("error", failed);
      server.listen({ host: address, port: on, exclusive: true }, () => {
        server.off("error", failed);
        server.on("error", () => undefined);
        // The app's own server keeps the process running, never this one.
        server.unref();
        resolve(server);
      });
    });

  const bind = async (address: string): Promise<Https.Server | null> => {
    if (port !== null) {
      const kept = await listen(address, port);
      // Another program has the port now; with nothing else on it, take a new one.
      if (kept !== null || listening.size > 0) return kept;
    }
    for (let attempt = 0; attempt < LOCAL_NETWORK_PORT_ATTEMPTS; attempt += 1) {
      const server = await listen(address, LOCAL_NETWORK_PORT + attempt);
      if (server !== null) return server;
    }
    return listen(address, 0);
  };

  const closeServer = (server: Https.Server) =>
    new Promise<void>((resolve) => {
      server.close(() => resolve());
      for (const socket of connections.get(server) ?? []) socket.destroy();
    });

  let work: Promise<void> = Promise.resolve();
  const serialized = (run: () => Promise<void>): Promise<void> => {
    work = work.then(run, run);
    return work;
  };

  return {
    sync: (addresses) =>
      serialized(async () => {
        if (closed) return;
        for (const [address, server] of listening) {
          if (addresses.includes(address)) continue;
          listening.delete(address);
          await closeServer(server);
        }
        for (const address of addresses) {
          if (listening.has(address)) continue;
          const server = await bind(address);
          if (server === null) continue;
          listening.set(address, server);
          const bound = server.address();
          if (bound !== null && typeof bound === "object") port = bound.port;
        }
      }),
    addresses: () => [...listening.keys()],
    port: () => port,
    close: () =>
      serialized(async () => {
        closed = true;
        const servers = [...listening.values()];
        listening.clear();
        await Promise.all(servers.map(closeServer));
      }),
  };
}
