import * as NodeServices from "@effect/platform-node/NodeServices";
import { type AdvertisedEndpoint, EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, nodeLinkSessionSubject } from "@ryco/contracts/node-links";
import { assert, it } from "@effect/vitest";
import { Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import { AuthCoreLive } from "../auth/Layers/AuthControlPlane.ts";
import { ServerSecretStoreLive } from "../auth/Layers/ServerSecretStore.ts";
import { BootstrapCredentialService } from "../auth/Services/BootstrapCredentialService.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { SqlitePersistenceMemory } from "../persistence/Layers/Sqlite.ts";
import { AdvertisedEndpointRegistry } from "../remote/Services/AdvertisedEndpointRegistry.ts";
import { NodeLinkHub, NodeLinkHubLive } from "./NodeLinkHub.ts";
import { noteVerifiedHubLink, supersedeOlderInboundLinks } from "./inboundLinkRemoval.ts";
import { generateNodeLinkKey } from "./nodeLinkKeys.ts";
import { NodeLinkKeyStoreMemory } from "./NodeLinkKeyStore.ts";
import { NodeLinkStore, NodeLinkStoreLive } from "./NodeLinkStore.ts";
import { NodeLinks } from "./NodeLinksService.ts";
import { makeNodeLinks, NodeLinksLive } from "./NodeLinks.ts";
import { makeNodeLinksDeferred, type NodeLinksModule } from "./NodeLinksDeferred.ts";

const SELF = EnvironmentId.make("env-self");
const LAPTOP = EnvironmentId.make("env-laptop");
const LINK = NodeLinkId.make("link_aaaaaaaaaaaaaaaaaaaa");
const OTHER_LINK = NodeLinkId.make("link_bbbbbbbbbbbbbbbbbbbb");

const endpoint = (
  id: string,
  httpBaseUrl: string,
  reachability: AdvertisedEndpoint["reachability"],
): AdvertisedEndpoint => ({
  id,
  label: id,
  provider: {
    id,
    label: id,
    kind: reachability === "loopback" ? "core" : "private-network",
    isAddon: false,
  },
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
    capabilities: { repositoryIdentity: true, threadSettlement: true, nodeLinks: true },
  }),
});

const endpointsLayer = Layer.succeed(AdvertisedEndpointRegistry, {
  list: Effect.succeed([
    endpoint("loopback", "http://127.0.0.1:3773", "loopback"),
    endpoint("tailnet", "http://100.64.0.2:3773", "private-network"),
  ]),
  tailscaleAddresses: Effect.succeed(undefined),
});

/** The links over the node's real pairing and session stores, in memory. */
const linksLayer = (() => {
  const storage = Layer.mergeAll(SqlitePersistenceMemory, ServerSecretStoreLive).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-node-links-" })),
  );
  return NodeLinksLive.pipe(
    Layer.provideMerge(NodeLinkStoreLive),
    Layer.provideMerge(NodeLinkKeyStoreMemory),
    Layer.provideMerge(NodeLinkHubLive),
    Layer.provideMerge(AuthCoreLive),
    Layer.provide(Layer.mergeAll(environmentLayer, endpointsLayer)),
    Layer.provideMerge(storage),
  );
})();

/** A session a link holds here, as redeeming its invite makes it. */
const issueLinkSession = (linkId: NodeLinkId) =>
  Effect.flatMap(SessionCredentialService, (sessions) =>
    sessions.issue({
      subject: nodeLinkSessionSubject(linkId),
      role: "client",
      method: "bearer-session-token",
      client: { deviceType: "bot", label: "Linked node: Laptop" },
    }),
  );

const activeSubjects = Effect.flatMap(SessionCredentialService, (sessions) =>
  sessions.listActive().pipe(Effect.map((active) => active.map((session) => session.subject))),
);

const prepare = (linkId: NodeLinkId, role: "viewer" | "operator" = "operator") =>
  Effect.flatMap(NodeLinks, (links) =>
    links.prepareInbound({ linkId, peerEnvironmentId: LAPTOP, peerLabel: "Laptop", role }),
  );

