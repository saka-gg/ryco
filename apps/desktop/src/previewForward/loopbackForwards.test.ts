import * as Http from "node:http";
import * as Net from "node:net";

import {
  PREVIEW_TUNNEL_PARAMS,
  PREVIEW_TUNNEL_REFUSAL_HEADER,
  PREVIEW_TUNNEL_WS_PATH,
} from "@ryco/shared/previewTunnel";
import { afterEach, describe, expect, it } from "vitest";
import WebSocket, { WebSocketServer, createWebSocketStream } from "ws";

import { LoopbackForwards, PreviewForwardError, type PreviewForward } from "./loopbackForwards.ts";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function closeServer(server: Net.Server | Http.Server): Promise<void> {
  return new Promise((resolve) => {
    if ("closeAllConnections" in server) server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function listen<T extends Net.Server>(server: T, port = 0): Promise<T> {
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => resolve());
  });
  cleanups.push(() => closeServer(server));
  return server;
}

const portOf = (server: Net.Server) => (server.address() as Net.AddressInfo).port;

async function freePort(): Promise<number> {
  const server = Net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const port = portOf(server);
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** A dev server: a page that names its Host, and an HMR socket that echoes. */
async function startDevServer() {
  const hosts: string[] = [];
  const server = Http.createServer((request, response) => {
    hosts.push(request.headers.host ?? "");
    response.writeHead(200, { "content-type": "text/plain" });
    response.end(`remote page for ${request.headers.host ?? "?"}`);
  });
  const hmr = new WebSocketServer({ server, path: "/hmr" });
  hmr.on("connection", (socket) => socket.on("message", (data) => socket.send(data)));
  cleanups.push(() => new Promise<void>((resolve) => hmr.close(() => resolve())));
  await listen(server);
  return { server, hosts };
}

/**
 * A node's preview tunnel, enough of it for the forwarder: its loopback is `loopback`, a map of
 * the node's ports to real ones, so the node is another machine even though the test runs on one.
 */
async function startNode(loopback: (port: number) => number | null) {
  const server = Http.createServer((_request, response) => response.writeHead(404).end());
  const sockets = new WebSocketServer({ noServer: true });
  const opened: number[] = [];
  server.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://node");
    const port = Number(url.searchParams.get(PREVIEW_TUNNEL_PARAMS.port));
    const target = url.pathname === PREVIEW_TUNNEL_WS_PATH ? loopback(port) : null;
    const refuse = () =>
      socket.end(
        `HTTP/1.1 502 Bad Gateway\r\n${PREVIEW_TUNNEL_REFUSAL_HEADER}: not-listening\r\ncontent-length: 0\r\n\r\n`,
      );
    if (target === null) return refuse();
    const tcp = Net.createConnection({ host: "127.0.0.1", port: target });
    tcp.once("error", refuse);
    tcp.once("connect", () => {
      tcp.off("error", refuse);
      opened.push(port);
      sockets.handleUpgrade(request, socket, head, (ws) => {
        const stream = createWebSocketStream(ws);
        stream.on("error", () => tcp.destroy());
        tcp.on("error", () => stream.destroy());
        stream.pipe(tcp).pipe(stream);
      });
    });
  });
  await listen(server);
  cleanups.push(() => {
    for (const client of sockets.clients) client.terminate();
  });
  const tunnelUrl = (port: number) =>
    `ws://127.0.0.1:${portOf(server)}${PREVIEW_TUNNEL_WS_PATH}?${PREVIEW_TUNNEL_PARAMS.port}=${port}&wsToken=t`;
  return { tunnelUrl, opened };
}

function makeForwards(resolve: (port: number) => string | null) {
  const forwards = new LoopbackForwards({
    resolveTunnelUrl: async (_environmentId, port) => resolve(port),
  });
  cleanups.push(() => forwards.stopAll());
  return forwards;
}

async function get(port: number, path = "/") {
  const response = await fetch(`http://127.0.0.1:${port}${path}`);
  return { status: response.status, body: await response.text() };
}

