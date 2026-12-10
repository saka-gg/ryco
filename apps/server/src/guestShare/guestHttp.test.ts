import * as NodeHttp from "node:http";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, expect, it } from "@effect/vitest";
import { type OrchestrationEvent, type OrchestrationThread, ThreadId } from "@ryco/contracts";
import {
  GUEST_RELAY_CHANNEL_CAPABILITY,
  GUEST_RELAY_MAX_REQUEST_BYTES,
  GUEST_RELAY_NODE_FEATURE,
  type GuestRelayNodeMessage,
} from "@ryco/contracts/guest-share-relay";
import { Effect, Layer, Option, PubSub, Queue, type Scope, Stream } from "effect";
import { TestClock } from "effect/testing";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";

import { ServerConfig } from "../config.ts";
import { OrchestrationEngineService } from "../orchestration/Services/OrchestrationEngine.ts";
import {
  ProjectionSnapshotQuery,
  type ProjectionSnapshotQueryShape,
} from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import {
  admitGuestRelayChannel,
  type GuestRelayChannelFacts,
  openGuestRelayChannel,
} from "./guestRelay.ts";
import { guestRoutesLayer } from "./guestRoutes.ts";
import { GuestShareService, type GuestShareServiceShape } from "./GuestShareService.ts";
import { makeGuestShareService } from "./GuestShareServiceImpl.ts";

const THREAD = ThreadId.make("thread-shared");
const CANARY = "CANARY-http-91c2";
const WORKSPACE = "/Users/owner/Code/private-repo";

const sharedThread = {
  id: THREAD,
  projectId: "project-1",
  title: "Shared work",
  modelSelection: { provider: CANARY },
  runtimeMode: "full-access",
  interactionMode: "default",
  branch: CANARY,
  worktreePath: null,
  latestTurn: null,
  session: null,
  archivedAt: null,
  deletedAt: null,
  messages: [
    {
      id: "m1",
      role: "assistant",
      text: `Edited ${WORKSPACE}/src/app.ts`,
      turnId: "t1",
      streaming: false,
      createdAt: "2026-12-09T10:00:00.000Z",
      updatedAt: "2026-12-09T10:00:00.000Z",
    },
  ],
  activities: [
    {
      id: "a1",
      tone: "tool",
      kind: "tool.completed",
      summary: CANARY,
      payload: { output: CANARY },
      turnId: "t1",
      createdAt: "2026-12-09T10:00:01.000Z",
    },
  ],
  checkpoints: [{ diff: CANARY }],
  proposedPlans: [],
} as unknown as OrchestrationThread;

const event = (sequence: number, type: string, payload: unknown): OrchestrationEvent =>
  ({
    sequence,
    eventId: `event-${sequence}`,
    aggregateKind: "thread",
    aggregateId: THREAD,
    occurredAt: "2026-12-09T10:00:05.000Z",
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    type,
    payload,
  }) as unknown as OrchestrationEvent;