it.layer(linksLayer.pipe(Layer.provideMerge(NodeServices.layer)))("NodeLinks", (it) => {
  it.effect("prepares an inbound link with a one-time credential bound to the link", () =>
    Effect.gen(function* () {
      const links = yield* NodeLinks;
      const invite = yield* prepare(LINK);
      assert.strictEqual(invite.environmentId, SELF);
      assert.strictEqual(invite.label, "Mac mini");
      assert.strictEqual(invite.role, "operator");
      // Loopback names the asking machine itself; only the Tailnet address is offered.
      assert.deepStrictEqual(invite.endpoints, [
        { httpBaseUrl: "http://100.64.0.2:3773", wsBaseUrl: "ws://100.64.0.2:3773" },
      ]);
      const pairing = yield* BootstrapCredentialService;
      const grant = yield* pairing.consume(invite.credential);
      assert.strictEqual(grant.subject, nodeLinkSessionSubject(LINK));
      assert.strictEqual(grant.role, "client");
      const listed = yield* links.list;
      assert.deepStrictEqual(
        listed.inbound.map((link) => [link.linkId, link.role, link.peerLabel]),
        [[LINK, "operator", "Laptop"]],
      );
      yield* links.removeInbound(LINK);
    }),
  );

  it.effect("refuses to link a node to itself", () =>
    Effect.gen(function* () {
      const links = yield* NodeLinks;
      const error = yield* links
        .prepareInbound({
          linkId: LINK,
          peerEnvironmentId: SELF,
          peerLabel: "Mac mini",
          role: "operator",
        })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "self");
    }),
  );

  it.effect("keeps an older link from the same node working until the new one is redeemed", () =>
    Effect.gen(function* () {
      const links = yield* NodeLinks;
      yield* prepare(OTHER_LINK, "viewer");
      yield* issueLinkSession(OTHER_LINK);
      yield* prepare(LINK);
      assert.sameMembers(
        (yield* links.list).inbound.map((link) => link.linkId),
        [LINK, OTHER_LINK],
      );
      assert.include(yield* activeSubjects, nodeLinkSessionSubject(OTHER_LINK));
      yield* links.removeInbound(LINK);
      yield* links.removeInbound(OTHER_LINK);
    }),
  );

  it.effect("removing an inbound link ends its sessions", () =>
    Effect.gen(function* () {
      const links = yield* NodeLinks;
      yield* prepare(LINK);
      yield* issueLinkSession(LINK);
      assert.include(yield* activeSubjects, nodeLinkSessionSubject(LINK));
      assert.isTrue(yield* links.removeInbound(LINK));
      assert.notInclude(yield* activeSubjects, nodeLinkSessionSubject(LINK));
      assert.isNull(yield* (yield* NodeLinkStore).getInbound(LINK));
    }),
  );

  it.effect(
    "a used link supersedes the same node's older ones: sessions and Hub channels end",
    () =>
      Effect.gen(function* () {
        const store = yield* NodeLinkStore;
        const hub = yield* NodeLinkHub;
        const sessions = yield* SessionCredentialService;
        const inbound = (linkId: NodeLinkId, createdAt: string) => ({
          linkId,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "operator" as const,
          createdAt,
        });
        const older = inbound(OTHER_LINK, "2026-12-12T10:00:00.000Z");
        const newer = inbound(LINK, "2026-12-12T11:00:00.000Z");
        yield* store.putInbound(older);
        yield* store.putInbound(newer);
        yield* issueLinkSession(OTHER_LINK);
        let olderChannelClosed = false;
        let newerChannelClosed = false;
        hub.registerChannel(OTHER_LINK, () => {
          olderChannelClosed = true;
        });
        const unregisterNewer = hub.registerChannel(LINK, () => {
          newerChannelClosed = true;
        });
        const deps = { store, sessions, hub };
        // The older link in use never supersedes the newer one.
        yield* supersedeOlderInboundLinks(deps, older);
        assert.isNotNull(yield* store.getInbound(LINK));
        yield* supersedeOlderInboundLinks(deps, newer);
        assert.isNull(yield* store.getInbound(OTHER_LINK));
        assert.notInclude(yield* activeSubjects, nodeLinkSessionSubject(OTHER_LINK));
        assert.isTrue(olderChannelClosed);
        assert.isFalse(newerChannelClosed);
        unregisterNewer();
        yield* (yield* NodeLinks).removeInbound(LINK);
      }),
  );

  it.effect("records a Hub-only connection once and leaves a replaced or removed grant alone", () =>
    Effect.gen(function* () {
      const store = yield* NodeLinkStore;
      const deps = { store, hub: yield* NodeLinkHub, sessions: yield* SessionCredentialService };
      yield* (yield* NodeLinks).prepareInbound({
        linkId: LINK,
        peerEnvironmentId: LAPTOP,
        peerLabel: "Laptop",
        role: "operator",
        peerLinkKey: generateNodeLinkKey().publicKey,
      });
      const grant = (yield* store.getInbound(LINK))!;
      yield* noteVerifiedHubLink(deps, grant);
      const verified = (yield* store.getInbound(LINK))!;
      assert.isString(verified.redeemedAt);
      yield* TestClock.adjust(Duration.seconds(1));
      yield* noteVerifiedHubLink(deps, verified);
      assert.strictEqual((yield* store.getInbound(LINK))?.redeemedAt, verified.redeemedAt);
      yield* store.putInbound({ ...grant, createdAt: "2026-12-12T10:00:00.000Z" });
      yield* noteVerifiedHubLink(deps, grant);
      assert.isUndefined((yield* store.getInbound(LINK))?.redeemedAt);
      yield* store.removeInbound(LINK);
      yield* noteVerifiedHubLink(deps, grant);
      assert.isNull(yield* store.getInbound(LINK));
    }),
  );

  it.effect("the server's links load their implementation on first use only", () =>
    Effect.gen(function* () {
      let loads = 0;
      const load = async (): Promise<NodeLinksModule> => {
        loads += 1;
        return { makeNodeLinks, NodeLinkKeyStoreLive: NodeLinkKeyStoreMemory };
      };
      const links = yield* makeNodeLinksDeferred(load);
      // Background renewal on a node with no outbound link never loads the implementation.
      yield* TestClock.adjust(Duration.minutes(3));
      assert.strictEqual(loads, 0);
      assert.deepStrictEqual(yield* links.list, { outbound: [], inbound: [] });
      yield* links.list;
      assert.strictEqual(loads, 1);
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(environmentLayer, endpointsLayer))),
  );

  it.effect("refuses an invite that names this node", () =>
    Effect.gen(function* () {
      const links = yield* NodeLinks;
      const error = yield* links
        .addOutbound({
          agentWrites: "ask",
          invite: {
            linkId: LINK,
            environmentId: SELF,
            label: "Mac mini",
            role: "operator",
            credential: "ONE-TIME-CREDENTIAL",
            endpoints: [],
            expiresAt: "2026-12-12T10:15:00.000Z",
          },
        })
        .pipe(Effect.flip);
      assert.strictEqual(error.reason, "self");
    }),
  );

  it.effect("keeps outbound sessions in the secret store, never in the link list", () =>
    Effect.gen(function* () {
      const store = yield* NodeLinkStore;
      yield* store.putOutbound(
        {
          linkId: LINK,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "operator",
          agentWrites: "auto",
          transports: ["direct"],
          createdAt: "2026-12-12T10:00:00.000Z",
          endpoints: [{ httpBaseUrl: "http://100.64.0.3:3773", wsBaseUrl: "ws://100.64.0.3:3773" }],
          sessionRenewedAt: "2026-12-12T10:00:00.000Z",
        },
        "SESSION-TOKEN",
      );
      assert.strictEqual(yield* store.readOutboundToken(LINK), "SESSION-TOKEN");
      const links = yield* NodeLinks;
      const listed = yield* links.list;
      assert.strictEqual(listed.outbound.length, 1);
      assert.notInclude(JSON.stringify(listed), "SESSION-TOKEN");
      assert.notProperty(listed.outbound[0] ?? {}, "endpoints");
      assert.isTrue(yield* links.removeOutbound(LINK));
      assert.isNull(yield* store.readOutboundToken(LINK));
    }),
  );
});
