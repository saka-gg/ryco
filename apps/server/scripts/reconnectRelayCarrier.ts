/**
 * Carries RPC messages between a measuring client and a node the way a relay channel does, so
 * `measure-reconnect-catch-up.ts` counts the bytes a phone reads on the relay route. Every
 * transformation is the production module, unchanged: the node's response compressor and its
 * allowlist (`ws/relayResponseCompression.ts`), E2EE records (`relayE2eeSession`), message
 * chunks (`relayMessageChunks`), relay frames (`relayCodec`) and the Hub session envelope
 * (`hubSessionCodec`):
 *
 *   client ── session(relay(chunk(E2EE(RPC JSON)))) ──> carrier ── RPC JSON ──> node's /ws
 *   client <─ session(relay(chunk(E2EE(deflate(RPC JSON))))) ── carrier <── RPC JSON ── node
 *
 * The node is a real server process that sees an ordinary WebSocket client, so chunking of its
 * streams and its waits for the client's acknowledgements are its own.
 *
 * What is NOT here, and is therefore not measured: a Hub (tickets, flow control, transfer
 * budgets, its own queueing and distance), the Noise handshake (both ends start from the same
 * fixed keys, which only a loopback bench may do) and the relay's own keepalive. Both arms of a
 * comparison would pay them alike.
 *
 * @module reconnectRelayCarrier
 */
import { createServer } from "node:http";
import type { AddressInfo, Socket as TcpSocket } from "node:net";
import { inflateRawSync } from "node:zlib";

import { NodeWS } from "@effect/platform-node-shared/NodeSocket";
import {
  RELAY_INITIAL_LIMITS,
  type RelayChannelId,
  type RelayDataFrame,
} from "@ryco/contracts/relay";
import { decodeHubSessionFrame, encodeHubSessionFrame } from "@ryco/shared/hubSessionCodec";
import { decodeRelayFrame, encodeRelayFrame } from "@ryco/shared/relayCodec";
import { e2eeChannelSizeBudget } from "@ryco/shared/relayE2eeConstants";
import { E2eeRecordSession } from "@ryco/shared/relayE2eeSession";
import {
  E2EE_INNER_TYPE_RPC,
  E2EE_SUITE_25519_CHACHAPOLY_SHA256,
  type E2eeDirection,
} from "@ryco/shared/relayE2eeWire";
import { prepareRelayMessage, RelayMessageAssembler } from "@ryco/shared/relayMessageChunks";
import {
  appendRelayCompressionAdvertisement,
  decodeCompressedRelayPayload,
  isCompressedRelayPayload,
} from "@ryco/shared/relayPayloadCompression";

import { RelayResponseCompressor } from "../src/ws/relayResponseCompression.ts";

type NodeWebSocket = InstanceType<typeof NodeWS.WebSocket>;

const encoder = new TextEncoder();
const decoder = new TextDecoder();
const PROTOCOL = { protocolMajor: 1, protocolMinor: 3 } as const;
const CHANNEL_ID = `ch_${"b".repeat(22)}` as RelayChannelId;
const STREAM_ID = 1;
const { plaintextCeiling: PLAINTEXT_CEILING, effectiveMessageCeiling: MESSAGE_CEILING } =
  e2eeChannelSizeBudget(RELAY_INITIAL_LIMITS);

const messageBytes = (data: Buffer | ArrayBuffer | Buffer[]): Uint8Array =>
  Array.isArray(data)
    ? Buffer.concat(data)
    : data instanceof ArrayBuffer
      ? new Uint8Array(data)
      : data;

/**
 * One end of a channel: whole RPC messages in and out, session frames on the wire. `sent` and
 * received messages keep their order; a violation of any layer throws.
 */
export class RelayCarrierEnd {
  readonly #record: E2eeRecordSession;
  readonly #assembler = new RelayMessageAssembler();
  readonly #transmit: (frame: Uint8Array) => void;
  #sequence = 0;
  #sending: Promise<void> = Promise.resolve();

