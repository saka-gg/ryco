import type { AddressInfo } from "node:net";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts";
import { afterEach, describe, expect, it } from "vitest";

import { readFixtureCorpus } from "./reconnectCatchUpFixture.ts";
import { RelayCarrierSocket, startRelayCarrier } from "./reconnectRelayCarrier.ts";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) await cleanup();
});

/** A node that answers any request with these stream chunks, and a client on the carrier. */
async function open(chunks: ReadonlyArray<unknown>) {
  const node = new NodeWS.WebSocketServer({ port: 0, host: "127.0.0.1" });
  cleanups.push(() => new Promise((done) => node.close(done)));
  await new Promise((done) => node.once("listening", done));
  const seenByNode: unknown[] = [];
  node.on("connection", (socket) => {
    socket.on("message", (data) => {
      const message = JSON.parse(String(data)) as { readonly _tag: string; readonly id?: string };
      seenByNode.push(message);
      if (message._tag !== "Request") return;
      for (const value of chunks) {
        socket.send(JSON.stringify({ _tag: "Chunk", requestId: message.id, values: [value] }));
      }
    });
  });
  const carrier = await startRelayCarrier((node.address() as AddressInfo).port);
  cleanups.push(() => carrier.close());
  const client = new RelayCarrierSocket(`ws://127.0.0.1:${carrier.port}/ws?wsToken=t`);
  cleanups.push(() => client.close());
  await new Promise((done) => client.addEventListener("open", done, { once: true }));
  const wireBytes: number[] = [];
  client.wire.on("message", (data: Buffer) => wireBytes.push(data.byteLength));
  const received: string[] = [];
  const all = new Promise<void>((done) =>
    client.addEventListener("message", (event) => {
      received.push((event as MessageEvent<string>).data);
      if (received.length === chunks.length) done();
    }),
  );
  return { client, node, received, wireBytes, seenByNode, all };
}

describe("the relay carrier", () => {
  const text = readFixtureCorpus().text.slice(0, 300_000);

  it("compresses a thread window, sends its events as they are, and keeps both intact", async () => {
    const snapshot = { kind: "snapshot", text };
    const event = { kind: "slim-event", text };
    const { client, received, wireBytes, seenByNode, all } = await open([snapshot, event]);
    const request = {
      _tag: "Request",
      id: "1",
      tag: ORCHESTRATION_WS_METHODS.subscribeThreadWindow,
      payload: { threadId: "thread" },
    };
    client.send(JSON.stringify(request));
    await all;
    // The compression advertisement stays on the carrier; the node sees plain JSON.
    expect(seenByNode).toEqual([request]);
    expect(received.map((message) => JSON.parse(message).values[0])).toEqual([snapshot, event]);
    // The window fits one compressed frame; the event's 300 KB need two plain ones.
    expect(wireBytes).toHaveLength(3);
    expect(wireBytes[0]).toBeLessThan(text.length / 1.8);
    expect(wireBytes[1]! + wireBytes[2]!).toBeGreaterThan(text.length);
  });

  it("ends the client's connection when the node's ends", async () => {
    const { client, node, all } = await open([{ kind: "resumed" }]);
    client.send(JSON.stringify({ _tag: "Request", id: "1", tag: "any", payload: {} }));
    await all;
    const closed = new Promise((done) => client.addEventListener("close", done, { once: true }));
    for (const socket of node.clients) socket.terminate();
    await closed;
    expect(client.readyState).toBe(NodeWS.WebSocket.CLOSED);
  });
});
