/**
 * previewTunnelPump - The preview tunnel's byte pump (`@ryco/shared/previewTunnel`): one TCP
 * connection to a loopback port, carried over one WebSocket, with backpressure both ways and no
 * buffering of whole responses.
 *
 * - Page to node: the socket is read only once the TCP side took the last batch. Effect's
 *   WebSocket reader pauses the `ws` socket above its high-water mark, so a dev server that
 *   stops reading slows the page down instead of filling memory here.
 * - Node to page: the TCP side is read in paused mode, one chunk at a time, and reading stops
 *   while the WebSocket connection holds more than `MAX_UNSENT_BYTES` unsent, until it drains.
 *
 * Either side ending ends the tunnel: the dev server closing its side closes the socket (after
 * what it sent), and the page closing the socket ends the TCP connection.
 *
 * @module previewTunnelPump
 */
import * as NodeNet from "node:net";

import { PREVIEW_TUNNEL_TARGET_HOSTS } from "@ryco/shared/previewTunnel";
import { Effect, Exit } from "effect";
import { Socket } from "effect/socket";

/** Reading the dev server pauses while the socket holds more than this unsent. */
export const MAX_UNSENT_BYTES = 1024 * 1024;
const CONNECT_TIMEOUT_MS = 5_000;

export interface TunnelSocket {
  readonly pull: Effect.Effect<ReadonlyArray<string | Uint8Array>, Socket.SocketError>;
  readonly write: (
    chunk: Uint8Array | Socket.CloseEvent,
  ) => Effect.Effect<void, Socket.SocketError>;
  /** Bytes the connection holds and has not sent yet. */
  readonly bufferedBytes: () => number;
  /** Succeeds once the connection's unsent bytes drained, or it closed. */
  readonly drained: Effect.Effect<void>;
}

/**
 * Connects to `port` on the node's loopback addresses, `127.0.0.1` first and then `::1`, and
 * on nothing else. `null` when neither accepts.
 */
export const connectLoopback = (
  port: number,
  connect: (options: NodeNet.NetConnectOpts) => NodeNet.Socket = NodeNet.createConnection,
): Effect.Effect<NodeNet.Socket | null> =>
  Effect.gen(function* () {
    for (const host of PREVIEW_TUNNEL_TARGET_HOSTS) {
      const socket = yield* connectOne(host, port, connect);
      if (socket !== null) return socket;
    }
    return null;
  });

const connectOne = (
  host: string,
  port: number,
  connect: (options: NodeNet.NetConnectOpts) => NodeNet.Socket,
): Effect.Effect<NodeNet.Socket | null> =>
  Effect.callback<NodeNet.Socket | null>((resume) => {
    const socket = connect({ host, port, timeout: CONNECT_TIMEOUT_MS });
    const settle = (value: NodeNet.Socket | null) => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      socket.off("timeout", onTimeout);
      resume(Effect.succeed(value));
    };
    const onConnect = () => {
      // From here on nothing may throw: a socket error without a listener ends the process.
      // The pump notices the error as the socket closing.
      socket.on("error", () => undefined);
      socket.setTimeout(0);
      socket.setNoDelay(true);
      settle(socket);
    };
    const onError = () => {
      socket.destroy();
      settle(null);
    };
    const onTimeout = () => {
      socket.destroy();
      settle(null);
    };
    socket.once("connect", onConnect);
    socket.once("error", onError);
    socket.once("timeout", onTimeout);
    return Effect.sync(() => {
      socket.off("connect", onConnect);
      socket.off("error", onError);
      socket.off("timeout", onTimeout);
      socket.destroy();
    });
  });

