/**
 * nearbyHost - Where the app that adds this node talks to it
 * (`@ryco/shared/nearbyAdding`): a few small JSON requests, open only while a
 * Ryco app on the network is looking for devices, and only to that network.
 *
 * Nothing of the node itself is behind it: no route, no session, no web app.
 *
 * @module nearby/nearbyHost
 */
import * as Http from "node:http";

import {
  isOnLocalNetwork,
  type LocalNetworkAddress,
  NEARBY_PORTS,
  portsToTry,
} from "@ryco/shared/localNetworkAddresses";
import { NEARBY_BODY_MAX_BYTES, NEARBY_PATHS, type NearbyStep } from "@ryco/shared/nearbyAdding";

import { makeProofPacer } from "../hubConnector/directRouteIdentityProof.ts";

const REQUEST_TIMEOUT_MS = 5_000;
const MAX_CONNECTIONS = 32;
const MAX_HEADER_BYTES = 4 * 1024;

const STEPS = new Map<string, NearbyStep>(
  Object.entries(NEARBY_PATHS).map(([step, path]) => [path, step as NearbyStep]),
);

export interface NearbyReply {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}
export type NearbyHandler = (
  step: NearbyStep,
  body: Readonly<Record<string, unknown>>,
  address: string,
) => NearbyReply;

export interface NearbyHost {
  readonly port: number;
  readonly close: () => Promise<void>;
}

async function readBody(
  request: Http.IncomingMessage,
): Promise<Readonly<Record<string, unknown>> | null> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > NEARBY_BODY_MAX_BYTES) return null;
    chunks.push(chunk);
  }
  const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : null;
}

/**
 * One port for every network of this machine, because a device on the same
 * network twice (a cable and Wi-Fi) answers from either address; `null` when
 * there is none. A connection that is not between two addresses of one of
 * `networks` is dropped before it is read.
 */
export function openNearbyHost(
  networks: () => ReadonlyArray<LocalNetworkAddress>,
  handle: NearbyHandler,
  /** Test seam: whether a connection is between two devices of `networks`. */
  accepts: (local: string, remote: string) => boolean = (local, remote) =>
    networks().some((network) => network.address === local && isOnLocalNetwork(network, remote)),
): Promise<NearbyHost | null> {
  // A conversation starts now and then and asks for its state about once a second.
  const paceStarts = makeProofPacer({ perAddressBurst: 4, perAddressRefillMs: 10_000 });
  const pace = makeProofPacer({
    perAddressBurst: 20,
    perAddressRefillMs: 500,
    globalRefillMs: 100,
  });
  const reply = (response: Http.ServerResponse, { status, body }: NearbyReply) => {
    response.writeHead(status, {
      "Cache-Control": "no-store",
      "Content-Type": "application/json",
      Connection: "close",
    });
    response.end(JSON.stringify(body));
  };
  const answer = async (request: Http.IncomingMessage): Promise<NearbyReply> => {
    const address = request.socket.remoteAddress ?? "";
    const step = STEPS.get(request.url ?? "");
    if (request.method !== "POST" || step === undefined) return { status: 404, body: {} };
    // A page in somebody's browser is not the app.
    if (
      request.headers.origin !== undefined ||
      request.headers["content-type"] !== "application/json"
    ) {
      return { status: 403, body: {} };
    }
    if (!pace(address) || (step === "start" && !paceStarts(address))) {
      return { status: 429, body: { error: "slow-down" } };
    }
    const body = await readBody(request).catch(() => null);
    return body === null ? { status: 400, body: {} } : handle(step, body, address);
  };
  const server = Http.createServer(
    {
      headersTimeout: REQUEST_TIMEOUT_MS,
      requestTimeout: REQUEST_TIMEOUT_MS,
      maxHeaderSize: MAX_HEADER_BYTES,
      connectionsCheckingInterval: REQUEST_TIMEOUT_MS,
    },
    (request, response) => {
      void answer(request)
        .catch((): NearbyReply => ({ status: 500, body: {} }))
        .then((result) => reply(response, result));
    },
  );
  server.maxConnections = MAX_CONNECTIONS;
  server.on("connection", (socket) => {
    if (!accepts(socket.localAddress ?? "", socket.remoteAddress ?? "")) socket.destroy();
  });
  const ports = [...portsToTry(NEARBY_PORTS)];
  return new Promise((resolve) => {
    const listen = () => {
      const port = ports.shift();
      if (port === undefined) resolve(null);
      else server.listen({ host: "0.0.0.0", port, exclusive: true });
    };
    server.on("error", listen);
    server.once("listening", () => {
      server.off("error", listen);
      const bound = server.address();
      if (bound === null || typeof bound === "string") {
        server.close();
        resolve(null);
        return;
      }
      server.on("error", () => undefined);
      server.unref();
      resolve({
        port: bound.port,
        close: () =>
          new Promise((closed) => {
            server.close(() => closed());
            server.closeAllConnections();
          }),
      });
    });
    listen();
  });
}
