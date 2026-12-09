/**
 * Preview port forwards: a TCP listener on this computer's `127.0.0.1` for one loopback port of
 * another environment (a remote node). Each connection the listener accepts rides one preview
 * tunnel WebSocket (`@ryco/shared/previewTunnel`) to the node, which connects it to that port on
 * its own loopback. The bytes pass through untouched, so HTTP, streaming responses and WebSocket
 * upgrades (HMR) work as they do on the node, with the `Host` and `Origin` the local browser sent.
 *
 * - The listener takes the node's port number when it is free here, so the page keeps its
 *   origin (`localhost:5173` stays `localhost:5173`), and any free port otherwise.
 * - Each connection asks for a fresh tunnel URL (`resolveTunnelUrl`): the renderer mints it from
 *   the route it uses now, with a short-lived socket token, so a route change is followed and a
 *   lost session stops new connections at once.
 * - Backpressure both ways: the WebSocket pauses while this side cannot write, and this side
 *   stops reading while the WebSocket holds more than `MAX_UNSENT_BYTES` unsent.
 * - A forward never falls back to this computer: while it exists it holds its port, and a
 *   connection the node refuses ends with a short error page.
 * - An environment whose loopback is this computer's (a saved route back to this machine) is
 *   refused: its tunnel would reach this listener again and loop.
 *
 * @module previewForward/loopbackForwards
 */
import * as Crypto from "node:crypto";
import * as Net from "node:net";

import {
  PREVIEW_TUNNEL_REFUSAL_HEADER,
  type PreviewTunnelRefusal,
  isPreviewTunnelRefusal,
} from "@ryco/shared/previewTunnel";
import WebSocket from "ws";

/** This side stops reading the page while the tunnel holds more than this unsent. */
export const MAX_UNSENT_BYTES = 1024 * 1024;
/** Connections one forward carries at once; a page opens a handful. */
export const MAX_CONNECTIONS_PER_FORWARD = 64;
const LISTEN_HOST = "127.0.0.1";
const PROBE_TIMEOUT_MS = 5_000;

export interface PreviewForward {
  readonly environmentId: string;
  readonly remotePort: number;
  readonly localPort: number;
}

/** Why a forward cannot reach the port. */
export type PreviewForwardRefusal = PreviewTunnelRefusal | "same-machine" | "unavailable";

export class PreviewForwardError extends Error {
  readonly reason: PreviewForwardRefusal;
  constructor(reason: PreviewForwardRefusal, message: string) {
    super(message);
    this.name = "PreviewForwardError";
    this.reason = reason;
  }
}

export interface LoopbackForwardsOptions {
  /**
   * A fresh tunnel URL for one connection to `remotePort` on the environment, or `null` when
   * the environment has no route that carries tunnels right now.
   */
  readonly resolveTunnelUrl: (environmentId: string, remotePort: number) => Promise<string | null>;
  /** Opens the tunnel socket; `ws` by default. */
  readonly openSocket?: (url: string) => WebSocket;
}

interface ForwardEntry {
  readonly forward: PreviewForward;
  readonly server: Net.Server;
  readonly connections: Set<() => void>;
  /** Tabs (or other owners) that use the forward; it stops when the last one lets go. */
  readonly owners: Set<string>;
}

type ProbeOutcome =
  | { readonly kind: "open"; readonly socket: WebSocket }
  | { readonly kind: "refused"; readonly reason: PreviewForwardRefusal };

const keyOf = (environmentId: string, remotePort: number) => `${environmentId}\u0000${remotePort}`;

export class LoopbackForwards {
  private readonly entries = new Map<string, ForwardEntry>();
  private readonly starting = new Map<string, Promise<ForwardEntry>>();
  private readonly listeners = new Set<(forwards: readonly PreviewForward[]) => void>();
  /** Whether an environment's loopback is this computer's, once known. */
  private readonly sharedLoopback = new Map<string, boolean>();
  private readonly resolveTunnelUrl: LoopbackForwardsOptions["resolveTunnelUrl"];
  private readonly openSocket: (url: string) => WebSocket;

  constructor(options: LoopbackForwardsOptions) {
    this.resolveTunnelUrl = options.resolveTunnelUrl;
    this.openSocket =
      options.openSocket ??
      ((url) => new WebSocket(url, { perMessageDeflate: false, handshakeTimeout: 10_000 }));
  }

  list(): readonly PreviewForward[] {
    return [...this.entries.values()].map((entry) => entry.forward);
  }