interface Harness {
  readonly origin: string;
  readonly guests: GuestShareServiceShape;
  readonly publish: (event: OrchestrationEvent) => Effect.Effect<void>;
  /** Provides what a guest request reads besides the guest service (the relay path). */
  readonly provideNode: <A, E, R>(
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<
    A,
    E,
    Exclude<Exclude<R, OrchestrationEngineService>, ProjectionSnapshotQuery>
  >;
}

const withGuestServer = <A, E>(
  run: (harness: Harness) => Effect.Effect<A, E, Scope.Scope>,
  options: { readonly now?: () => number } = {},
) =>
  Effect.scoped(
    Effect.gen(function* () {
      const events = yield* PubSub.unbounded<OrchestrationEvent>();
      const guests = yield* makeGuestShareService(options);
      const engine = Layer.mock(OrchestrationEngineService)({
        bootSequence: 0,
        subscribeDomainEvents: PubSub.subscribe(events).pipe(Effect.map(Stream.fromSubscription)),
      });
      const query = {
        getThreadShellById: () => Effect.succeed(Option.some({ id: THREAD, archivedAt: null })),
        getThreadWindow: () =>
          Effect.succeed({ snapshotSequence: 5, thread: sharedThread, history: {} }),
        getProjectShellById: () => Effect.succeed(Option.some({ workspaceRoot: WORKSPACE })),
        getThreadDetailById: () => Effect.succeed(Option.some(sharedThread)),
        getSnapshotSequence: () => Effect.succeed({ snapshotSequence: 5 }),
      } as unknown as ProjectionSnapshotQueryShape;
      const appLayer = HttpRouter.serve(guestRoutesLayer, {
        disableListenLog: true,
        disableLogger: true,
      }).pipe(
        Layer.provide(Layer.succeed(GuestShareService, guests)),
        Layer.provide(engine),
        Layer.provide(Layer.succeed(ProjectionSnapshotQuery, query)),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-guest-http-test-" })),
        Layer.provideMerge(
          NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
        ),
        Layer.provideMerge(NodeServices.layer),
      );
      return yield* Effect.gen(function* () {
        const server = yield* HttpServer.HttpServer;
        const address = server.address;
        if (typeof address === "string" || !("port" in address)) assert.fail("expected listener");
        return yield* run({
          origin: `http://127.0.0.1:${address.port}`,
          guests,
          publish: (value) => PubSub.publish(events, value).pipe(Effect.asVoid),
          provideNode: (effect) =>
            effect.pipe(
              Effect.provide(engine),
              Effect.provideService(ProjectionSnapshotQuery, query),
            ),
        });
      }).pipe(Effect.provide(appLayer));
    }),
  );

const request = (
  origin: string,
  path: string,
  init: { method?: string; body?: unknown; token?: string; headers?: Record<string, string> } = {},
) =>
  Effect.promise(async () => {
    const response = await fetch(`${origin}${path}`, {
      method: init.method ?? (init.body === undefined ? "GET" : "POST"),
      headers: {
        ...(init.body === undefined ? {} : { "content-type": "application/json" }),
        ...(init.token === undefined ? {} : { authorization: `Bearer ${init.token}` }),
        ...init.headers,
      },
      ...(init.body === undefined
        ? {}
        : { body: typeof init.body === "string" ? init.body : JSON.stringify(init.body) }),
    });
    const text = await response.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {}
    return { status: response.status, headers: response.headers, text, json };
  });

const createLink = (guests: GuestShareServiceShape, ttlMs = 60 * 60_000, relayAccess = false) =>
  guests.create(THREAD, ttlMs, "direct:owner-pairing", relayAccess).pipe(
    Effect.map((created) => {
      if (!created.ok) throw new Error("create refused");
      return created;
    }),
  );

const join = (origin: string, token: string, name = "Ada") =>
  request(origin, "/api/guest/join", { body: { token, name } }).pipe(
    Effect.map((response) => {
      expect(response.status).toBe(200);
      return response.json as { guestToken: string; guestId: string };
    }),
  );

/** An open guest stream, read line by line. */
const openStream = (origin: string, token: string) =>
  Effect.promise(async () => {
    const controller = new AbortController();
    const response = await fetch(`${origin}/api/guest/stream`, {
      headers: { authorization: `Bearer ${token}` },
      signal: controller.signal,
    });
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    let done = false;
    const next = async (): Promise<Record<string, unknown> | null> => {
      for (;;) {
        const newline = buffer.indexOf("\n");
        if (newline !== -1) {
          const line = buffer.slice(0, newline);
          buffer = buffer.slice(newline + 1);
          return JSON.parse(line) as Record<string, unknown>;
        }
        if (done) return null;
        const chunk = await reader.read();
        if (chunk.done) done = true;
        else buffer += decoder.decode(chunk.value, { stream: true });
      }
    };
    /** The next line that is not a keepalive or a proposals refresh, unless asked for. */
    const nextOf = async (kinds: ReadonlyArray<string>) => {
      for (;;) {
        const line = await next();
        if (line === null || kinds.includes(String(line.kind))) return line;
      }
    };
    return { status: response.status, next, nextOf, close: () => controller.abort() };
  });

it.layer(NodeServices.layer)("guest routes", (it) => {
  it.effect("serve the guest page with a strict policy and no caching", () =>
    withGuestServer(({ origin }) =>
      Effect.gen(function* () {
        const page = yield* request(origin, "/guest");
        expect(page.status).toBe(200);
        expect(page.headers.get("content-security-policy")).toContain("default-src 'none'");
        expect(page.headers.get("content-security-policy")).toContain("connect-src 'self'");
        expect(page.headers.get("content-security-policy")).toContain("frame-ancestors 'none'");
        expect(page.headers.get("cache-control")).toBe("no-store");
        expect(page.text).not.toContain("innerHTML");
      }),
    ),
  );

  it.effect("answer only the allowlisted routes", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        const guest = yield* join(origin, link.token);
        for (const [method, path] of [
          ["GET", "/api/guest/thread"],
          ["GET", "/api/guest/diff"],
          ["POST", "/api/guest/approve"],
          ["POST", "/api/guest/stream"],
          ["GET", "/api/guest/join"],
          ["PUT", "/api/guest/messages"],
          ["DELETE", "/api/guest/leave"],
        ] as const) {
          const response = yield* request(origin, path, { method, token: guest.guestToken });
          expect(response.status, `${method} ${path}`).toBe(404);
        }
      }),
    ),
  );

  it.effect("refuse requests without the guest's own credential", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        expect((yield* request(origin, "/api/guest/stream")).status).toBe(401);
        // The link token opens the join, not the thread.
        expect((yield* request(origin, "/api/guest/stream", { token: link.token })).status).toBe(
          401,
        );
        // A session cookie is not a guest credential.
        const cookie = yield* request(origin, "/api/guest/stream", {
          headers: { cookie: "ryco_session=owner-session" },
        });
        expect(cookie.status).toBe(401);
        const wrongJoin = yield* request(origin, "/api/guest/join", {
          body: { token: "x".repeat(43), name: "Eve" },
        });
        expect(wrongJoin.status).toBe(401);
        expect(wrongJoin.text).not.toContain(THREAD);
      }),
    ),
  );

  it.effect("refuse cross-origin and malformed requests", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        const crossOrigin = yield* request(origin, "/api/guest/join", {
          body: { token: link.token, name: "Eve" },
          headers: { origin: "https://evil.example" },
        });
        expect(crossOrigin.status).toBe(403);
        const notJson = yield* request(origin, "/api/guest/join", {
          body: "token=x",
          headers: { "content-type": "application/x-www-form-urlencoded" },
        });
        expect(notJson.status).toBe(400);
        const tooLarge = yield* request(origin, "/api/guest/join", {
          body: { token: link.token, name: "x".repeat(64 * 1024) },
        });
        expect(tooLarge.status).toBe(400);
      }),
    ),
  );

  it.effect("stream the narrow view live, and close it when the link is revoked", () =>
    withGuestServer(({ origin, guests, publish }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        const guest = yield* join(origin, link.token);
        const stream = yield* openStream(origin, guest.guestToken);
        expect(stream.status).toBe(200);
        const snapshot = yield* Effect.promise(() => stream.nextOf(["snapshot"]));
        const serialized = JSON.stringify(snapshot);
        expect(serialized).not.toContain(CANARY);
        expect(serialized).not.toContain(WORKSPACE);
        expect(snapshot).toMatchObject({
          kind: "snapshot",
          view: {
            title: "Shared work",
            messages: [{ text: "Edited <workspace>/src/app.ts" }],
            activities: [{ id: "a1", category: "tool" }],
          },
        });

        // The owner sees the guest connected.
        const state = yield* guests.threadState(THREAD);
        expect(state.shares[0]!.guests[0]).toMatchObject({ name: "Ada", connections: 1 });

        // An event the snapshot already holds is not sent again; later ones are, projected.
        yield* publish(
          event(5, "thread.message-sent", {
            threadId: THREAD,
            messageId: "old",
            role: "assistant",
            text: "already in the snapshot",
            turnId: null,
            streaming: false,
            createdAt: "2026-12-09T10:00:00.000Z",
            updatedAt: "2026-12-09T10:00:00.000Z",
          }),
        );
        yield* publish(event(6, "thread.turn-diff-completed", { threadId: THREAD, diff: CANARY }));
        yield* publish(
          event(7, "thread.message-sent", {
            threadId: THREAD,
            messageId: "m2",
            role: "assistant",
            text: "Hello guest",
            turnId: "t2",
            streaming: false,
            createdAt: "2026-12-09T10:00:05.000Z",
            updatedAt: "2026-12-09T10:00:05.000Z",
          }),
        );
        const message = yield* Effect.promise(() => stream.nextOf(["message", "message-delta"]));
        expect(message).toMatchObject({
          kind: "message",
          message: { id: "m2", text: "Hello guest" },
        });

        // A proposal reaches the guest's own view.
        const sent = yield* request(origin, "/api/guest/messages", {
          body: { text: "Could you also update the docs?" },
          token: guest.guestToken,
        });
        expect(sent.status).toBe(200);
        expect(sent.json).toMatchObject({ proposal: { status: "pending" } });
        const proposals = yield* Effect.promise(() => stream.nextOf(["proposals"]));
        expect(proposals).toMatchObject({
          proposals: [{ text: "Could you also update the docs?", status: "pending" }],
        });

        // Revoking closes the open stream at once.
        yield* guests.revoke(link.share.shareId);
        const ended = yield* Effect.promise(() => stream.nextOf(["ended"]));
        expect(ended).toEqual({ kind: "ended", reason: "revoked" });
        expect(yield* Effect.promise(() => stream.next())).toBeNull();
        const after = yield* request(origin, "/api/guest/messages", {
          body: { text: "still there?" },
          token: guest.guestToken,
        });
        expect(after.status).toBe(410);
        expect(after.json).toEqual({ error: "revoked" });
      }),
    ),
  );

  it.effect("end an open stream the moment its link expires", () => {
    // The store's clock, moved by hand together with the test clock of the stream's timer.
    let nowMs = Date.now();
    return withGuestServer(
      ({ origin, guests }) =>
        Effect.gen(function* () {
          const link = yield* createLink(guests, 500);
          const guest = yield* join(origin, link.token);
          const stream = yield* openStream(origin, guest.guestToken);
          yield* Effect.promise(() => stream.nextOf(["snapshot"]));
          // The link's time passes, then the stream's timer fires: no change and no keepalive tick
          // (15 s) is due, so the expiry alone ends it.
          nowMs += 600;
          yield* TestClock.adjust(600);
          expect(yield* Effect.promise(() => stream.nextOf(["ended"]))).toEqual({
            kind: "ended",
            reason: "expired",
          });
          expect(yield* Effect.promise(() => stream.next())).toBeNull();
          const after = yield* request(origin, "/api/guest/stream", { token: guest.guestToken });
          expect(after.status).toBe(410);
          expect(after.json).toEqual({ error: "expired" });
        }),
      { now: () => nowMs },
    );
  });

  it.effect("close every open stream of a thread when all its links are revoked", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const first = yield* createLink(guests);
        const second = yield* createLink(guests);
        const ada = yield* join(origin, first.token, "Ada");
        const grace = yield* join(origin, second.token, "Grace");
        const streams = [
          yield* openStream(origin, ada.guestToken),
          yield* openStream(origin, grace.guestToken),
        ];
        for (const stream of streams) yield* Effect.promise(() => stream.nextOf(["snapshot"]));
        expect(yield* guests.revokeThread(THREAD)).toBe(2);
        for (const stream of streams) {
          expect(yield* Effect.promise(() => stream.nextOf(["ended"]))).toEqual({
            kind: "ended",
            reason: "revoked",
          });
        }
        expect((yield* guests.threadState(THREAD)).shares).toEqual([]);
      }),
    ),
  );

  it.effect("close a removed guest's stream and end their session", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        const guest = yield* join(origin, link.token);
        const stream = yield* openStream(origin, guest.guestToken);
        yield* Effect.promise(() => stream.nextOf(["snapshot"]));
        yield* guests.removeGuest(link.share.shareId, guest.guestId);
        expect(yield* Effect.promise(() => stream.nextOf(["ended"]))).toEqual({
          kind: "ended",
          reason: "removed",
        });
        expect(
          (yield* request(origin, "/api/guest/stream", { token: guest.guestToken })).status,
        ).toBe(410);
      }),
    ),
  );

  it.effect("rate-limit guest messages", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        const guest = yield* join(origin, link.token);
        const statuses: Array<number> = [];
        for (let index = 0; index < 4; index += 1) {
          const sent = yield* request(origin, "/api/guest/messages", {
            body: { text: `message ${index}` },
            token: guest.guestToken,
          });
          statuses.push(sent.status);
          if (sent.status === 429) {
            expect(Number(sent.headers.get("retry-after"))).toBeGreaterThan(0);
          }
        }
        expect(statuses).toEqual([200, 200, 200, 429]);
      }),
    ),
  );

  it.effect("let a guest leave, which ends their session", () =>
    withGuestServer(({ origin, guests }) =>
      Effect.gen(function* () {
        const link = yield* createLink(guests);
        const guest = yield* join(origin, link.token);
        expect(
          (yield* request(origin, "/api/guest/leave", { body: {}, token: guest.guestToken }))
            .status,
        ).toBe(200);
        expect(
          (yield* request(origin, "/api/guest/stream", { token: guest.guestToken })).status,
        ).toBe(410);
      }),
    ),
  );
});

