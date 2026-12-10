/**
 * The node's side of guest links over a relay (`docs/guest-sharing-relay.md`): a guest channel's
 * decrypted messages in, the node's answers out, through the same `runGuestRequest` as the direct
 * guest routes.
 *
 * Off until a relay supports it. `admitGuestRelayChannel` admits a channel only when the relay
 * advertised `GUEST_RELAY_NODE_FEATURE`, the channel's capability is
 * `GUEST_RELAY_CHANNEL_CAPABILITY` (never `ryco.rpc`) and its records are end-to-end encrypted.
 * Nothing in the node calls it yet: the relay connection's hook that would hand guest channels
 * here is a lifecycle change the design lists and the owner approves separately.
 *
 * A guest channel:
 * - carries guest requests only: one JSON message per record, at most
 *   `GUEST_RELAY_MAX_REQUEST_BYTES`; a malformed or oversized one closes the channel;
 * - serves only links made with relay access, and is bound to the first link a request
 *   authenticated for: later requests for another link are refused;
 * - holds at most `GUEST_RELAY_CHANNEL_LIMITS.inFlight` requests and one live stream;
 * - closes after a stream ended because access ended (revoked, expired, removed, thread gone).
 *
 * @module guestShare/guestRelay
 */
import {
  GUEST_RELAY_CHANNEL_CAPABILITY,
  GUEST_RELAY_MAX_REQUEST_BYTES,
  GUEST_RELAY_NODE_FEATURE,
  GuestRelayClientMessage,
  type GuestRelayNodeMessage,
} from "@ryco/contracts/guest-share-relay";
import { Effect, Fiber, Option, Schema, type Scope, Stream } from "effect";