  constructor(sendDirection: E2eeDirection, transmit: (frame: Uint8Array) => void) {
    this.#transmit = transmit;
    // Fixed loopback-only keys: a handshake would put the same shape of key here. The session
    // owns and erases its buffers, so each end gets its own.
    this.#record = new E2eeRecordSession({
      secrets: {
        epochSecretC2N: new Uint8Array(32).fill(1),
        epochSecretN2C: new Uint8Array(32).fill(2),
        exporterSecret: new Uint8Array(32).fill(3),
        serverConfirmationKey: new Uint8Array(32).fill(4),
      },
      suite: E2EE_SUITE_25519_CHACHAPOLY_SHA256,
      sessionBindingHash: new Uint8Array(32).fill(5),
      sendDirection,
      plaintextCeiling: PLAINTEXT_CEILING,
    });
  }

  send(message: Uint8Array): Promise<void> {
    this.#sending = this.#sending.then(() => this.#send(message));
    return this.#sending;
  }

  async #send(message: Uint8Array) {
    const result = await this.#record.protect({
      innerType: E2EE_INNER_TYPE_RPC,
      body: message,
      admit: () => true,
      transmit: (envelope) => {
        const prepared = prepareRelayMessage(envelope, {
          maxChunkBytes: RELAY_INITIAL_LIMITS.maxDataChunkBytes,
          maxMessageBytes: MESSAGE_CEILING,
          peerSupportsChunking: true,
        });
        if (prepared.kind === "error") throw new Error(`Relay chunking: ${prepared.reason}`);
        for (const payload of prepared.payloads) {
          const relay = encodeRelayFrame({
            type: "data",
            ...PROTOCOL,
            channelId: CHANNEL_ID,
            sequence: this.#sequence++ as RelayDataFrame["sequence"],
            payload,
          });
          if (!relay.ok) throw new Error(`Relay frame: ${relay.error.code}`);
          const session = encodeHubSessionFrame({
            type: "data",
            streamId: STREAM_ID,
            payload: relay.value,
          });
          if (!session.ok) throw new Error("Hub session frame could not be encoded");
          this.#transmit(session.value);
        }
        return { kind: "sent" };
      },
    });
    if (result.kind !== "protected") throw new Error(`Relay record: ${result.kind}`);
  }

  /** The RPC message a session frame completes (possibly compressed), or null for a part. */
  receive(frame: Uint8Array): Uint8Array | null {
    const session = decodeHubSessionFrame(frame, { protocolVersion: 2 });
    if (!session.ok || session.value.type !== "data") throw new Error("Bad Hub session frame");
    const relay = decodeRelayFrame(session.value.payload);
    if (!relay.ok || relay.value.type !== "data") throw new Error("Bad relay frame");
    const assembled = this.#assembler.push(relay.value.payload);
    if (assembled.kind === "error") throw new Error(`Relay reassembly: ${assembled.reason}`);
    if (assembled.kind === "pending") return null;
    const opened = this.#record.unprotect(assembled.message);
    if (opened.kind !== "authenticated") throw new Error(`Relay record: ${opened.reason}`);
    return opened.body;
  }
}

/** The inflated RPC JSON of a received message. */
export function inflateRelayMessage(message: Uint8Array): Uint8Array {
  if (!isCompressedRelayPayload(message)) return message;
  const decoded = decodeCompressedRelayPayload(message);
  if (decoded.kind !== "ok") throw new Error(`Compressed relay payload: ${decoded.reason}`);
  return inflateRawSync(decoded.body);
}

/**
 * The client's socket: the WebSocket surface the RPC client uses, with JSON text messages in
 * and out and the relay's bytes on the wire.
 */
export class RelayCarrierSocket extends EventTarget {
  /** The WebSocket underneath, whose TCP socket the bench reads its byte counters from. */
  readonly wire: NodeWebSocket;
  readonly #end: RelayCarrierEnd;
  #advertised = false;

