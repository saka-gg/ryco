/**
 * nodeLinkRelayClient - an outbound link's connection through the Hub (`docs/linked-nodes.md`,
 * "Through the Hub"): this node acting on its link's target over the Hub's relay.
 *
 * 1. A single-use ticket from the Hub, asked with a node proof (`NODE_LINK_RELAY_TICKET_PATH`).
 * 2. A WebSocket to the Hub's linked-node route, driven by the same relay engine the apps use
 *    (`HostedRelayEngine`): the ticket in the first frame, one channel, heartbeat and flow
 *    control.
 * 3. End-to-end encryption, always: this node is the IK initiator (suite `0x01`) with the link
 *    key, and verifies the target against the identity it pinned when the link was made. No
 *    legacy fallback: a target that cannot prove that identity is not talked to.
 * 4. The application RPC over the channel, the same client a direct link lends.
 *
 * The Hub only routes. Trust comes from the pin, the link key the target pinned, and the target's
 * own inbound link, never from the Hub.
 *
 * @module nodeLinkRelayClient
 */
import {
  NODE_LINK_RELAY_ROUTE,
  NODE_LINK_RELAY_TICKET_PATH,
  NodeLinkRelayTicketResult,
  type NodeLinkRelayTicketRefusal,
} from "@ryco/contracts/node-link-relay";
import type { NodeLinkHubPin, NodeLinkId, NodeLinkRole } from "@ryco/contracts/node-links";
import { NodeLinkRpcError } from "@ryco/contracts/node-links";
import { WsApplicationRpcGroup } from "@ryco/contracts/node-rpc";
import type { HostedRelayFailure } from "@ryco/client-runtime/authorization";
import { HostedRelayEngine, type RelaySocket } from "@ryco/client-runtime/relay";
import {
  makeRelayE2eeInitiator,
  type RelayE2eeInitiatorAttempt,
} from "@ryco/client-runtime/relay/e2ee";
import { E2EE_SUITE_25519_CHACHAPOLY_SHA256 } from "@ryco/shared/relayE2eeWire";
import { Duration, Effect, Layer, Schedule, Schema, type Scope } from "effect";
import { RpcClient, RpcSerialization } from "effect/rpc";
import * as Socket from "effect/socket/Socket";

import { relayWebSocketUrl } from "../hubConnector/HubRelayTransport.ts";
import { postWithNodeProof } from "../hubConnector/nodeProofPost.ts";
import type { NodeLinkHubAccess } from "./NodeLinkHub.ts";
import { nodeLinkChannelCredentials } from "./nodeLinkChannelKeys.ts";
import type { NodeLinkRpcClient } from "./NodeLinksService.ts";

/** How long the ticket request, and then the channel up to its end-to-end encryption, may take. */
const TICKET_TIMEOUT_MS = 10_000;
const CHANNEL_OPEN_TIMEOUT = Duration.seconds(20);

/** The socket the relay route is opened on; Node's own WebSocket unless a test gives one. */
export interface NodeLinkRelaySocket {
  binaryType: string;
  readonly bufferedAmount: number;
  readonly readyState: number;
  send(data: Uint8Array): void;
  close(code?: number, reason?: string): void;
  addEventListener(
    type: "open" | "message" | "close" | "error",
    listener: (event: any) => void,
  ): void;
}

export interface NodeLinkHubConnectInput {
  readonly linkId: NodeLinkId;
  readonly peerLabel: string;
  /** The target as this node pinned it when the link was made. */
  readonly pin: NodeLinkHubPin;
  /** The link key's private half (PKCS#8). Borrowed: never kept past the handshake. */
  readonly privateKeyPkcs8: Uint8Array;
  readonly access: NodeLinkHubAccess;
  /** The target proved a rotated identity its pin's continuity chain vouches for. */
  readonly onPinUpdated?: (identityFingerprint: string) => void;
  readonly createSocket?: (url: string) => NodeLinkRelaySocket;
  readonly fetch?: typeof fetch;
}

const linkError = (reason: NodeLinkRpcError["reason"], message: string) =>
  new NodeLinkRpcError({ reason, message: message.slice(0, 900) });

