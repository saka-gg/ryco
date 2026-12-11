import * as NodeServices from "@effect/platform-node/NodeServices";
import { type AuthClientSession, AuthSessionId, EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, nodeLinkSessionSubject } from "@ryco/contracts/node-links";
import { assert, it } from "@effect/vitest";
import { DateTime, Effect, Layer, Ref, Stream } from "effect";

import { ServerSecretStoreLive } from "../auth/Layers/ServerSecretStore.ts";
import { BootstrapCredentialService } from "../auth/Services/BootstrapCredentialService.ts";
import { SessionCredentialService } from "../auth/Services/SessionCredentialService.ts";
import { ServerConfig } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import { AdvertisedEndpointRegistry } from "../remote/Services/AdvertisedEndpointRegistry.ts";
import { NodeLinkStore, NodeLinkStoreLive } from "./NodeLinkStore.ts";
import { NodeLinks, NodeLinksLive } from "./NodeLinks.ts";

const SELF = EnvironmentId.make("env-self");
const LAPTOP = EnvironmentId.make("env-laptop");
const LINK = NodeLinkId.make("link_aaaaaaaaaaaaaaaaaaaa");
const OTHER_LINK = NodeLinkId.make("link_bbbbbbbbbbbbbbbbbbbb");

interface Fakes {
  readonly issued: Ref.Ref<ReadonlyArray<{ readonly subject?: string; readonly role?: string }>>;
  readonly sessions: Ref.Ref<ReadonlyArray<AuthClientSession>>;
}

const clientSession = (sessionId: string, subject: string): AuthClientSession =>
  ({
    sessionId: AuthSessionId.make(sessionId),
    subject,
    role: "client",
    method: "bearer-session-token",
    client: { deviceType: "bot" },
    issuedAt: DateTime.nowUnsafe(),
    lastConnectedAt: null,
    connected: false,
    current: false,
  }) as unknown as AuthClientSession;

const makeLayer = (fakes: Fakes) => {
  const environment = Layer.succeed(ServerEnvironment, {
    getEnvironmentId: Effect.succeed(SELF),
    getDescriptor: Effect.succeed({
      environmentId: SELF,
      label: "Mac mini",
    } as never),
  });
  const endpoints = Layer.succeed(AdvertisedEndpointRegistry, {
    list: Effect.succeed([
      {
        id: "loopback",
        label: "This machine",
        provider: { id: "core", label: "Core", kind: "core", isAddon: false },
        httpBaseUrl: "http://127.0.0.1:3773",
        wsBaseUrl: "ws://127.0.0.1:3773",
        reachability: "loopback",
        compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
        source: "server",
        status: "available",
      },
      {
        id: "tailnet",
        label: "Tailnet",
        provider: { id: "tailscale", label: "Tailscale", kind: "private-network", isAddon: true },
        httpBaseUrl: "http://100.64.0.2:3773",
        wsBaseUrl: "ws://100.64.0.2:3773",
        reachability: "private-network",
        compatibility: { hostedHttpsApp: "mixed-content-blocked", desktopApp: "compatible" },
        source: "server",
        status: "available",
      },
    ] as never),
    tailscaleAddresses: Effect.succeed([]),
  } as never);
  const bootstrap = Layer.succeed(BootstrapCredentialService, {
    issueOneTimeToken: (input) =>
      Ref.update(fakes.issued, (current) => [
        ...current,
        {
          ...(input?.subject === undefined ? {} : { subject: input.subject }),
          ...(input?.role === undefined ? {} : { role: input.role }),
        },
      ]).pipe(
        Effect.as({
          id: "pairing-1",
          credential: "ONE-TIME-CREDENTIAL",
          expiresAt: DateTime.makeUnsafe(Date.parse("2026-12-12T10:15:00.000Z")),
        }),
      ),
    listActive: () => Effect.succeed([]),
    streamChanges: Stream.empty,
    revoke: () => Effect.succeed(true),
    consume: () => Effect.die("unused"),
  });
  const sessions = Layer.succeed(SessionCredentialService, {
    listActive: () => Ref.get(fakes.sessions),
    revoke: (sessionId) =>
      Ref.modify(fakes.sessions, (current) => [
        current.some((session) => session.sessionId === sessionId),
        current.filter((session) => session.sessionId !== sessionId),
      ]),
  } as never);
  const store = NodeLinkStoreLive.pipe(
    Layer.provide(ServerSecretStoreLive),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-node-links-" })),
  );
  return NodeLinksLive.pipe(
    Layer.provideMerge(store),
    Layer.provide(Layer.mergeAll(environment, endpoints, bootstrap, sessions)),
  );
};

