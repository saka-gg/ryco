import * as Net from "node:net";

import { Effect, Fiber } from "effect";
import { Socket } from "effect/socket";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  connectLoopback,
  MAX_UNSENT_BYTES,
  PreviewTunnelAdmission,
  pumpPreviewTunnel,
  type TunnelSocket,
} from "./previewTunnelPump.ts";

const servers: Net.Server[] = [];
const accepted = new Set<Net.Socket>();
afterEach(async () => {
  for (const socket of accepted) socket.destroy();
  accepted.clear();
  for (const server of servers.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

async function startServer(onConnection: (socket: Net.Socket) => void): Promise<number> {
  const server = Net.createServer((socket) => {
    accepted.add(socket);
    socket.on("error", () => undefined);
    onConnection(socket);
  });
  servers.push(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  return (server.address() as Net.AddressInfo).port;
}

/** Lets every callback already queued run: a pump that would keep going gets its chance. */
const settle = async () => {
  for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
};

describe("connectLoopback", () => {
  it("connects to the port on loopback, and answers null when nothing listens", async () => {
    const port = await startServer((socket) => socket.end());
    const socket = await Effect.runPromise(connectLoopback(port));
    expect(socket?.remoteAddress).toBe("127.0.0.1");
    socket?.destroy();

    const closed = await startServer(() => undefined);
    await new Promise<void>((resolve) => servers.pop()!.close(() => resolve()));
    expect(await Effect.runPromise(connectLoopback(closed))).toBeNull();
  });
});

describe("pumpPreviewTunnel", () => {
  it("stops reading the dev server while the socket holds too much unsent", async () => {
    const total = 32 * 1024 * 1024;
    // Resolves once the dev server's own writes back up: nothing reads it any more.
    let backedUp!: () => void;
    const devServerBlocked = new Promise<void>((resolve) => (backedUp = resolve));
    const port = await startServer((socket) => {
      const chunk = Buffer.alloc(64 * 1024, 7);
      let sent = 0;
      const pump = () => {
        while (sent < total) {
          sent += chunk.length;
          if (!socket.write(chunk)) {
            backedUp();
            return void socket.once("drain", pump);
          }
        }
        socket.end();
      };
      pump();
    });
    const tcp = (await Effect.runPromise(connectLoopback(port)))!;
    let written = 0;
    let stuck = true;
    let release: (() => void) | null = null;
    const socket: TunnelSocket = {
      // The page sends nothing and never leaves.
      pull: Effect.never,
      write: (chunk) =>
        Effect.sync(() => {
          if (!(chunk instanceof Socket.CloseEvent)) written += chunk.byteLength;
        }),
      bufferedBytes: () => (stuck ? MAX_UNSENT_BYTES + 1 : 0),
      drained: Effect.callback<void>((resume) => {
        release = () => resume(Effect.void);
      }),
    };
    const fiber = Effect.runFork(pumpPreviewTunnel(socket, tcp));

    await devServerBlocked;
    await settle();
    // One chunk got through before the socket counted as full; the rest waits on the dev server.
    expect(written).toBeGreaterThan(0);
    expect(written).toBeLessThan(1024 * 1024);
    expect(release).not.toBeNull();

    stuck = false;
    release!();
    await Effect.runPromise(Fiber.join(fiber));
    expect(written).toBe(total);
  });

  it("stops reading the page while the dev server does not read", async () => {
    // A dev server that accepts and reads only when told to.
    let devServerSocket!: Net.Socket;
    let onAccept!: () => void;
    const accepted = new Promise<void>((resolve) => (onAccept = resolve));
    const port = await startServer((socket) => {
      socket.pause();
      devServerSocket = socket;
      onAccept();
    });
    const tcp = (await Effect.runPromise(connectLoopback(port)))!;
    await accepted;
    // Resolves once the pump's own write to the dev server backs up.
    let backedUp!: () => void;
    const pumpBlocked = new Promise<void>((resolve) => (backedUp = resolve));
    const write = tcp.write.bind(tcp) as (chunk: Uint8Array) => boolean;
    tcp.write = ((chunk: Uint8Array) => {
      const accepted = write(chunk);
      if (!accepted) backedUp();
      return accepted;
    }) as typeof tcp.write;
    let pulls = 0;
    let pulledWhileBlocked = 0;
    const chunk = new Uint8Array(1024 * 1024);
    const socket: TunnelSocket = {
      pull: Effect.sync(() => {
        pulls++;
        if (tcp.writableNeedDrain) pulledWhileBlocked++;
        return [chunk];
      }),
      write: () => Effect.void,
      bufferedBytes: () => 0,
      drained: Effect.void,
    };
    const fiber = Effect.runFork(pumpPreviewTunnel(socket, tcp));

    await pumpBlocked;
    await settle();
    const whileBlocked = pulls;
    await settle();
    // Kernel buffers took what they could; after that the page is not read at all.
    expect(pulls).toBe(whileBlocked);
    expect(pulledWhileBlocked).toBe(0);

    // Once the dev server reads again, so does the pump.
    const resumed = new Promise<void>((resolve) => tcp.once("drain", () => resolve()));
    devServerSocket.resume();
    await resumed;
    await settle();
    expect(pulls).toBeGreaterThan(whileBlocked);
    await Effect.runPromise(Fiber.interrupt(fiber));
    expect(tcp.destroyed).toBe(true);
  });

  it("closes the socket normally once the dev server ends, after what it sent", async () => {
    const port = await startServer((socket) => socket.end("bye"));
    const tcp = (await Effect.runPromise(connectLoopback(port)))!;
    const sent: Array<Uint8Array | Socket.CloseEvent> = [];
    const socket: TunnelSocket = {
      pull: Effect.never,
      write: (chunk) => Effect.sync(() => void sent.push(chunk)),
      bufferedBytes: () => 0,
      drained: Effect.void,
    };
    await Effect.runPromise(pumpPreviewTunnel(socket, tcp));
    expect(Buffer.from(sent[0] as Uint8Array).toString()).toBe("bye");
    expect((sent[1] as Socket.CloseEvent).code).toBe(1000);
    expect(tcp.destroyed).toBe(true);
  });

  it("refuses text messages: the tunnel carries bytes only", async () => {
    const port = await startServer(() => undefined);
    const tcp = (await Effect.runPromise(connectLoopback(port)))!;
    const sent: Array<Uint8Array | Socket.CloseEvent> = [];
    const socket: TunnelSocket = {
      pull: Effect.succeed(["GET / HTTP/1.1"]),
      write: (chunk) => Effect.sync(() => void sent.push(chunk)),
      bufferedBytes: () => 0,
      drained: Effect.void,
    };
    await Effect.runPromise(pumpPreviewTunnel(socket, tcp));
    expect((sent[0] as Socket.CloseEvent).code).toBe(1003);
    expect(tcp.destroyed).toBe(true);
  });
});

describe("PreviewTunnelAdmission", () => {
  it("bounds tunnels per session and in all, and releases each once", () => {
    const admission = new PreviewTunnelAdmission(2, 3);
    const a1 = admission.acquire("a");
    const a2 = admission.acquire("a");
    expect(a1).not.toBeNull();
    expect(a2).not.toBeNull();
    expect(admission.acquire("a")).toBeNull();
    const b1 = admission.acquire("b");
    expect(b1).not.toBeNull();
    expect(admission.acquire("c")).toBeNull();

    a1!();
    a1!();
    expect(admission.open).toBe(2);
    expect(admission.acquire("a")).not.toBeNull();
  });
});