import type { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import type { ProjectionSnapshotQuery } from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { GuestShareServiceShape } from "./GuestShareService.ts";
import { guestRefusal, runGuestRequest } from "./guestRequests.ts";

export const GUEST_RELAY_CHANNEL_LIMITS = {
  /** Requests a channel may have open at once, its live stream included. */
  inFlight: 4,
  /** Live streams per channel. */
  streams: 1,
} as const;

/** What the relay connection knows of a channel when it opens. */
export interface GuestRelayChannelFacts {
  /** The features the relay advertised for this connection. */
  readonly relayFeatures: ReadonlyArray<string>;
  /** The channel's `channel.open` capability. */
  readonly capability: string;
  /** The channel completed its end-to-end encrypted handshake (never `legacy`). */
  readonly endToEndEncrypted: boolean;
}

/** Whether a relay channel may carry guest requests. Every condition is required. */
export const admitGuestRelayChannel = (facts: GuestRelayChannelFacts): boolean =>
  facts.relayFeatures.includes(GUEST_RELAY_NODE_FEATURE) &&
  facts.capability === GUEST_RELAY_CHANNEL_CAPABILITY &&
  facts.endToEndEncrypted;

export type GuestRelayCloseReason =
  | "not-admitted"
  | "malformed"
  | "too-large"
  | "guest-access-ended";

export interface GuestRelayChannelIo {
  /** Sends one message to the guest, encrypted by the channel. */
  readonly send: (message: GuestRelayNodeMessage) => Effect.Effect<void>;
  /** Closes the channel; the node calls it at most once. */
  readonly close: (reason: GuestRelayCloseReason) => Effect.Effect<void>;
}

export interface GuestRelayChannel {
  /** Handles one decrypted message from the guest. */
  readonly receive: (message: Uint8Array) => Effect.Effect<void>;
}

const decoder = new TextDecoder("utf-8", { fatal: true });
const decodeMessage = Schema.decodeUnknownOption(GuestRelayClientMessage);

const parse = (bytes: Uint8Array): Option.Option<GuestRelayClientMessage> => {
  try {
    return decodeMessage(JSON.parse(decoder.decode(bytes)));
  } catch {
    return Option.none();
  }
};

/**
 * Opens the node's side of one guest channel. Its requests run in `scope`'s lifetime (the
 * channel's): closing it ends them. Returns null, having closed the channel, when the channel is
 * not admitted.
 */
export const openGuestRelayChannel = (
  facts: GuestRelayChannelFacts,
  guests: GuestShareServiceShape,
  io: GuestRelayChannelIo,
): Effect.Effect<
  GuestRelayChannel | null,
  never,
  Scope.Scope | OrchestrationEngineService | ProjectionSnapshotQuery
> =>
  Effect.gen(function* () {
    if (!admitGuestRelayChannel(facts)) {
      yield* io.close("not-admitted");
      return null;
    }
    const scope = yield* Effect.scope;
    const context = yield* Effect.context<OrchestrationEngineService | ProjectionSnapshotQuery>();
    const inFlight = new Map<number, Fiber.Fiber<void>>();
    /** Requests that finished before their fiber was recorded. */
    const finishedEarly = new Set<number>();
    let streams = 0;
    let boundShareId: string | null = null;
    let closed = false;
    const close = (reason: GuestRelayCloseReason) =>
      Effect.suspend(() => {
        if (closed) return Effect.void;
        closed = true;
        return io.close(reason);
      });

    const serve = (id: number, request: Extract<GuestRelayClientMessage, { kind: "request" }>) =>
      Effect.gen(function* () {
        const { reply, shareId } = yield* runGuestRequest(guests, {
          route: request.route,
          bearer: request.guestToken ?? null,
          body: request.body,
          relay: { shareId: boundShareId },
        });
        if (shareId !== null) boundShareId ??= shareId;
        if (reply.kind === "json") {
          yield* io.send({ v: 1, id, kind: "response", status: reply.status, body: reply.body });
          return;
        }
        let accessEnded = false;
        yield* reply.items.pipe(
          Stream.runForEach((item) => {
            if (item.kind === "ended") accessEnded = true;
            return io.send({ v: 1, id, kind: "item", item });
          }),
        );
        yield* io.send({ v: 1, id, kind: "end" });
        if (accessEnded) yield* close("guest-access-ended");
      }).pipe(
        Effect.provideContext(context),
        Effect.catchCause((cause) =>
          Effect.logWarning("guest relay request failed", { cause }).pipe(
            Effect.andThen(io.send({ v: 1, id, kind: "response", status: 503, body: {} })),
          ),
        ),
        Effect.ensuring(
          Effect.sync(() => {
            if (request.route === "stream") streams -= 1;
            if (!inFlight.delete(id)) finishedEarly.add(id);
          }),
        ),
      );

    const refuse = (id: number) => {
      const reply = guestRefusal("too_many");
      return reply.kind === "json"
        ? io.send({ v: 1, id, kind: "response", status: reply.status, body: reply.body })
        : Effect.void;
    };

    return {
      receive: (bytes) =>
        Effect.gen(function* () {
          if (closed) return;
          if (bytes.byteLength > GUEST_RELAY_MAX_REQUEST_BYTES) return yield* close("too-large");
          const parsed = parse(bytes);
          if (Option.isNone(parsed)) return yield* close("malformed");
          const message = parsed.value;
          if (message.kind === "cancel") {
            const fiber = inFlight.get(message.id);
            if (fiber === undefined) return;
            yield* Fiber.interrupt(fiber);
            return yield* io.send({ v: 1, id: message.id, kind: "end" });
          }
          // An id still in use is a client bug that would mix two answers.
          if (inFlight.has(message.id)) return yield* close("malformed");
          if (
            inFlight.size >= GUEST_RELAY_CHANNEL_LIMITS.inFlight ||
            (message.route === "stream" && streams >= GUEST_RELAY_CHANNEL_LIMITS.streams)
          ) {
            return yield* refuse(message.id);
          }
          if (message.route === "stream") streams += 1;
          const fiber = yield* Effect.forkIn(serve(message.id, message), scope);
          if (!finishedEarly.delete(message.id)) inFlight.set(message.id, fiber);
        }),
    };
  });