const withLinks = <A, E>(
  use: (fakes: Fakes) => Effect.Effect<A, E, NodeLinks | NodeLinkStore>,
): Effect.Effect<A, E, never> =>
  Effect.gen(function* () {
    const fakes: Fakes = {
      issued: yield* Ref.make<Fakes["issued"] extends Ref.Ref<infer T> ? T : never>([]),
      sessions: yield* Ref.make<ReadonlyArray<AuthClientSession>>([]),
    };
    return yield* use(fakes).pipe(Effect.provide(makeLayer(fakes)));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)) as Effect.Effect<A, E, never>;

it.describe("NodeLinks", () => {
  it.effect("prepares an inbound link with a one-time credential bound to the link", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        const links = yield* NodeLinks;
        const invite = yield* links.prepareInbound({
          linkId: LINK,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "operator",
        });
        assert.strictEqual(invite.environmentId, SELF);
        assert.strictEqual(invite.label, "Mac mini");
        assert.strictEqual(invite.credential, "ONE-TIME-CREDENTIAL");
        // Loopback names the asking machine itself; only the Tailnet address is offered.
        assert.deepStrictEqual(invite.endpoints, [
          { httpBaseUrl: "http://100.64.0.2:3773", wsBaseUrl: "ws://100.64.0.2:3773" },
        ]);
        assert.deepStrictEqual(yield* Ref.get(fakes.issued), [
          { subject: nodeLinkSessionSubject(LINK), role: "client" },
        ]);
        const listed = yield* links.list;
        assert.strictEqual(listed.inbound.length, 1);
        assert.strictEqual(listed.inbound[0]?.role, "operator");
        assert.strictEqual(listed.inbound[0]?.peerLabel, "Laptop");
      }),
    ),
  );

  it.effect("refuses to link a node to itself", () =>
    withLinks(() =>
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
    ),
  );

  it.effect("replaces an older link from the same node and ends its sessions", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        const links = yield* NodeLinks;
        yield* links.prepareInbound({
          linkId: OTHER_LINK,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "viewer",
        });
        yield* Ref.set(fakes.sessions, [
          clientSession("session-old", nodeLinkSessionSubject(OTHER_LINK)),
          clientSession("session-phone", "one-time-token"),
        ]);
        yield* links.prepareInbound({
          linkId: LINK,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "operator",
        });
        const listed = yield* links.list;
        assert.deepStrictEqual(
          listed.inbound.map((link) => link.linkId),
          [LINK],
        );
        assert.deepStrictEqual(
          (yield* Ref.get(fakes.sessions)).map((session) => session.sessionId),
          ["session-phone"],
        );
      }),
    ),
  );

  it.effect("removing an inbound link ends its sessions", () =>
    withLinks((fakes) =>
      Effect.gen(function* () {
        const links = yield* NodeLinks;
        yield* links.prepareInbound({
          linkId: LINK,
          peerEnvironmentId: LAPTOP,
          peerLabel: "Laptop",
          role: "operator",
        });
        yield* Ref.set(fakes.sessions, [
          clientSession("session-link", nodeLinkSessionSubject(LINK)),
        ]);
        assert.isTrue(yield* links.removeInbound(LINK));
        assert.deepStrictEqual(yield* Ref.get(fakes.sessions), []);
        const store = yield* NodeLinkStore;
        assert.isNull(yield* store.getInbound(LINK));
      }),
    ),
  );

  it.effect("an outbound link that answers as another node is refused", () =>
    withLinks(() =>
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
    ),
  );

  it.effect("keeps outbound sessions in the secret store, not in the link file", () =>
    withLinks(() =>
      Effect.gen(function* () {
        const store = yield* NodeLinkStore;
        yield* store.putOutbound(
          {
            linkId: LINK,
            peerEnvironmentId: LAPTOP,
            peerLabel: "Laptop",
            role: "operator",
            agentWrites: "auto",
            createdAt: "2026-12-12T10:00:00.000Z",
            endpoints: [
              { httpBaseUrl: "http://100.64.0.3:3773", wsBaseUrl: "ws://100.64.0.3:3773" },
            ],
            sessionRenewedAt: "2026-12-12T10:00:00.000Z",
          },
          "SESSION-TOKEN",
        );
        assert.strictEqual(yield* store.readOutboundToken(LINK), "SESSION-TOKEN");
        const links = yield* NodeLinks;
        const listed = yield* links.list;
        assert.strictEqual(listed.outbound.length, 1);
        assert.isFalse(JSON.stringify(listed).includes("SESSION-TOKEN"));
        assert.isFalse("endpoints" in (listed.outbound[0] ?? {}));
        assert.isTrue(yield* links.removeOutbound(LINK));
        assert.isNull(yield* store.readOutboundToken(LINK));
      }),
    ),
  );
});
