/**
 * Links through the Hub (`docs/linked-nodes.md`, "Through the Hub"): the link key, the target's
 * pin in the invite, Hub-only links, and the transport `withPeer` takes. Both transports are
 * fakes here; the channel itself is tested in `hubConnector/nodeLinkChannel.test.ts`.
 */
import { createServer } from "node:http";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { NodeWS } from "@effect/platform-node/NodeSocket";
import { type AdvertisedEndpoint, EnvironmentId, ORCHESTRATION_WS_METHODS } from "@ryco/contracts";
import {
  NodeLinkId,
  type NodeLinkHubPin,
  type NodeLinkInvite,
  NodeLinkKey,
  NodeLinkRpcError,
} from "@ryco/contracts/node-links";
import { RelayNodeId } from "@ryco/contracts/relay";
import { assert, it } from "@effect/vitest";
import { Deferred, Duration, Effect, Fiber, Layer } from "effect";
import { RpcClient } from "effect/rpc";
import { TestClock } from "effect/testing";

import { AuthCoreLive } from "../auth/Layers/AuthControlPlane.ts";
import { ServerSecretStoreLive } from "../auth/Layers/ServerSecretStore.ts";
import { connectCliRemote } from "../cliRemote/remotes.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { AdvertisedEndpointRegistry } from "../remote/Services/AdvertisedEndpointRegistry.ts";
import { NodeLinkHub, type NodeLinkHubAccess, makeNodeLinkHub } from "./NodeLinkHub.ts";
import { NodeLinkKeyStore, makeNodeLinkKeyStore } from "./NodeLinkKeyStore.ts";
import { nodeLinkPublicKeyOf } from "./nodeLinkKeys.ts";
import { NodeLinkStore, NodeLinkStoreLive } from "./NodeLinkStore.ts";
import { forkNodeLinkRenewal, type NodeLinkRpcClient, NodeLinks } from "./NodeLinksService.ts";
import { type NodeLinkConnectors, makeNodeLinksWith } from "./NodeLinks.ts";

const SELF = EnvironmentId.make("env-self");
const LAPTOP = EnvironmentId.make("env-laptop");
const LINK = NodeLinkId.make("link_aaaaaaaaaaaaaaaaaaaa");

const HUB_ORIGIN = "https://hub.example";
const PIN: NodeLinkHubPin = {
  hubOrigin: HUB_ORIGIN,
  nodeId: RelayNodeId.make(`node_${"L".repeat(22)}`),
  identityFingerprint: "F".repeat(43),
  continuityId: `nct_${"C".repeat(22)}`,
};
const HUB_ACCESS: NodeLinkHubAccess = {
  hubOrigin: HUB_ORIGIN,
  // Never used: the Hub transport is a fake here.
  proofs: Object.create(null),
  readPin: async () => PIN,
};

const endpoint = (
  id: string,
  httpBaseUrl: string,
  reachability: AdvertisedEndpoint["reachability"],
): AdvertisedEndpoint => ({
  id,
  label: id,
  provider: { id, label: id, kind: "private-network", isAddon: false },
  httpBaseUrl,
  wsBaseUrl: httpBaseUrl.replace(/^http/u, "ws"),
  reachability,
  compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
  source: "server",
  status: "available",
});

const environmentLayer = Layer.succeed(ServerEnvironment, {
  getEnvironmentId: Effect.succeed(SELF),
  getDescriptor: Effect.succeed({
    environmentId: SELF,
    label: "Mac mini",
    platform: { os: "darwin" as const, arch: "arm64" as const },
    serverVersion: "0.0.0-test",
    capabilities: { repositoryIdentity: true, nodeLinks: true, threadSettlement: false },
  }),
});

const endpointsLayer = Layer.succeed(AdvertisedEndpointRegistry, {
  list: Effect.succeed([endpoint("tailnet", "http://100.64.0.2:3773", "private-network")]),
  tailscaleAddresses: Effect.succeed(undefined),
});

interface Fakes {
  /** The protected store under the link keys. */
  readonly secrets: Map<string, Uint8Array>;
  /** Every connection opened, by transport. */
  readonly connections: Array<"direct" | "hub">;
  /** Socket readers can stop independently of calls that use their clients. */
  readonly disconnects: Array<Effect.Effect<void>>;
  readonly pongs: Array<Effect.Effect<void>>;
  probes: number;
  probeStalls: boolean;
  /** Construct the client, but fail the direct WebSocket upgrade. */
  failUpgrade: boolean;
  silentHubReader: boolean;
  /** The key each Hub connection was given, as its public half. */
  readonly hubKeys: Array<string>;
  /** How many connections closed. */
  closed: number;
  /** The tokens session renewals were asked for. */
  readonly rotations: Array<string>;
  /** No address of the target answers; a test may change it. */
  directFails: boolean;
  /** Renewing a session fails. */
  rotateFails: boolean;
  renewalCompleted: Deferred.Deferred<void> | null;
  /** When set, a direct connection waits for it before it opens. */
  directGate: Deferred.Deferred<void> | null;
  directInterrupted: boolean;
  /** When set, the Hub refuses every connection with it. */
  hubRefusal: NodeLinkRpcError | null;
}