  constructor(url: string) {
    super();
    this.wire = new NodeWS.WebSocket(url, { perMessageDeflate: false });
    this.#end = new RelayCarrierEnd("c2n", (frame) => this.wire.send(frame));
    this.wire.on("open", () => this.dispatchEvent(new Event("open")));
    this.wire.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
      const message = this.#end.receive(messageBytes(data));
      if (message === null) return;
      this.dispatchEvent(
        new MessageEvent("message", { data: decoder.decode(inflateRelayMessage(message)) }),
      );
    });
    this.wire.on("error", () => this.dispatchEvent(new Event("error")));
    this.wire.on("close", (code: number) =>
      this.dispatchEvent(Object.assign(new Event("close"), { code, reason: "" })),
    );
  }

  get readyState(): number {
    return this.wire.readyState;
  }

  send(data: string | Uint8Array): void {
    const bytes = typeof data === "string" ? encoder.encode(data) : data;
    // Like the apps' relay engine: the first message says this client inflates.
    const message = this.#advertised ? bytes : appendRelayCompressionAdvertisement(bytes);
    this.#advertised = true;
    this.#end.send(message).catch(() => this.wire.terminate());
  }

  close(code?: number, reason?: string): void {
    this.wire.close(code, reason);
  }
}

/** The node's end of one channel: the relay's bytes on one side, the node's `/ws` on the other. */
function serveChannel(client: NodeWebSocket, nodeUrl: string) {
  const node = new NodeWS.WebSocket(nodeUrl, { perMessageDeflate: false });
  const fail = () => {
    client.terminate();
    node.terminate();
  };
  const end = new RelayCarrierEnd("n2c", (frame) => client.send(frame));
  const compressor = new RelayResponseCompressor({
    maxMessageBytes: PLAINTEXT_CEILING,
    // The fixture's turns all ended: no thread has a running one.
    turnState: { runningTurnOf: async () => null },
  });
  const waiting: string[] = [];
  const toNode = (text: string) => {
    if (node.readyState === NodeWS.WebSocket.OPEN) node.send(text);
    else waiting.push(text);
  };
  node.on("open", () => {
    for (const text of waiting.splice(0)) node.send(text);
  });
  client.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
    try {
      const message = end.receive(messageBytes(data));
      if (message === null) return;
      const decoded: unknown = JSON.parse(decoder.decode(compressor.acceptInbound(message)));
      for (const item of Array.isArray(decoded) ? decoded : [decoded]) {
        if (compressor.admitInbound(item)) toNode(JSON.stringify(item));
      }
    } catch {
      fail();
    }
  });
  // One response at a time, as under the node's output lock: compression keeps the order.
  let responding: Promise<void> = Promise.resolve();
  const encode = (response: unknown) => encoder.encode(JSON.stringify(response));
  node.on("message", (data: Buffer | ArrayBuffer | Buffer[]) => {
    const text = decoder.decode(messageBytes(data));
    responding = responding
      .then(async () => {
        const decoded: unknown = JSON.parse(text);
        for (const response of Array.isArray(decoded) ? decoded : [decoded]) {
          for (const part of await compressor.encode(response, encode(response), encode)) {
            await end.send(part);
          }
        }
      })
      .catch(fail);
  });
  for (const socket of [client, node]) {
    socket.on("error", fail);
    socket.on("close", fail);
  }
}

export interface RelayCarrier {
  readonly port: number;
  readonly close: () => Promise<void>;
}

/** Listens on loopback; a client's path and query are passed on to the node's port. */
export async function startRelayCarrier(nodePort: number): Promise<RelayCarrier> {
  const server = createServer();
  const sockets = new NodeWS.WebSocketServer({ noServer: true, perMessageDeflate: false });
  server.on("upgrade", (request, socket, head) => {
    sockets.handleUpgrade(request, socket as TcpSocket, head, (client) =>
      serveChannel(client, `ws://127.0.0.1:${nodePort}${request.url ?? "/ws"}`),
    );
  });
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  return {
    port: (server.address() as AddressInfo).port,
    close: async () => {
      for (const client of sockets.clients) client.terminate();
      server.closeAllConnections();
      await new Promise<void>((done) => server.close(() => done()));
    },
  };
}