describe("LoopbackForwards", () => {
  it("forwards the node's port on the same local port, Host untouched", async () => {
    const dev = await startDevServer();
    const remotePort = await freePort();
    const node = await startNode((port) => (port === remotePort ? portOf(dev.server) : null));
    const forwards = makeForwards(node.tunnelUrl);
    const changes: (readonly PreviewForward[])[] = [];
    forwards.onChange((list) => changes.push(list));

    const forward = await forwards.acquire("env-a", remotePort, "tab-1");

    expect(forward).toEqual({ environmentId: "env-a", remotePort, localPort: remotePort });
    expect(changes.at(-1)).toEqual([forward]);
    expect(await get(forward.localPort)).toEqual({
      status: 200,
      body: `remote page for 127.0.0.1:${remotePort}`,
    });
    expect(dev.hosts).toEqual([`127.0.0.1:${remotePort}`]);
  });

  it("carries WebSocket upgrades (HMR) both ways", async () => {
    const dev = await startDevServer();
    const remotePort = await freePort();
    const node = await startNode((port) => (port === remotePort ? portOf(dev.server) : null));
    const forward = await makeForwards(node.tunnelUrl).acquire("env-a", remotePort, "tab-1");

    const socket = new WebSocket(`ws://localhost:${forward.localPort}/hmr`);
    cleanups.push(() => socket.terminate());
    await new Promise((resolve, reject) => {
      socket.once("open", resolve);
      socket.once("error", reject);
    });
    const echoed = new Promise<string>((resolve) =>
      socket.once("message", (data: Buffer) => resolve(data.toString())),
    );
    socket.send("update");
    expect(await echoed).toBe("update");
  });

  it("moves to a free port when the node's port is taken here, never reaching the local one", async () => {
    const dev = await startDevServer();
    let decoyHits = 0;
    const decoy = await listen(
      Http.createServer((_request, response) => {
        decoyHits++;
        response.end("decoy");
      }),
    );
    const remotePort = portOf(decoy);
    const node = await startNode((port) => (port === remotePort ? portOf(dev.server) : null));

    const forward = await makeForwards(node.tunnelUrl).acquire("env-a", remotePort, "tab-1");

    expect(forward.localPort).not.toBe(remotePort);
    expect((await get(forward.localPort)).body).toBe(
      `remote page for 127.0.0.1:${forward.localPort}`,
    );
    expect(decoyHits).toBe(0);
  });

  it("refuses a port nothing listens on, and binds nothing", async () => {
    const remotePort = await freePort();
    const node = await startNode(() => null);
    const forwards = makeForwards(node.tunnelUrl);

    const failure = await forwards.acquire("env-a", remotePort, "tab-1").catch((error) => error);

    expect(failure).toBeInstanceOf(PreviewForwardError);
    expect((failure as PreviewForwardError).reason).toBe("not-listening");
    expect(forwards.list()).toEqual([]);
  });

  it("refuses an environment whose loopback is this computer's", async () => {
    const dev = await startDevServer();
    // Every port of this "node" is this machine's own.
    const node = await startNode((port) => port);
    const forwards = makeForwards(node.tunnelUrl);

    const failure = await forwards
      .acquire("env-self", portOf(dev.server), "tab-1")
      .catch((error) => error);

    expect((failure as PreviewForwardError).reason).toBe("same-machine");
    expect(forwards.list()).toEqual([]);
  });

  it("stops once its last owner lets go, closing the listener", async () => {
    const dev = await startDevServer();
    const remotePort = await freePort();
    const node = await startNode((port) => (port === remotePort ? portOf(dev.server) : null));
    const forwards = makeForwards(node.tunnelUrl);
    const first = await forwards.acquire("env-a", remotePort, "tab-1");
    const second = await forwards.acquire("env-a", remotePort, "tab-2");
    expect(second).toEqual(first);

    forwards.retainOwners(new Set(["tab-2"]));
    expect(forwards.list()).toEqual([first]);
    forwards.release("tab-2");

    expect(forwards.list()).toEqual([]);
    await expect(get(first.localPort)).rejects.toThrow();
  });

  it("answers with an error page, not a local page, once the node refuses", async () => {
    const dev = await startDevServer();
    const remotePort = await freePort();
    let reachable = true;
    let resolvable = true;
    const node = await startNode((port) =>
      reachable && port === remotePort ? portOf(dev.server) : null,
    );
    const forwards = makeForwards((port) => (resolvable ? node.tunnelUrl(port) : null));
    const forward = await forwards.acquire("env-a", remotePort, "tab-1");

    reachable = false;
    expect(await get(forward.localPort)).toEqual({
      status: 502,
      body: `Nothing listens on port ${remotePort} on the environment.\n`,
    });
    resolvable = false;
    expect((await get(forward.localPort)).body).toBe(
      "The environment cannot be reached for port forwarding right now.\n",
    );
  });

  it("stops every forward of an environment", async () => {
    const dev = await startDevServer();
    const remotePort = await freePort();
    const node = await startNode((port) => (port === remotePort ? portOf(dev.server) : null));
    const forwards = makeForwards(node.tunnelUrl);
    const forward = await forwards.acquire("env-a", remotePort, "tab-1");

    const socket = new WebSocket(`ws://localhost:${forward.localPort}/hmr`);
    await new Promise((resolve) => socket.once("open", resolve));
    const closed = new Promise((resolve) => socket.once("close", resolve));
    forwards.stopEnvironment("env-a");

    await closed;
    expect(forwards.list()).toEqual([]);
  });
});