/** Clients a test can tell apart: which transport lent it. */
const viaOf = (client: NodeLinkRpcClient) =>
  (client as NodeLinkRpcClient & { readonly via: "direct" | "hub" }).via;

interface Options {
  /** This node is connected to its Hub. */
  readonly hub?: boolean;
  /** No address of the target answers. */
  readonly directFails?: boolean;
}

const socket = (fakes: Fakes, via: "direct" | "hub") =>
  Effect.gen(function* () {
    const hooks = yield* RpcClient.ConnectionHooks;
    fakes.disconnects.push(hooks.onDisconnect);
    fakes.pongs.push(hooks.onPong ?? Effect.void);
    const client: NodeLinkRpcClient = Object.assign(Object.create(null), {
      via,
      [ORCHESTRATION_WS_METHODS.getThreadShells]: ({
        threadIds,
      }: {
        readonly threadIds: ReadonlyArray<string>;
      }) =>
        Effect.suspend(() => {
          assert.deepStrictEqual(threadIds, []);
          fakes.probes += 1;
          return fakes.probeStalls
            ? Effect.never
            : Effect.succeed({ threads: [], remainingThreadIds: [], snapshotSequence: 1 });
        }),
    });
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        fakes.closed += 1;
      }),
    );
    if (via === "hub" && fakes.silentHubReader) return client;
    if (via === "direct" && fakes.failUpgrade) yield* hooks.onDisconnect;
    else yield* hooks.onConnect;
    return client;
  });

const connectorsFor = (fakes: Fakes): NodeLinkConnectors => ({
  rotate: (_endpoint, token) =>
    Effect.suspend(() => {
      fakes.rotations.push(token);
      return fakes.rotateFails
        ? Effect.fail(new Error("session expired"))
        : Effect.succeed(`RENEWED-${fakes.rotations.length}`);
    }),
  direct: () =>
    Effect.suspend(() => {
      fakes.connections.push("direct");
      if (fakes.directFails) return Effect.fail(new Error("connection refused"));
      return (fakes.directGate === null ? Effect.void : Deferred.await(fakes.directGate)).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            fakes.directInterrupted = true;
          }),
        ),
        Effect.andThen(socket(fakes, "direct")),
      );
    }),
  hub: (input) =>
    Effect.suspend(() => {
      fakes.connections.push("hub");
      fakes.hubKeys.push(nodeLinkPublicKeyOf(input.privateKeyPkcs8));
      return fakes.hubRefusal === null ? socket(fakes, "hub") : Effect.fail(fakes.hubRefusal);
    }),
});

const linksLayer = (fakes: Fakes, options: Options) => {
  const storage = Layer.mergeAll(SqlitePersistenceMemory, ServerSecretStoreLive).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-node-links-hub-" })),
  );
  const keys = Layer.effect(
    NodeLinkKeyStore,
    makeNodeLinkKeyStore(async () => ({
      backend: "permissioned-file",
      get: async (name) => fakes.secrets.get(name) ?? null,
      create: async (name, value) => {
        fakes.secrets.set(name, Uint8Array.from(value));
      },
      remove: async (name) => {
        fakes.secrets.delete(name);
      },
    })),
  );
  const hub = Layer.sync(NodeLinkHub, () => {
    const created = makeNodeLinkHub();
    if (options.hub === true) created.attach(HUB_ACCESS);
    return created;
  });
  // With the background renewal, as both server layers run it (`forkNodeLinkRenewal`).
  const links = Effect.tap(makeNodeLinksWith(connectorsFor(fakes)), (built) =>
    forkNodeLinkRenewal(
      Effect.suspend(() => {
        const rotationsBefore = fakes.rotations.length;
        return built.renewDueSessions.pipe(
          Effect.tap(() => {
            const completed = fakes.renewalCompleted;
            return completed !== null && fakes.rotations.length > rotationsBefore
              ? Deferred.succeed(completed, undefined)
              : Effect.void;
          }),
        );
      }),
    ),
  );
  return Layer.effect(NodeLinks, links).pipe(
    Layer.provideMerge(Layer.mergeAll(NodeLinkStoreLive, keys, hub)),
    Layer.provideMerge(AuthCoreLive),
    Layer.provide(Layer.mergeAll(environmentLayer, endpointsLayer)),
    Layer.provideMerge(storage),
  );
};