/** A guest channel's node side, with what it sent and how it closed. */
const openRelayChannel = (
  harness: Harness,
  facts: GuestRelayChannelFacts = {
    relayFeatures: [GUEST_RELAY_NODE_FEATURE],
    capability: GUEST_RELAY_CHANNEL_CAPABILITY,
    endToEndEncrypted: true,
  },
) =>
  Effect.gen(function* () {
    const sent = yield* Queue.unbounded<GuestRelayNodeMessage>();
    const closes: Array<string> = [];
    const channel = yield* harness.provideNode(
      openGuestRelayChannel(facts, harness.guests, {
        send: (message) => Queue.offer(sent, message).pipe(Effect.asVoid),
        close: (reason) => Effect.sync(() => closes.push(reason)),
      }),
    );
    const encoder = new TextEncoder();
    const receive = (message: unknown) =>
      channel === null
        ? Effect.void
        : channel.receive(
            message instanceof Uint8Array ? message : encoder.encode(JSON.stringify(message)),
          );
    /** The next message the node sent for `id`. */
    const next = (id: number) =>
      Effect.gen(function* () {
        for (;;) {
          const message = yield* Queue.take(sent);
          if (message.id === id) return message;
        }
      });
    /** The next stream item for `id` of one of `kinds`, or its end. */
    const nextItem = (id: number, kinds: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        for (;;) {
          const message = yield* next(id);
          if (message.kind !== "item" || kinds.includes(message.item.kind)) return message;
        }
      });
    return { channel, closes, receive, next, nextItem };
  });