const REFUSAL_MESSAGES: Readonly<Record<NodeLinkRelayTicketRefusal, string>> = {
  "link-unknown": "the Hub does not know this link; link the nodes again from an app",
  "link-revoked": "the Hub revoked this link, or one of its nodes",
  "not-link-source": "the Hub has this link for another node",
  "target-offline": "it is not connected to the Hub",
  "target-unsupported": "its Ryco does not take linked nodes through the Hub yet",
  "space-mismatch": "the two nodes are no longer in one Hub space",
  "owner-missing": "whoever linked the nodes is no longer an owner of the Hub space",
};

const RETRYABLE_REFUSALS: ReadonlySet<NodeLinkRelayTicketRefusal> = new Set([
  "target-offline",
  "target-unsupported",
]);

const decodeTicket = Schema.decodeUnknownOption(NodeLinkRelayTicketResult);

interface IssuedTicket {
  readonly relayTicket: string;
  readonly expiresAtMs: number;
  readonly role: NodeLinkRole;
}

const requestTicket = (input: NodeLinkHubConnectInput) =>
  Effect.tryPromise({
    try: (signal) =>
      postWithNodeProof(
        { ...input.access.proofs, signal, ...(input.fetch ? { fetch: input.fetch } : {}) },
        {
          path: NODE_LINK_RELAY_TICKET_PATH,
          body: { linkId: input.linkId },
          timeoutMs: TICKET_TIMEOUT_MS,
        },
      ),
    catch: () => linkError("unreachable", `Cannot reach the Hub for ${input.peerLabel}.`),
  }).pipe(
    Effect.flatMap((answer): Effect.Effect<IssuedTicket, NodeLinkRpcError> => {
      const through = `Cannot reach ${input.peerLabel} through the Hub`;
      if (!answer.ok) {
        // A temporary outage must not put a Hub-only link on the long refusal backoff.
        if (answer.status === 408 || answer.status >= 500) {
          return Effect.fail(
            linkError("unreachable", `${through}: the Hub is unavailable (${answer.status}).`),
          );
        }
        return Effect.fail(
          answer.status === 0
            ? linkError("unreachable", `${through}: the Hub did not answer.`)
            : answer.status === 404
              ? linkError("unreachable", `${through}: this Hub does not carry linked nodes.`)
              : answer.status === 429
                ? linkError("unreachable", `${through}: the Hub asks to wait a moment.`)
                : linkError(
                    "rejected",
                    `${through}: the Hub refused this node (${answer.status}).`,
                  ),
        );
      }
      const decoded = decodeTicket(answer.value);
      if (decoded._tag === "None") {
        return Effect.fail(linkError("unreachable", `${through}: the Hub's answer is unreadable.`));
      }
      const result = decoded.value;
      if (result.outcome === "refused") {
        return Effect.fail(
          linkError(
            RETRYABLE_REFUSALS.has(result.reason) ? "unreachable" : "rejected",
            `${through}: ${REFUSAL_MESSAGES[result.reason]}.`,
          ),
        );
      }
      // The Hub routes to the node it names; this link only ever talks to the node it pinned.
      if (result.targetNodeId !== input.pin.nodeId) {
        return Effect.fail(
          linkError("identity-mismatch", `${through}: the Hub named another node for this link.`),
        );
      }
      const expiresAtMs = Date.parse(result.expiresAt);
      if (!Number.isFinite(expiresAtMs)) {
        return Effect.fail(linkError("unreachable", `${through}: the Hub's ticket is unreadable.`));
      }
      return Effect.succeed({ relayTicket: result.relayTicket, expiresAtMs, role: result.role });
    }),
  );

/**
 * The E2EE attempt of one channel (`docs/relay-e2ee-protocol.md` §8): this node as the IK
 * initiator with the link key and a fresh agreement key, the target verified against the pin.
 * `wipe` erases the agreement secret; the attempt erases it itself once the hello is built.
 */