const withLinks = <A, E>(
  use: (
    fakes: Fakes,
  ) => Effect.Effect<A, E, NodeLinks | NodeLinkStore | NodeLinkKeyStore | NodeLinkHub>,
  options: Options = {},
): Effect.Effect<A, E, never> =>
  Effect.suspend(() => {
    const fakes: Fakes = {
      secrets: new Map(),
      connections: [],
      disconnects: [],
      pongs: [],
      probes: 0,
      probeStalls: false,
      failUpgrade: false,
      silentHubReader: false,
      hubKeys: [],
      closed: 0,
      rotations: [],
      directFails: options.directFails === true,
      rotateFails: false,
      renewalCompleted: null,
      directGate: null,
      directInterrupted: false,
      hubRefusal: null,
    };
    return use(fakes).pipe(
      Effect.provide(
        Layer.orDie(linksLayer(fakes, options).pipe(Layer.provideMerge(NodeServices.layer))),
      ),
    );
  });

/** An invite from a target no address of which answers, on this node's Hub. */
const hubInvite = (overrides: Partial<NodeLinkInvite> = {}): NodeLinkInvite => ({
  linkId: LINK,
  environmentId: LAPTOP,
  label: "Laptop",
  role: "operator",
  credential: "ONE-TIME-CREDENTIAL",
  endpoints: [],
  hub: PIN,
  expiresAt: "2026-12-12T10:15:00.000Z",
  ...overrides,
});