/** The next chunk the TCP side has, `null` once it ended. */
const readTcp = (tcp: NodeNet.Socket): Effect.Effect<Uint8Array | null> =>
  Effect.callback<Uint8Array | null>((resume) => {
    const cleanup = () => {
      tcp.off("readable", attempt);
      tcp.off("end", ended);
      tcp.off("close", ended);
    };
    function ended() {
      cleanup();
      resume(Effect.succeed(null));
    }
    function attempt() {
      const chunk = tcp.read() as Buffer | null;
      if (chunk !== null) {
        cleanup();
        resume(Effect.succeed(chunk));
        return true;
      }
      if (tcp.readableEnded || tcp.destroyed) {
        ended();
        return true;
      }
      return false;
    }
    if (attempt()) return;
    tcp.on("readable", attempt);
    tcp.once("end", ended);
    tcp.once("close", ended);
    return Effect.sync(cleanup);
  });

/** Succeeds once the TCP side took what it was given, or closed. */
const tcpDrained = (tcp: NodeNet.Socket): Effect.Effect<void> =>
  Effect.callback<void>((resume) => {
    if (tcp.destroyed || !tcp.writableNeedDrain) return resume(Effect.void);
    const done = () => {
      tcp.off("drain", done);
      tcp.off("close", done);
      resume(Effect.void);
    };
    tcp.once("drain", done);
    tcp.once("close", done);
    return Effect.sync(() => {
      tcp.off("drain", done);
      tcp.off("close", done);
    });
  });

/** A normal close: the dev server ended the connection. */
export const TUNNEL_CLOSE_NORMAL = 1000;
/** The page sent text: the tunnel carries bytes only. */
export const TUNNEL_CLOSE_UNSUPPORTED = 1003;

/**
 * Pumps bytes until either side ends, then closes both. The TCP socket must already be
 * connected; it is destroyed when this ends, however it ends.
 */
export const pumpPreviewTunnel = (
  socket: TunnelSocket,
  tcp: NodeNet.Socket,
): Effect.Effect<void> => {
  const nodeToPage = Effect.gen(function* () {
    while (true) {
      const chunk = yield* readTcp(tcp);
      if (chunk === null) {
        yield* socket.write(new Socket.CloseEvent(TUNNEL_CLOSE_NORMAL, ""));
        return;
      }
      yield* socket.write(chunk);
      if (socket.bufferedBytes() > MAX_UNSENT_BYTES) yield* socket.drained;
    }
  });
  const pageToNode = Effect.gen(function* () {
    while (true) {
      const chunks = yield* socket.pull;
      for (const chunk of chunks) {
        if (typeof chunk === "string") {
          yield* socket.write(new Socket.CloseEvent(TUNNEL_CLOSE_UNSUPPORTED, "binary only"));
          return;
        }
        if (tcp.destroyed) return;
        if (!tcp.write(chunk)) yield* tcpDrained(tcp);
      }
    }
  });
  return Effect.raceFirst(Effect.exit(nodeToPage), Effect.exit(pageToNode)).pipe(
    Effect.flatMap((exit) =>
      Exit.isSuccess(exit) ? Effect.void : Effect.logDebug("preview tunnel ended", exit.cause),
    ),
    Effect.ensuring(Effect.sync(() => tcp.destroy())),
  );
};

/**
 * Counts open tunnels per session and in all, so one client cannot hold every socket the node
 * has. `acquire` answers whether one more may open; every admitted tunnel releases once.
 */
export class PreviewTunnelAdmission {
  private total = 0;
  private readonly perSession = new Map<string, number>();

  private readonly maxPerSession: number;
  private readonly maxOpen: number;

  constructor(maxPerSession: number, maxOpen: number) {
    this.maxPerSession = maxPerSession;
    this.maxOpen = maxOpen;
  }

  acquire(sessionId: string): (() => void) | null {
    const held = this.perSession.get(sessionId) ?? 0;
    if (held >= this.maxPerSession || this.total >= this.maxOpen) return null;
    this.perSession.set(sessionId, held + 1);
    this.total += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      this.total -= 1;
      const left = (this.perSession.get(sessionId) ?? 1) - 1;
      if (left <= 0) this.perSession.delete(sessionId);
      else this.perSession.set(sessionId, left);
    };
  }

  get open(): number {
    return this.total;
  }
}