export function nodeLinkE2eeAttempt(input: {
  readonly linkId: NodeLinkId;
  readonly hubOrigin: string;
  readonly pin: NodeLinkHubPin;
  readonly privateKeyPkcs8: Uint8Array;
  readonly now: number;
  readonly onPinUpdated?: ((identityFingerprint: string) => void) | undefined;
}): { readonly attempt: RelayE2eeInitiatorAttempt; readonly wipe: () => void } {
  const { agreementSecretKey, ...credentials } = nodeLinkChannelCredentials(input);
  const wipe = () => agreementSecretKey.fill(0);
  return {
    wipe,
    attempt: {
      hubOrigin: input.hubOrigin,
      // The pin came from the target itself, through the owner's app connected to both nodes:
      // a verified pin, and no plaintext fallback.
      selectionClass: "latched",
      legacyPermitted: false,
      pairingOnly: false,
      localSuitePreference: [E2EE_SUITE_25519_CHACHAPOLY_SHA256],
      credentials: { tier: "native", ...credentials },
      withNativeAgreementSecretKey: async (use) => {
        try {
          return use(agreementSecretKey);
        } finally {
          wipe();
        }
      },
      verifiedPin: {
        identityFingerprint: Uint8Array.from(
          Buffer.from(input.pin.identityFingerprint, "base64url"),
        ),
        continuityId: input.pin.continuityId,
      },
      accountId: credentials.accountId,
      onStatement: (verification) => {
        if (verification.kind === "verified" && verification.anchor === "pin-updated") {
          input.onPinUpdated?.(
            Buffer.from(verification.statement.identityFingerprint).toString("base64url"),
          );
        }
      },
    },
  };
}

type SocketEventType = "open" | "message" | "error" | "close";

/**
 * The relay channel as a WebSocket, for Effect's RPC socket protocol: open once the channel's
 * end-to-end encryption is established, one message per RPC message, closed with the channel.
 */
class NodeLinkRelayWebSocket implements Socket.WebSocketLike {
  #readyState = 0;
  #engine: HostedRelayEngine | null = null;
  readonly #listeners = new Map<SocketEventType, Set<(event: Socket.WebSocketEvent) => void>>();
  readonly #encoder = new TextEncoder();

  get readyState(): number {
    return this.#readyState;
  }

  bind(engine: HostedRelayEngine): void {
    this.#engine = engine;
  }

  addEventListener(
    type: SocketEventType,
    listener: (event: Socket.WebSocketEvent) => void,
    options?: { readonly once?: boolean },
  ): void {
    const listeners = this.#listeners.get(type) ?? new Set();
    this.#listeners.set(type, listeners);
    if (options?.once !== true) {
      listeners.add(listener);
      return;
    }
    const once = (event: Socket.WebSocketEvent) => {
      listeners.delete(once);
      listener(event);
    };
    (once as { original?: unknown }).original = listener;
    listeners.add(once);
  }

  removeEventListener(type: SocketEventType, listener: (event: Socket.WebSocketEvent) => void) {
    const listeners = this.#listeners.get(type);
    if (listeners === undefined) return;
    for (const entry of listeners) {
      if (entry === listener || (entry as { original?: unknown }).original === listener) {
        listeners.delete(entry);
      }
    }
  }