it.describe("NodeLinks through the Hub", () => {
  it.effect("pins the acting node's link key and answers its own Hub identity", () =>
    withLinks(
      () =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          const { linkKey } = yield* links.prepareOutbound({ linkId: LINK });
          const invite = yield* links.prepareInbound({
            linkId: LINK,
            peerEnvironmentId: LAPTOP,
            peerLabel: "Laptop",
            role: "operator",
            peerLinkKey: linkKey,
          });
          assert.deepStrictEqual(invite.hub, PIN);
          const listed = yield* links.list;
          assert.strictEqual(listed.inbound[0]?.peerLinkKey, linkKey);
        }),
      { hub: true },
    ),
  );

  it.effect("does not offer a Hub route when the acting key never reached the target", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          // An old client mistook a dropped prepare reply for an unsupported RPC.
          yield* links.prepareOutbound({ linkId: LINK });
          const invite = yield* links.prepareInbound({
            linkId: LINK,
            peerEnvironmentId: LAPTOP,
            peerLabel: "Laptop",
            role: "operator",
          });
          assert.isUndefined(invite.hub);
          assert.isNotEmpty(invite.endpoints);
          assert.isUndefined((yield* links.list).inbound[0]?.peerLinkKey);
          assert.strictEqual(fakes.secrets.size, 0);
        }),
      { hub: true },
    ),
  );

  it.effect("commits the originally pinned key after a repeated prepare", () =>
    withLinks(
      () =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          const keys = yield* NodeLinkKeyStore;
          const first = yield* links.prepareOutbound({ linkId: LINK });
          const second = yield* links.prepareOutbound({ linkId: LINK });
          assert.deepStrictEqual(second, first);
          yield* links.addOutbound({ invite: hubInvite(), agentWrites: "ask" });
          const stored = yield* keys.read(LINK);
          assert.isNotNull(stored);
          assert.strictEqual(nodeLinkPublicKeyOf(stored!), first.linkKey);
        }),
      { hub: true },
    ),
  );

  it.effect("refuses a link key that is not a P-256 key", () =>
    withLinks(() =>
      Effect.gen(function* () {
        const links = yield* NodeLinks;
        const error = yield* links
          .prepareInbound({
            linkId: LINK,
            peerEnvironmentId: LAPTOP,
            peerLabel: "Laptop",
            role: "operator",
            // The shape of a key, but no point on the curve.
            peerLinkKey: NodeLinkKey.make("A".repeat(87)),
          })
          .pipe(Effect.flip);
        assert.strictEqual(error.reason, "rejected");
        assert.isNull(yield* (yield* NodeLinkStore).getInbound(LINK));
        // An uncompressed point that is not on the curve.
        const offCurve = Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString(
          "base64url",
        );
        const offCurveError = yield* links
          .prepareInbound({
            linkId: LINK,
            peerEnvironmentId: LAPTOP,
            peerLabel: "Laptop",
            role: "operator",
            peerLinkKey: NodeLinkKey.make(offCurve),
          })
          .pipe(Effect.flip);
        assert.strictEqual(offCurveError.reason, "rejected");
      }),
    ),
  );

  it.effect("removing or replacing an inbound link closes its channels through the Hub", () =>
    withLinks(() =>
      Effect.gen(function* () {
        const links = yield* NodeLinks;
        const hub = yield* NodeLinkHub;
        const input = {
          linkId: LINK,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "operator" as const,
        };
        yield* links.prepareInbound(input);
        let closed = 0;
        hub.registerChannel(LINK, () => {
          closed += 1;
        });
        yield* links.prepareInbound({ ...input, role: "viewer" });
        assert.strictEqual(closed, 1);
        hub.registerChannel(LINK, () => {
          closed += 1;
        });
        assert.isTrue(yield* links.removeInbound(LINK));
        assert.strictEqual(closed, 2);
      }),
    ),
  );

  it.effect("links through the Hub alone when no address answers, with the key it made", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          const store = yield* NodeLinkStore;
          const { linkKey } = yield* links.prepareOutbound({ linkId: LINK });
          // Not written before the link is made: an owner who stops here leaves nothing behind.
          assert.strictEqual(fakes.secrets.size, 0);
          const outbound = yield* links.addOutbound({ invite: hubInvite(), agentWrites: "ask" });
          assert.deepStrictEqual(outbound.transports, ["hub"]);
          assert.isUndefined(outbound.endpoint);
          assert.isFalse("hub" in outbound);
          assert.strictEqual(fakes.secrets.size, 1);
          assert.isNull(yield* store.readOutboundToken(LINK));
          assert.deepStrictEqual((yield* store.getOutbound(LINK))?.hub, PIN);

          const via = yield* links.withPeer(LINK, (client) => Effect.succeed(viaOf(client)));
          assert.strictEqual(via, "hub");
          assert.deepStrictEqual(fakes.hubKeys, [linkKey]);
          assert.strictEqual((yield* store.getOutbound(LINK))?.connectedVia, "hub");

          assert.isTrue(yield* links.removeOutbound(LINK));
          assert.strictEqual(fakes.secrets.size, 0);
        }),
      { hub: true },
    ),
  );

  it.effect("an unreachable target without a key for the Hub is not linked", () =>
    withLinks(
      () =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          const error = yield* links
            .addOutbound({ invite: hubInvite(), agentWrites: "ask" })
            .pipe(Effect.flip);
          assert.strictEqual(error.reason, "unreachable");
          assert.isNull(yield* (yield* NodeLinkStore).getOutbound(LINK));
        }),
      { hub: true },
    ),
  );

  it.effect("a target on another Hub is not linked through this node's", () =>
    withLinks(
      () =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          yield* links.prepareOutbound({ linkId: LINK });
          const error = yield* links
            .addOutbound({
              invite: hubInvite({ hub: { ...PIN, hubOrigin: "https://other-hub.example" } }),
              agentWrites: "ask",
            })
            .pipe(Effect.flip);
          assert.strictEqual(error.reason, "unreachable");
        }),
      { hub: true },
    ),
  );

  const storeBothWays = Effect.gen(function* () {
    const store = yield* NodeLinkStore;
    const keys = yield* NodeLinkKeyStore;
    yield* keys.prepare(LINK);
    yield* keys.commit(LINK);
    yield* store.putOutbound(
      {
        linkId: LINK,
        peerEnvironmentId: LAPTOP,
        peerLabel: "Laptop",
        role: "operator",
        agentWrites: "auto",
        transports: ["direct", "hub"],
        createdAt: "2026-12-12T10:00:00.000Z",
        endpoints: [{ httpBaseUrl: "http://100.64.0.3:3773", wsBaseUrl: "ws://100.64.0.3:3773" }],
        sessionRenewedAt: new Date().toISOString(),
        hub: PIN,
      },
      "SESSION-TOKEN",
    );
  });

  it.effect("goes directly first when an address answers", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          const links = yield* NodeLinks;
          const via = yield* links.withPeer(LINK, (client) => Effect.succeed(viaOf(client)));
          assert.strictEqual(via, "direct");
          assert.deepStrictEqual(fakes.connections, ["direct"]);
          assert.strictEqual(
            (yield* (yield* NodeLinkStore).getOutbound(LINK))?.connectedVia,
            "direct",
          );
        }),
      { hub: true },
    ),
  );

  it.effect("goes through the Hub when no address answers", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          const links = yield* NodeLinks;
          const via = yield* links.withPeer(LINK, (client) => Effect.succeed(viaOf(client)));
          assert.strictEqual(via, "hub");
          assert.deepStrictEqual(fakes.connections, ["direct", "hub"]);
        }),
      { hub: true, directFails: true },
    ),
  );

  it.effect("says why when neither transport works", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          const links = yield* NodeLinks;
          const error = yield* links.withPeer(LINK, () => Effect.void).pipe(Effect.flip);
          assert.instanceOf(error, NodeLinkRpcError);
          assert.strictEqual(error.reason, "unreachable");
          assert.include(error.message, "not connected to a Hub");
          assert.deepStrictEqual(fakes.connections, ["direct"]);
        }),
      { directFails: true },
    ),
  );

  it.effect(
    "prefers a working relay across idle closes and rechecks direct after five minutes",
    () =>
      withLinks(
        (fakes) =>
          Effect.gen(function* () {
            yield* storeBothWays;
            const call = (yield* NodeLinks).withPeer(LINK, (client) =>
              Effect.succeed(viaOf(client)),
            );
            assert.strictEqual(yield* call, "hub");
            yield* TestClock.adjust(Duration.minutes(2));
            assert.strictEqual(yield* call, "hub");
            assert.deepStrictEqual(fakes.connections, ["direct", "hub", "hub"]);
            fakes.directFails = false;
            yield* TestClock.adjust(Duration.minutes(3));
            assert.strictEqual(yield* call, "direct");
            assert.deepStrictEqual(fakes.connections, ["direct", "hub", "hub", "direct"]);
          }),
        { hub: true, directFails: true },
      ),
  );

  it.effect("falls back to direct immediately when the preferred relay is offline", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          const call = (yield* NodeLinks).withPeer(LINK, (client) => Effect.succeed(viaOf(client)));
          assert.strictEqual(yield* call, "hub");
          yield* fakes.disconnects[0]!;
          fakes.hubRefusal = new NodeLinkRpcError({ reason: "unreachable", message: "offline" });
          fakes.directFails = false;
          assert.strictEqual(yield* call, "direct");
          yield* fakes.disconnects[1]!;
          assert.strictEqual(yield* call, "direct");
          assert.deepStrictEqual(fakes.connections, ["direct", "hub", "hub", "direct", "direct"]);
        }),
      { hub: true, directFails: true },
    ),
  );

  it.effect("fails over a refused direct socket upgrade before running the operation once", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          fakes.failUpgrade = true;
          const used: string[] = [];
          yield* (yield* NodeLinks).withPeer(LINK, (client) =>
            Effect.sync(() => used.push(viaOf(client))),
          );
          assert.deepStrictEqual(fakes.connections, ["direct", "hub"]);
          assert.deepStrictEqual(used, ["hub"]);
          assert.strictEqual(fakes.closed, 1);
        }),
      { hub: true },
    ),
  );

  it.effect("tries the relay after a stalled address before trying further direct addresses", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          yield* (yield* NodeLinkStore).updateOutbound(LINK, (link) => ({
            ...link,
            endpoints: [
              ...link.endpoints,
              { httpBaseUrl: "http://192.168.0.2:3773", wsBaseUrl: "ws://192.168.0.2:3773" },
            ],
          }));
          fakes.directGate = yield* Deferred.make<void>();
          const call = (yield* NodeLinks).withPeer(LINK, (client) => Effect.succeed(viaOf(client)));
          const running = yield* call.pipe(Effect.forkChild);
          while (fakes.connections.length === 0) yield* Effect.yieldNow;
          yield* TestClock.adjust(Duration.seconds(9));
          yield* Deferred.succeed(fakes.directGate, undefined);
          assert.strictEqual(yield* Fiber.join(running), "hub");
          assert.isTrue(fakes.directInterrupted);
          assert.deepStrictEqual(fakes.connections, ["direct", "hub"]);
        }),
      { hub: true },
    ),
  );

  it.effect(
    "checks a half-open direct socket once before lending concurrent callers a fresh relay",
    () =>
      withLinks(
        (fakes) =>
          Effect.gen(function* () {
            yield* storeBothWays;
            const links = yield* NodeLinks;
            const used: string[] = [];
            const call = links.withPeer(LINK, (client) =>
              Effect.sync(() => used.push(viaOf(client))),
            );
            yield* call;
            yield* TestClock.adjust(Duration.seconds(20));
            // The laptop slept. No disconnect was delivered and the old socket no longer answers.
            fakes.probeStalls = true;
            const waiting = yield* Effect.all([call, call], { concurrency: "unbounded" }).pipe(
              Effect.forkChild,
            );
            yield* TestClock.adjust(Duration.seconds(4));
            yield* Fiber.join(waiting);
            assert.deepStrictEqual(used, ["direct", "hub", "hub"]);
            assert.deepStrictEqual(fakes.connections, ["direct", "hub"]);
            assert.strictEqual(fakes.probes, 1);
            assert.strictEqual(fakes.closed, 1);
          }),
        { hub: true },
      ),
  );

  it.effect("tries direct again when a preferred relay has silently stopped answering", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeBothWays;
          const call = (yield* NodeLinks).withPeer(LINK, (client) => Effect.succeed(viaOf(client)));
          assert.strictEqual(yield* call, "hub");
          yield* TestClock.adjust(Duration.seconds(20));
          fakes.directFails = false;
          fakes.probeStalls = true;
          const waiting = yield* call.pipe(Effect.forkChild);
          yield* TestClock.adjust(Duration.seconds(4));
          assert.strictEqual(yield* Fiber.join(waiting), "direct");
          assert.deepStrictEqual(fakes.connections, ["direct", "hub", "direct"]);
          assert.strictEqual(fakes.closed, 1);
        }),
      { hub: true, directFails: true },
    ),
  );

  it.effect("a recent pong or a successful probe keeps the connection usable", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        const call = (yield* NodeLinks).withPeer(LINK, () => Effect.void);
        yield* call;
        yield* TestClock.adjust(Duration.seconds(20));
        yield* fakes.pongs[0]!;
        yield* call;
        assert.strictEqual(fakes.probes, 0);
        yield* TestClock.adjust(Duration.seconds(20));
        yield* call;
        yield* call;
        assert.strictEqual(fakes.probes, 1);
        assert.deepStrictEqual(fakes.connections, ["direct"]);
      }),
    ),
  );

  it.effect("reopens a dropped Hub channel for concurrent callers even between calls", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          yield* links.prepareOutbound({ linkId: LINK });
          yield* links.addOutbound({ invite: hubInvite(), agentWrites: "ask" });
          const call = links.withPeer(LINK, () => Effect.void);
          yield* call;
          yield* fakes.disconnects[0]!;
          yield* Effect.all([call, call], { concurrency: "unbounded" });
          assert.deepStrictEqual(fakes.connections, ["hub", "hub"]);
          assert.strictEqual(fakes.closed, 1);
        }),
      { hub: true },
    ),
  );

  it.effect("bounds the readiness wait and closes the scope when a Hub reader never starts", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          const links = yield* NodeLinks;
          yield* links.prepareOutbound({ linkId: LINK });
          yield* links.addOutbound({ invite: hubInvite(), agentWrites: "ask" });
          fakes.silentHubReader = true;
          const running = yield* links
            .withPeer(LINK, () => Effect.void)
            .pipe(Effect.flip, Effect.forkChild);
          while (fakes.disconnects.length === 0) yield* Effect.yieldNow;
          yield* TestClock.adjust(Duration.seconds(9));
          assert.include((yield* Fiber.join(running)).message, "did not open in time");
          assert.strictEqual(fakes.closed, 1);
        }),
      { hub: true },
    ),
  );
});