  onChange(listener: (forwards: readonly PreviewForward[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * The forward of `remotePort` on the environment, started if needed, held for `owner`. Fails
   * with a `PreviewForwardError` when the node refuses the port (nothing listens, forwarding is
   * off, the session may not) or the environment shares this computer's loopback.
   */
  async acquire(environmentId: string, remotePort: number, owner: string): Promise<PreviewForward> {
    const key = keyOf(environmentId, remotePort);
    const existing = this.entries.get(key);
    if (existing) {
      existing.owners.add(owner);
      return existing.forward;
    }
    let pending = this.starting.get(key);
    if (!pending) {
      pending = this.start(environmentId, remotePort).finally(() => this.starting.delete(key));
      this.starting.set(key, pending);
    }
    const entry = await pending;
    if (this.entries.get(key) !== entry) {
      throw new PreviewForwardError("unavailable", "The forward stopped while it started.");
    }
    entry.owners.add(owner);
    return entry.forward;
  }

  /** Lets go of every forward `owner` holds; forwards nobody holds any more stop. */
  release(owner: string): void {
    for (const entry of [...this.entries.values()]) {
      if (entry.owners.delete(owner) && entry.owners.size === 0) this.stopEntry(entry);
    }
  }

  /** Keeps only the owners in `owners`: forwards held by nobody else stop. */
  retainOwners(owners: ReadonlySet<string>): void {
    for (const entry of [...this.entries.values()]) {
      for (const owner of entry.owners) if (!owners.has(owner)) entry.owners.delete(owner);
      if (entry.owners.size === 0) this.stopEntry(entry);
    }
  }

  /** Stops every forward of the environment, for example when its session ended. */
  stopEnvironment(environmentId: string): void {
    this.sharedLoopback.delete(environmentId);
    for (const entry of [...this.entries.values()]) {
      if (entry.forward.environmentId === environmentId) this.stopEntry(entry);
    }
  }

  stopAll(): void {
    this.sharedLoopback.clear();
    for (const entry of [...this.entries.values()]) this.stopEntry(entry);
  }

  private publish(): void {
    const forwards = this.list();
    for (const listener of this.listeners) listener(forwards);
  }

  private stopEntry(entry: ForwardEntry): void {
    const key = keyOf(entry.forward.environmentId, entry.forward.remotePort);
    if (this.entries.get(key) !== entry) return;
    this.entries.delete(key);
    entry.server.close();
    for (const cut of [...entry.connections]) cut();
    this.publish();
  }

  private async start(environmentId: string, remotePort: number): Promise<ForwardEntry> {
    if (await this.sharesLoopback(environmentId)) {
      throw new PreviewForwardError(
        "same-machine",
        "This environment runs on this computer: open its localhost directly.",
      );
    }
    // The port answers before anything binds here, so a typo or a stopped dev server reads as
    // such instead of as a blank page.
    const check = await this.probe(environmentId, remotePort);
    if (check.kind === "refused") throw refusalError(check.reason, remotePort);
    check.socket.close();
    const server = await listen(remotePort);
    const address = server.address() as Net.AddressInfo;
    const entry: ForwardEntry = {
      forward: { environmentId, remotePort, localPort: address.port },
      server,
      connections: new Set(),
      owners: new Set(),
    };
    server.on("connection", (local) => this.carry(entry, local));
    this.entries.set(keyOf(environmentId, remotePort), entry);
    this.publish();
    return entry;
  }

  /**
   * Whether the environment's loopback is this computer's: a nonce sent through a tunnel to a
   * port that only this process listens on comes back here. Asked once per environment.
   */
  private async sharesLoopback(environmentId: string): Promise<boolean> {
    const known = this.sharedLoopback.get(environmentId);
    if (known !== undefined) return known;
    const nonce = Crypto.randomBytes(16);
    let arrived = false;
    const probeServer = Net.createServer((socket) => {
      socket.on("error", () => undefined);
      let received = Buffer.alloc(0);
      socket.on("data", (chunk: Buffer) => {
        received = Buffer.concat([received, chunk]).subarray(0, nonce.length);
        if (received.length === nonce.length && received.equals(nonce)) arrived = true;
      });
    });
    await new Promise<void>((resolve, reject) => {
      probeServer.once("error", reject);
      probeServer.listen(0, LISTEN_HOST, () => resolve());
    });
    try {
      const probePort = (probeServer.address() as Net.AddressInfo).port;
      const outcome = await this.probe(environmentId, probePort);
      if (outcome.kind === "refused") {
        // A node that cannot reach the probe port is another machine; any other refusal says
        // nothing about where it runs.
        if (outcome.reason !== "not-listening") throw refusalError(outcome.reason, probePort);
        this.sharedLoopback.set(environmentId, false);
        return false;
      }
      await new Promise<void>((resolve) => outcome.socket.send(nonce, () => resolve()));
      const deadline = Date.now() + 1_000;
      while (!arrived && Date.now() < deadline) await delay(25);
      outcome.socket.close();
      this.sharedLoopback.set(environmentId, arrived);
      return arrived;
    } finally {
      probeServer.close();
    }
  }

  /** Opens one tunnel to `remotePort`, or the node's reason for refusing it. */
  private async probe(environmentId: string, remotePort: number): Promise<ProbeOutcome> {
    const url = await this.resolveTunnelUrl(environmentId, remotePort).catch(() => null);
    if (url === null) return { kind: "refused", reason: "unavailable" };
    const socket = this.openSocket(url);
    socket.binaryType = "nodebuffer";
    return await new Promise<ProbeOutcome>((resolve) => {
      const timer = setTimeout(() => {
        socket.terminate();
        resolve({ kind: "refused", reason: "unavailable" });
      }, PROBE_TIMEOUT_MS);
      socket.once("open", () => {
        clearTimeout(timer);
        resolve({ kind: "open", socket });
      });
      socket.once("unexpected-response", (_request, response) => {
        clearTimeout(timer);
        const header = response.headers[PREVIEW_TUNNEL_REFUSAL_HEADER];
        response.resume();
        socket.terminate();
        resolve({
          kind: "refused",
          reason: isPreviewTunnelRefusal(header) ? header : "unavailable",
        });
      });
      socket.once("error", () => {
        clearTimeout(timer);
        resolve({ kind: "refused", reason: "unavailable" });
      });
    });
  }

  /** Carries one accepted connection over its own tunnel. */
  private carry(entry: ForwardEntry, local: Net.Socket): void {
    local.on("error", () => undefined);
    if (entry.connections.size >= MAX_CONNECTIONS_PER_FORWARD) {
      local.destroy();
      return;
    }
    // Nothing is read until the tunnel is open: the page's bytes wait in its own socket.
    local.pause();
    local.setNoDelay(true);
    let socket: WebSocket | null = null;
    let done = false;
    const cut = () => {
      if (done) return;
      done = true;
      entry.connections.delete(cut);
      local.destroy();
      socket?.terminate();
    };
    entry.connections.add(cut);
    local.once("close", () => {
      if (done) return;
      done = true;
      entry.connections.delete(cut);
      // Whatever the tunnel still holds unsent goes out before the close.
      socket?.close(1000);
    });
    const { environmentId, remotePort } = entry.forward;
    void this.probe(environmentId, remotePort).then((outcome) => {
      if (done) {
        if (outcome.kind === "open") outcome.socket.terminate();
        return;
      }
      if (outcome.kind === "refused") {
        local.end(refusalPage(outcome.reason, remotePort));
        return;
      }
      socket = outcome.socket;
      pipe(local, outcome.socket, cut);
    });
  }
}

/** Pipes an open tunnel socket and the local connection into each other, with backpressure. */
function pipe(local: Net.Socket, socket: WebSocket, cut: () => void): void {
  socket.on("message", (data: Buffer, isBinary: boolean) => {
    if (!isBinary) return cut();
    if (!local.write(data)) {
      socket.pause();
      local.once("drain", () => socket.resume());
    }
  });
  socket.on("close", () => local.end());
  socket.on("error", cut);
  let paused = false;
  local.on("data", (chunk: Buffer) => {
    socket.send(chunk, { binary: true }, (error) => {
      if (error) return cut();
      if (paused && socket.bufferedAmount <= MAX_UNSENT_BYTES / 2) {
        paused = false;
        local.resume();
      }
    });
    if (!paused && socket.bufferedAmount > MAX_UNSENT_BYTES) {
      paused = true;
      local.pause();
    }
  });
  local.on("end", () => socket.close(1000));
  local.resume();
}

/** Listens on `port` here when it is free, and on any free port otherwise. */
async function listen(port: number): Promise<Net.Server> {
  try {
    return await listenOn(port);
  } catch {
    return await listenOn(0);
  }
}

function listenOn(port: number): Promise<Net.Server> {
  return new Promise((resolve, reject) => {
    const server = Net.createServer({ pauseOnConnect: true });
    server.once("error", reject);
    server.listen({ port, host: LISTEN_HOST, exclusive: true }, () => {
      server.off("error", reject);
      server.on("error", () => undefined);
      resolve(server);
    });
  });
}

const REFUSAL_MESSAGES: Readonly<Record<PreviewForwardRefusal, (port: number) => string>> = {
  disabled: () => "Port forwarding is turned off on this environment.",
  forbidden: () => "This session may not forward ports from the environment.",
  "forbidden-port": (port) => `Port ${port} is the environment's own server and is not forwarded.`,
  "invalid-request": (port) => `Port ${port} cannot be forwarded.`,
  "not-listening": (port) => `Nothing listens on port ${port} on the environment.`,
  capacity: () => "The environment has as many forwarded connections open as it allows.",
  "same-machine": () => "This environment runs on this computer.",
  unavailable: () => "The environment cannot be reached for port forwarding right now.",
};

function refusalError(reason: PreviewForwardRefusal, port: number): PreviewForwardError {
  return new PreviewForwardError(reason, REFUSAL_MESSAGES[reason](port));
}

/** What a refused connection answers, so the page says why instead of going blank. */
export function refusalPage(reason: PreviewForwardRefusal, port: number): string {
  const body = `${REFUSAL_MESSAGES[reason](port)}\n`;
  return [
    "HTTP/1.1 502 Bad Gateway",
    "content-type: text/plain; charset=utf-8",
    "cache-control: no-store",
    `content-length: ${Buffer.byteLength(body)}`,
    "connection: close",
    "",
    body,
  ].join("\r\n");
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