const relayJoin = (
  relay: Effect.Success<ReturnType<typeof openRelayChannel>>,
  id: number,
  token: string,
  name = "Ada",
) =>
  relay
    .receive({ v: 1, id, kind: "request", route: "join", body: { token, name } })
    .pipe(Effect.andThen(relay.next(id)));

it.layer(NodeServices.layer)("guest requests over a relay", (it) => {
  it.effect("are admitted only on a guest channel the relay advertised, end-to-end encrypted", () =>
    withGuestServer((harness) =>
      Effect.gen(function* () {
        const facts = {
          relayFeatures: [GUEST_RELAY_NODE_FEATURE],
          capability: GUEST_RELAY_CHANNEL_CAPABILITY,
          endToEndEncrypted: true,
        };
        expect(admitGuestRelayChannel(facts)).toBe(true);
        expect(admitGuestRelayChannel({ ...facts, relayFeatures: [] })).toBe(false);
        expect(admitGuestRelayChannel({ ...facts, capability: "ryco.rpc" })).toBe(false);
        expect(admitGuestRelayChannel({ ...facts, endToEndEncrypted: false })).toBe(false);
        const refused = yield* openRelayChannel(harness, { ...facts, relayFeatures: [] });
        expect(refused.channel).toBeNull();
        expect(refused.closes).toEqual(["not-admitted"]);
      }),
    ),
  );

  it.effect("serve the same narrow stream, and close the channel when the link is revoked", () =>
    withGuestServer((harness) =>
      Effect.gen(function* () {
        const link = yield* createLink(harness.guests, 60 * 60_000, true);
        const relay = yield* openRelayChannel(harness);
        const joined = yield* relayJoin(relay, 1, link.token);
        expect(joined).toMatchObject({ kind: "response", status: 200 });
        const guestToken = (joined as { body: { guestToken: string } }).body.guestToken;

        yield* relay.receive({ v: 1, id: 2, kind: "request", route: "stream", guestToken });
        const snapshot = yield* relay.nextItem(2, ["snapshot"]);
        expect(JSON.stringify(snapshot)).not.toContain(CANARY);
        expect(JSON.stringify(snapshot)).not.toContain(WORKSPACE);
        expect(snapshot).toMatchObject({
          kind: "item",
          item: {
            kind: "snapshot",
            view: { messages: [{ text: "Edited <workspace>/src/app.ts" }] },
          },
        });

        // A second stream on the same channel is refused; a message goes through.
        yield* relay.receive({ v: 1, id: 3, kind: "request", route: "stream", guestToken });
        expect(yield* relay.next(3)).toMatchObject({ status: 429, body: { error: "too_many" } });
        yield* relay.receive({
          v: 1,
          id: 4,
          kind: "request",
          route: "send",
          guestToken,
          body: { text: "Please add a test" },
        });
        expect(yield* relay.next(4)).toMatchObject({
          status: 200,
          body: { proposal: { status: "pending" } },
        });

        yield* harness.guests.revoke(link.share.shareId);
        expect(yield* relay.nextItem(2, ["ended"])).toMatchObject({
          item: { kind: "ended", reason: "revoked" },
        });
        expect(yield* relay.next(2)).toEqual({ v: 1, id: 2, kind: "end" });
        expect(relay.closes).toEqual(["guest-access-ended"]);
      }),
    ),
  );

  it.effect("refuse a link made for direct use only, and a second link on one channel", () =>
    withGuestServer((harness) =>
      Effect.gen(function* () {
        const directOnly = yield* createLink(harness.guests);
        const relayed = yield* createLink(harness.guests, 60 * 60_000, true);
        const other = yield* createLink(harness.guests, 60 * 60_000, true);
        const relay = yield* openRelayChannel(harness);
        expect(yield* relayJoin(relay, 1, directOnly.token)).toMatchObject({
          status: 401,
          body: { error: "unauthorized" },
        });
        expect(yield* relayJoin(relay, 2, relayed.token)).toMatchObject({ status: 200 });
        expect(yield* relayJoin(relay, 3, other.token)).toMatchObject({ status: 401 });

        // A guest of a direct-only link cannot carry its token over a relay either.
        const direct = yield* join(harness.origin, directOnly.token);
        yield* relay.receive({
          v: 1,
          id: 4,
          kind: "request",
          route: "stream",
          guestToken: direct.guestToken,
        });
        expect(yield* relay.next(4)).toMatchObject({ status: 401 });
        expect(relay.closes).toEqual([]);
      }),
    ),
  );

  it.effect("close the channel on a malformed, unknown or oversized message", () =>
    withGuestServer((harness) =>
      Effect.gen(function* () {
        for (const message of [
          new TextEncoder().encode("not json"),
          { v: 1, id: 1, kind: "request", route: "approve" },
          { v: 2, id: 1, kind: "request", route: "join" },
          new Uint8Array(GUEST_RELAY_MAX_REQUEST_BYTES + 1),
        ]) {
          const relay = yield* openRelayChannel(harness);
          yield* relay.receive(message);
          expect(relay.closes).toHaveLength(1);
          expect(["malformed", "too-large"]).toContain(relay.closes[0]);
        }
      }),
    ),
  );
});