it.live("observes the real direct RPC socket opening and dropping", () =>
  Effect.gen(function* () {
    const server = createServer((_request, response) => {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ token: "test" }));
    });
    const sockets = new NodeWS.WebSocketServer({ server });
    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        for (const socket of sockets.clients) socket.terminate();
        sockets.close();
        server.closeAllConnections();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }),
    );
    yield* Effect.promise(
      () => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)),
    );
    const address = server.address();
    if (address === null || typeof address === "string") throw new Error("Missing port");
    const opened = yield* Deferred.make<void>();
    const dropped = yield* Deferred.make<void>();
    yield* connectCliRemote({
      token: "test",
      httpBaseUrl: `http://127.0.0.1:${address.port}`,
      wsBaseUrl: `ws://127.0.0.1:${address.port}`,
    }).pipe(
      Effect.provideService(RpcClient.ConnectionHooks, {
        onConnect: Deferred.succeed(opened, undefined).pipe(Effect.asVoid),
        onDisconnect: Deferred.succeed(dropped, undefined).pipe(Effect.asVoid),
      }),
    );
    yield* Deferred.await(opened);
    assert.strictEqual(sockets.clients.size, 1);
    for (const socket of sockets.clients) socket.terminate();
    yield* Deferred.await(dropped);
  }).pipe(Effect.scoped),
);