  send(data: string | Uint8Array<ArrayBuffer>): void {
    const engine = this.#engine;
    if (engine === null || this.#readyState !== 1) throw new Error("The link is not open.");
    engine.send(typeof data === "string" ? this.#encoder.encode(data) : data);
  }

  close(code = 1000, reason = ""): void {
    if (this.#readyState >= 2) return;
    this.#readyState = 2;
    this.#engine?.close(code, reason);
  }

  opened(): void {
    if (this.#readyState !== 0) return;
    this.#readyState = 1;
    this.#emit("open", {} as Socket.WebSocketEvent);
  }

  received(bytes: Uint8Array): void {
    this.#emit("message", { data: bytes } as unknown as Socket.WebSocketEvent);
  }

  failed(): void {
    this.#emit("error", {} as Socket.WebSocketEvent);
  }

  closed(code: number, reason: string): void {
    if (this.#readyState === 3) return;
    this.#readyState = 3;
    this.#emit("close", { code, reason } as unknown as Socket.WebSocketEvent);
  }

  #emit(type: SocketEventType, event: Socket.WebSocketEvent): void {
    for (const listener of [...(this.#listeners.get(type) ?? [])]) listener(event);
  }
}

/** The engine's socket port over a WebSocket that delivers binary frames as ArrayBuffers. */
const relaySocketOf = (socket: NodeLinkRelaySocket, undecodable: () => void): RelaySocket => ({
  get bufferedAmount() {
    return socket.bufferedAmount;
  },
  get readyState() {
    return socket.readyState;
  },
  // The engine wipes its frame once this returns; the socket may still hold it, so it gets a copy.
  send: (bytes) => socket.send(Uint8Array.from(bytes)),
  close: (code, reason) => socket.close(code, reason),
  onOpen: (listener) => socket.addEventListener("open", () => listener()),
  onBinaryMessage: (listener) =>
    socket.addEventListener("message", (event: { readonly data: unknown }) => {
      if (event.data instanceof ArrayBuffer) listener(new Uint8Array(event.data));
      else if (event.data instanceof Uint8Array) listener(Uint8Array.from(event.data));
      else undecodable();
    }),
  onClose: (listener) =>
    socket.addEventListener("close", (event: { readonly reason?: string }) =>
      listener(event.reason),
    ),
  onError: (listener) => socket.addEventListener("error", () => listener()),
});

const failureMessage = (peerLabel: string, failure: HostedRelayFailure | null): string => {
  const through = `Cannot reach ${peerLabel} through the Hub`;
  if (failure === null) return `${through}: the channel closed.`;
  switch (failure.kind) {
    case "revoked":
      return `${through}: the link or the node was revoked on the Hub.`;
    case "offline":
      return `${through}: it went offline.`;
    case "protocol":
      // E2EE-fatal conditions all close as `channel_rejected` (§11.1), by design indistinguishable.
      return `${through}: the channel could not be verified. Check both devices in Linked devices and relink this direction if needed.`;
    case "authentication":
      return `${through}: the Hub did not accept the ticket.`;
    default:
      return `${through}: ${failure.kind}.`;
  }
};

/**
 * Connects to the link's target through the Hub and answers the RPC client over the channel,
 * once the channel's end-to-end encryption is established. The channel lives in the caller's
 * scope.
 */
export const connectNodeLinkThroughHub = (
  input: NodeLinkHubConnectInput,
): Effect.Effect<NodeLinkRpcClient, NodeLinkRpcError, Scope.Scope> =>
  Effect.gen(function* () {
    if (input.access.hubOrigin !== input.pin.hubOrigin) {
      return yield* linkError(
        "unreachable",
        `Cannot reach ${input.peerLabel} through the Hub: this node is enrolled with another Hub.`,
      );
    }
    const ticket = yield* requestTicket(input);
    const url = relayWebSocketUrl(input.access.hubOrigin, NODE_LINK_RELAY_ROUTE);
    const adapter = new NodeLinkRelayWebSocket();
    let lastFailure: HostedRelayFailure | null = null;
    let handshakeTimedOut = false;
    const closedError = () =>
      linkError(
        "unreachable",
        handshakeTimedOut
          ? `Cannot reach ${input.peerLabel} through the Hub: the encrypted connection timed out. Try again shortly.`
          : failureMessage(input.peerLabel, lastFailure),
      );
    let onSettled: ((outcome: "open" | "closed") => void) | null = null;
    // Until the engine exists it cannot close a partially constructed attempt (e.g. if
    // the ticket expired while this process was asleep).
    let openingSocket: NodeLinkRelaySocket | undefined;
    let wipeOpeningKey: (() => void) | undefined;

    const engine = yield* Effect.acquireRelease(
      Effect.try({
        try: () => {
          const socket = (input.createSocket ?? ((target) => new WebSocket(target)))(url);
          openingSocket = socket;
          socket.binaryType = "arraybuffer";
          const e2ee = nodeLinkE2eeAttempt({
            linkId: input.linkId,
            hubOrigin: input.access.hubOrigin,
            pin: input.pin,
            privateKeyPkcs8: input.privateKeyPkcs8,
            now: Date.now(),
            onPinUpdated: input.onPinUpdated,
          });
          wipeOpeningKey = e2ee.wipe;
          let created: HostedRelayEngine | null = null;
          const engine = new HostedRelayEngine({
            ticket: ticket.relayTicket,
            ticketExpiresAt: ticket.expiresAtMs,
            socket: relaySocketOf(socket, () =>
              created?.reportUndecodableMessage("protocol_invalid"),
            ),
            timers: {
              now: Date.now,
              setTimeout: (callback, ms) => globalThis.setTimeout(callback, ms),
              clearTimeout: (id) => globalThis.clearTimeout(id as ReturnType<typeof setTimeout>),
              queueMicrotask: (callback) => globalThis.queueMicrotask(callback),
            },
            callbacks: {
              onTransportStatus: () => undefined,
              onSessionStatus: () => undefined,
              onRole: () => undefined,
              onFailure: (failure) => {
                lastFailure = failure;
              },
            },
            events: {
              onOpen: () => {
                adapter.opened();
                onSettled?.("open");
              },
              onData: (bytes) => adapter.received(bytes),
              onError: () => adapter.failed(),
              onClose: (code, reason) => {
                e2ee.wipe();
                adapter.closed(code, reason);
                onSettled?.("closed");
              },
            },
            e2ee: (host) =>
              makeRelayE2eeInitiator({
                host,
                attempt: {
                  ...e2ee.attempt,
                  // Only the local deadline is distinguishable. A peer refusal still has
                  // the same generic message, and neither case retries the handshake.
                  onDiagnostic: ({ row }) => {
                    handshakeTimedOut = row === "P19" || row === "P20";
                  },
                },
              }),
          });
          created = engine;
          adapter.bind(engine);
          openingSocket = undefined;
          wipeOpeningKey = undefined;
          return engine;
        },
        catch: (cause) => {
          wipeOpeningKey?.();
          try {
            openingSocket?.close();
          } catch {
            // The socket may have closed on its own.
          }
          return linkError(
            "unreachable",
            `Cannot reach ${input.peerLabel} through the Hub: ${
              cause instanceof Error ? cause.message : String(cause)
            }`,
          );
        },
      }),
      (engine) => Effect.sync(() => engine.close(1000, "closed")),
    );

    // The channel is usable once its end-to-end encryption is established (the engine opens it
    // only then); the role it opened with is the Hub's for the link, and the target caps it.
    yield* Effect.callback<void, NodeLinkRpcError>((resume) => {
      if (adapter.readyState === 1) return resume(Effect.void);
      if (adapter.readyState >= 2) return resume(Effect.fail(closedError()));
      onSettled = (outcome) => {
        onSettled = null;
        resume(outcome === "open" ? Effect.void : Effect.fail(closedError()));
      };
      return Effect.sync(() => {
        onSettled = null;
      });
    }).pipe(
      Effect.timeoutOrElse({
        duration: CHANNEL_OPEN_TIMEOUT,
        orElse: () =>
          Effect.sync(() => engine.close(1000, "closed")).pipe(
            Effect.andThen(
              Effect.fail(
                linkError(
                  "unreachable",
                  `Cannot reach ${input.peerLabel} through the Hub: the channel did not open in time.`,
                ),
              ),
            ),
          ),
      }),
    );

    // No reconnect under the caller, as on a direct link: a dropped channel fails its calls and
    // the next call connects again with a fresh ticket.
    const protocol = RpcClient.layerProtocolSocket({ retryPolicy: Schedule.recurs(0) }).pipe(
      Layer.provide(
        Socket.layerWebSocket("ws://node-link.invalid/").pipe(
          Layer.provide(Layer.succeed(Socket.WebSocketConstructor, () => adapter)),
        ),
      ),
      Layer.provide(RpcSerialization.layerJson),
    );
    const context = yield* Layer.build(protocol);
    return yield* RpcClient.make(WsApplicationRpcGroup).pipe(Effect.provideContext(context));
  });