/** A link that goes directly only, its session renewed at `renewedAt` (on the test clock). */
const storeDirect = (renewedAt = "1970-01-01T00:00:00.000Z") =>
  Effect.gen(function* () {
    yield* (yield* NodeLinkStore).putOutbound(
      {
        linkId: LINK,
        peerEnvironmentId: LAPTOP,
        peerLabel: "Laptop",
        role: "operator",
        agentWrites: "auto",
        transports: ["direct"],
        createdAt: "1970-01-01T00:00:00.000Z",
        endpoints: [{ httpBaseUrl: "http://100.64.0.3:3773", wsBaseUrl: "ws://100.64.0.3:3773" }],
        sessionRenewedAt: renewedAt,
      },
      "SESSION-TOKEN",
    );
  });

/** How an RPC call fails when its socket broke. */
const brokenSocket = { _tag: "RpcClientError", message: "socket closed" } as const;

it.describe("NodeLinks connections", () => {
  it.effect("retires a disconnected socket even when the caller translated the RPC error", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        const links = yield* NodeLinks;
        const result = yield* links
          .withPeer(LINK, () =>
            fakes.disconnects[0]!.pipe(Effect.andThen(Effect.fail(new Error("read failed")))),
          )
          .pipe(Effect.flip);
        assert.strictEqual(result.message, "read failed");
        assert.strictEqual(fakes.closed, 1);
        assert.deepStrictEqual(fakes.connections, ["direct"]);
        yield* links.withPeer(LINK, () => Effect.void);
        assert.deepStrictEqual(fakes.connections, ["direct", "direct"]);
      }),
    ),
  );
  it.effect("does not try an unreachable link again before its backoff ends", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeDirect();
          const links = yield* NodeLinks;
          const store = yield* NodeLinkStore;
          const attempt = links.withPeer(LINK, () => Effect.void).pipe(Effect.flip);

          assert.strictEqual((yield* attempt).reason, "unreachable");
          assert.strictEqual(fakes.connections.length, 1);
          // Within 15 seconds it fails at once, saying when it tries again.
          const fast = yield* attempt;
          assert.strictEqual(fast.reason, "unreachable");
          assert.include(fast.message, "Next attempt after");
          assert.strictEqual(fakes.connections.length, 1);
          assert.include((yield* store.getOutbound(LINK))?.lastError ?? "", "Next attempt after");

          // Then it tries again, and waits twice as long after that failure.
          yield* TestClock.adjust(Duration.seconds(16));
          yield* attempt;
          assert.strictEqual(fakes.connections.length, 2);
          yield* TestClock.adjust(Duration.seconds(16));
          yield* attempt;
          assert.strictEqual(fakes.connections.length, 2);

          // A connection that works clears the backoff and the error.
          yield* TestClock.adjust(Duration.seconds(15));
          fakes.directFails = false;
          yield* links.withPeer(LINK, () => Effect.void);
          assert.strictEqual(fakes.connections.length, 3);
          assert.isUndefined((yield* store.getOutbound(LINK))?.lastError);
        }),
      { directFails: true },
    ),
  );

  it.effect("removing a link clears its backoff", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          yield* storeDirect();
          const links = yield* NodeLinks;
          yield* links.withPeer(LINK, () => Effect.void).pipe(Effect.flip);
          yield* links.removeOutbound(LINK);
          yield* storeDirect();
          fakes.directFails = false;
          yield* links.withPeer(LINK, () => Effect.void);
          assert.strictEqual(fakes.connections.length, 2);
        }),
      { directFails: true },
    ),
  );

  it.effect("shares one connection, and closes a broken one only after its last user", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        const links = yield* NodeLinks;
        const entered = yield* Deferred.make<void>();
        const done = yield* Deferred.make<void>();
        const holder = yield* links
          .withPeer(LINK, () =>
            Deferred.succeed(entered, undefined).pipe(Effect.andThen(Deferred.await(done))),
          )
          .pipe(Effect.forkChild);
        yield* Deferred.await(entered);

        yield* links.withPeer(LINK, () => Effect.void);
        assert.strictEqual(fakes.connections.length, 1);

        // The socket broke under a second user: the next caller connects again, but the
        // connection the first user still has stays open.
        const failed = yield* links
          .withPeer(LINK, () => Effect.fail(brokenSocket))
          .pipe(Effect.flip);
        assert.strictEqual(failed, brokenSocket);
        assert.strictEqual(fakes.closed, 0);
        yield* links.withPeer(LINK, () => Effect.void);
        assert.strictEqual(fakes.connections.length, 2);
        assert.strictEqual(fakes.closed, 0);

        yield* Deferred.succeed(done, undefined);
        yield* Fiber.join(holder);
        assert.strictEqual(fakes.closed, 1);
      }),
    ),
  );

  it.effect("closes a connection nobody used for a while", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        const links = yield* NodeLinks;
        yield* links.withPeer(LINK, () => Effect.void);
        yield* TestClock.adjust(Duration.minutes(5));
        assert.strictEqual(fakes.closed, 1);
        yield* links.withPeer(LINK, () => Effect.void);
        assert.strictEqual(fakes.connections.length, 2);
      }),
    ),
  );

  it.effect("renews a session older than a week in the background", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        const store = yield* NodeLinkStore;
        const completed = yield* Deferred.make<void>();
        fakes.renewalCompleted = completed;
        yield* TestClock.adjust(Duration.days(8));
        // Advancing the test clock starts the renewal; the real file write may still be pending.
        yield* Deferred.await(completed);
        assert.deepStrictEqual(fakes.rotations, ["SESSION-TOKEN"]);
        assert.strictEqual(yield* store.readOutboundToken(LINK), "RENEWED-1");
        const renewedAtMs = Date.parse((yield* store.getOutbound(LINK))?.sessionRenewedAt ?? "");
        assert.isAbove(renewedAtMs, Duration.toMillis(Duration.days(7)));
        assert.strictEqual(fakes.connections.length, 0);
      }),
    ),
  );

  it.effect("records a renewal that failed on the link, and keeps the old session", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        fakes.rotateFails = true;
        const store = yield* NodeLinkStore;
        const completed = yield* Deferred.make<void>();
        fakes.renewalCompleted = completed;
        yield* TestClock.adjust(Duration.days(8));
        // Advancing the test clock starts the renewal; the real file write may still be pending.
        yield* Deferred.await(completed);
        assert.isAbove(fakes.rotations.length, 0);
        assert.include(
          (yield* store.getOutbound(LINK))?.lastError ?? "",
          "Could not renew the link's session",
        );
        assert.strictEqual(yield* store.readOutboundToken(LINK), "SESSION-TOKEN");
      }),
    ),
  );

  it.effect("a link removed while it connects leaves no connection behind", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        yield* storeDirect();
        const links = yield* NodeLinks;
        const gate = yield* Deferred.make<void>();
        fakes.directGate = gate;
        const using = yield* links.withPeer(LINK, () => Effect.void).pipe(Effect.forkChild);
        while (fakes.connections.length === 0) yield* Effect.yieldNow;
        const removing = yield* links.removeOutbound(LINK).pipe(Effect.forkChild);
        yield* Effect.yieldNow;
        yield* Deferred.succeed(gate, undefined);
        yield* Fiber.join(using);
        assert.isTrue(yield* Fiber.join(removing));
        assert.strictEqual(fakes.closed, 1);
        const error = yield* links.withPeer(LINK, () => Effect.void).pipe(Effect.flip);
        assert.strictEqual(error.reason, "not-found");
        assert.strictEqual(fakes.connections.length, 1);
      }),
    ),
  );

  it.effect("backs off longer when the Hub refuses the link, until the link changes", () =>
    withLinks(
      (fakes) =>
        Effect.gen(function* () {
          const keys = yield* NodeLinkKeyStore;
          yield* keys.prepare(LINK);
          yield* keys.commit(LINK);
          yield* (yield* NodeLinkStore).putOutbound(
            {
              linkId: LINK,
              peerEnvironmentId: LAPTOP,
              peerLabel: "Laptop",
              role: "operator",
              agentWrites: "auto",
              transports: ["hub"],
              createdAt: "1970-01-01T00:00:00.000Z",
              endpoints: [],
              sessionRenewedAt: "1970-01-01T00:00:00.000Z",
              hub: PIN,
            },
            null,
          );
          fakes.hubRefusal = new NodeLinkRpcError({
            reason: "rejected",
            message: "Cannot reach Laptop through the Hub: the Hub revoked this link.",
          });
          const links = yield* NodeLinks;
          const attempt = links.withPeer(LINK, () => Effect.void).pipe(Effect.flip);

          assert.strictEqual((yield* attempt).reason, "rejected");
          assert.strictEqual(fakes.connections.length, 1);
          // Longer than an unreachable target's 15 seconds: a minute, then two.
          yield* TestClock.adjust(Duration.seconds(30));
          assert.strictEqual((yield* attempt).reason, "rejected");
          assert.strictEqual(fakes.connections.length, 1);
          yield* TestClock.adjust(Duration.seconds(31));
          yield* attempt;
          assert.strictEqual(fakes.connections.length, 2);
          yield* TestClock.adjust(Duration.seconds(61));
          yield* attempt;
          assert.strictEqual(fakes.connections.length, 2);

          // Changing the link tries it again at once.
          yield* links.updateOutbound({ linkId: LINK, agentWrites: "ask" });
          fakes.hubRefusal = null;
          yield* links.withPeer(LINK, () => Effect.void);
          assert.strictEqual(fakes.connections.length, 3);
          // Each connection erased its copy of the key, never the stored key.
          assert.strictEqual(new Set(fakes.hubKeys).size, 1);
        }),
      { hub: true },
    ),
  );
});
