import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { Duration, Effect, Layer } from "effect";
import { TestClock } from "effect/testing";

import type { ServerConfigShape } from "../../config.ts";
import { ServerConfig } from "../../config.ts";
import { PersistenceSqlError } from "../../persistence/Errors.ts";
import { AuthSessionRepositoryLive } from "../../persistence/Layers/AuthSessions.ts";
import { SqlitePersistenceMemory } from "../../persistence/Layers/Sqlite.ts";
import { AuthSessionRepository } from "../../persistence/Services/AuthSessions.ts";
import {
  BootstrapCredentialError,
  BootstrapCredentialService,
} from "../Services/BootstrapCredentialService.ts";
import { AuthControlPlane } from "../Services/AuthControlPlane.ts";
import { ServerAuth, type ServerAuthShape } from "../Services/ServerAuth.ts";
import { SessionCredentialService } from "../Services/SessionCredentialService.ts";
import { AuthControlPlaneLive } from "./AuthControlPlane.ts";
import { BootstrapCredentialServiceLive } from "./BootstrapCredentialService.ts";
import { makeServerAuth, ServerAuthLive, toBootstrapExchangeAuthError } from "./ServerAuth.ts";
import { ServerAuthPolicyLive } from "./ServerAuthPolicy.ts";
import { ServerSecretStoreLive } from "./ServerSecretStore.ts";
import { makeSessionCredentialService } from "./SessionCredentialService.ts";
import { directRpcPrincipal, rpcPrincipalOwnerKey } from "../../ws/RpcPrincipal.ts";
import { EnvironmentId } from "@ryco/contracts";
import { NodeLinkId, nodeLinkSessionSubject } from "@ryco/contracts/node-links";
import { NodeLinkStore, NodeLinkStoreLive } from "../../nodeLinks/NodeLinkStore.ts";

const makeServerConfigLayer = (overrides?: Partial<ServerConfigShape>) =>
  Layer.effect(
    ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig;
      return {
        ...config,
        ...overrides,
      } satisfies ServerConfigShape;
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "ryco-auth-server-test-" })),
  );

const makeServerAuthLayer = (overrides?: Partial<ServerConfigShape>) =>
  ServerAuthLive.pipe(
    Layer.provide(SqlitePersistenceMemory),
    Layer.provide(ServerSecretStoreLive),
    Layer.provide(makeServerConfigLayer(overrides)),
  );

/** `ServerAuthLive` with the node's links, as the server builds it. */
const makeLinkedServerAuthLayer = () => {
  const config = makeServerConfigLayer();
  return ServerAuthLive.pipe(
    Layer.provideMerge(NodeLinkStoreLive),
    Layer.provide(SqlitePersistenceMemory),
    Layer.provide(ServerSecretStoreLive),
    Layer.provide(config),
  );
};

/** `ServerAuthLive` over a session store whose reads fail while `failing` is set. */
const makeFaultyServerAuthLayer = (store: { failing: boolean }) =>
  Layer.effect(ServerAuth, makeServerAuth).pipe(
    Layer.provideMerge(AuthControlPlaneLive),
    Layer.provideMerge(
      Layer.mergeAll(
        BootstrapCredentialServiceLive,
        Layer.effect(SessionCredentialService, makeSessionCredentialService).pipe(
          Layer.provide(
            Layer.effect(
              AuthSessionRepository,
              Effect.gen(function* () {
                const repository = yield* AuthSessionRepository;
                return {
                  ...repository,
                  getById: (input) =>
                    store.failing
                      ? Effect.fail(
                          new PersistenceSqlError({
                            operation: "AuthSessionRepository.getById:query",
                            detail: "database is locked",
                          }),
                        )
                      : repository.getById(input),
                };
              }),
            ).pipe(Layer.provide(AuthSessionRepositoryLive)),
          ),
        ),
      ),
    ),
    Layer.provideMerge(ServerAuthPolicyLive),
    Layer.provide(SqlitePersistenceMemory),
    Layer.provide(ServerSecretStoreLive),
    Layer.provide(makeServerConfigLayer()),
  );

const makeWebSocketRequest = (
  websocketToken: string,
): Parameters<ServerAuthShape["authenticateWebSocketUpgrade"]>[0] =>
  ({
    cookies: {},
    headers: {},
    url: `/ws?wsToken=${websocketToken}`,
    originalUrl: `/ws?wsToken=${websocketToken}`,
  }) as unknown as Parameters<ServerAuthShape["authenticateWebSocketUpgrade"]>[0];

const makeCookieRequest = (
  sessionToken: string,
): Parameters<ServerAuthShape["authenticateHttpRequest"]>[0] =>
  ({
    cookies: {
      ryco_session: sessionToken,
    },
    headers: {},
  }) as unknown as Parameters<ServerAuthShape["authenticateHttpRequest"]>[0];

const makeBearerRequest = (
  token: string | undefined,
  cookies: Record<string, string> = {},
): Parameters<ServerAuthShape["authenticateHttpRequest"]>[0] =>
  ({
    cookies,
    headers: token === undefined ? {} : { authorization: `Bearer ${token}` },
  }) as unknown as Parameters<ServerAuthShape["authenticateHttpRequest"]>[0];

const requestMetadata = {
  deviceType: "desktop" as const,
  os: "macOS",
  browser: "Chrome",
  ipAddress: "192.168.1.23",
};

it.layer(NodeServices.layer)("ServerAuthLive", (it) => {
  it.effect("never accepts an external MCP credential as HTTP or WebSocket auth", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const request = makeBearerRequest(`rycoext_${"A".repeat(43)}`);
      const http = yield* Effect.flip(serverAuth.authenticateHttpRequest(request));
      expect(http.status).toBe(401);
      const websocket = yield* Effect.flip(serverAuth.authenticateWebSocketUpgrade(request));
      expect(websocket.status).toBe(401);
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("maps invalid bootstrap credential failures to 401", () =>
    Effect.sync(() => {
      const error = toBootstrapExchangeAuthError(
        new BootstrapCredentialError({
          message: "Unknown bootstrap credential.",
          status: 401,
        }),
      );

      expect(error.status).toBe(401);
      expect(error.message).toBe("Invalid bootstrap credential.");
    }),
  );

  it.effect("maps unexpected bootstrap failures to 500", () =>
    Effect.sync(() => {
      const error = toBootstrapExchangeAuthError(
        new BootstrapCredentialError({
          message: "Failed to consume bootstrap credential.",
          status: 500,
          cause: new Error("sqlite is unavailable"),
        }),
      );

      expect(error.status).toBe(500);
      expect(error.message).toBe("Failed to validate bootstrap credential.");
    }),
  );

  it.effect("redeems a Hub-linked code only as a bearer that acts at its linked role", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const bootstrap = yield* BootstrapCredentialService;
      const link = {
        trustSource: "account-enrolled",
        enrollmentId: "enr_laptop",
        clientFingerprint: "fp-laptop",
        role: "operator",
      } as const;
      const issueLinked = () =>
        bootstrap.issueOneTimeToken({
          ttl: Duration.minutes(2),
          subject: "hub-linked",
          label: "Linked through Hub · Laptop",
          link,
        });

      // Never listed to the owner as a pairing link.
      const asBearer = yield* issueLinked();
      expect(yield* serverAuth.listPairingLinks()).toEqual([]);

      const bearer = yield* serverAuth.exchangeBootstrapCredentialForBearerSession(
        asBearer.credential,
        requestMetadata,
      );
      const session = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(bearer.sessionToken),
      );
      expect(session.role).toBe("client");
      expect(session.link).toEqual(link);
      expect(directRpcPrincipal(session)).toMatchObject({
        transport: "direct",
        role: "operator",
        canManageLocalAccess: false,
      });
      // The linked role, for a phone on a direct route where no relay reports one.
      expect(
        yield* serverAuth.getSessionState(makeBearerRequest(bearer.sessionToken)),
      ).toMatchObject({ authenticated: true, role: "client", linkedRole: "operator" });
      // Its sockets keep the link too: the role ceiling, and the end the socket closes at.
      const websocket = yield* serverAuth.issueWebSocketToken(session);
      const socketSession = yield* serverAuth.authenticateWebSocketUpgrade(
        makeWebSocketRequest(websocket.token),
      );
      expect(socketSession.link).toEqual(link);
      expect(directRpcPrincipal(socketSession)).toMatchObject({
        transport: "direct",
        role: "operator",
        canManageLocalAccess: false,
      });

      // A browser cookie is never made from one.
      const asCookie = yield* issueLinked();
      const refused = yield* Effect.flip(
        serverAuth.exchangeBootstrapCredential(asCookie.credential, requestMetadata),
      );
      expect(refused.status).toBe(401);
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("acts with a node link's role while the link stands, and not after", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const bootstrap = yield* BootstrapCredentialService;
      const links = yield* NodeLinkStore;
      const linkId = NodeLinkId.make("link_cccccccccccccccccccc");
      yield* links.putInbound({
        linkId,
        peerEnvironmentId: EnvironmentId.make("env-laptop"),
        peerLabel: "Laptop",
        role: "operator",
        createdAt: "2026-12-12T10:00:00.000Z",
      });
      const issued = yield* bootstrap.issueOneTimeToken({
        role: "client",
        subject: nodeLinkSessionSubject(linkId),
        label: "Linked node: Laptop",
      });
      const bearer = yield* serverAuth.exchangeBootstrapCredentialForBearerSession(
        issued.credential,
        { deviceType: "bot" },
      );
      const session = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(bearer.sessionToken),
      );
      expect(session.nodeLink).toMatchObject({ linkId, role: "operator", peerLabel: "Laptop" });
      expect(directRpcPrincipal(session)).toMatchObject({
        transport: "direct",
        role: "operator",
        canManageLocalAccess: false,
      });
      const websocket = yield* serverAuth.issueWebSocketToken(session);
      const socketSession = yield* serverAuth.authenticateWebSocketUpgrade(
        makeWebSocketRequest(websocket.token),
      );
      expect(directRpcPrincipal(socketSession).role).toBe("operator");

      // A link narrowed to viewer narrows the session at its next authentication.
      yield* links.updateInbound(linkId, (link) => ({ ...link, role: "viewer" }));
      const narrowed = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(bearer.sessionToken),
      );
      expect(directRpcPrincipal(narrowed).role).toBe("viewer");

      // Once the link is removed, the session no longer authenticates on either path.
      yield* links.removeInbound(linkId);
      const http = yield* Effect.flip(
        serverAuth.authenticateHttpRequest(makeBearerRequest(bearer.sessionToken)),
      );
      expect(http.status).toBe(401);
      const socket = yield* Effect.flip(
        serverAuth.authenticateWebSocketUpgrade(makeWebSocketRequest(websocket.token)),
      );
      expect(socket.status).toBe(401);
    }).pipe(Effect.provide(makeLinkedServerAuthLayer())),
  );

  it.effect("a relinked node's new session supersedes the older link once used", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const bootstrap = yield* BootstrapCredentialService;
      const links = yield* NodeLinkStore;
      const laptop = EnvironmentId.make("env-laptop");
      const inbound = (linkId: NodeLinkId, createdAt: string) =>
        links.putInbound({
          linkId,
          peerEnvironmentId: laptop,
          peerLabel: "Laptop",
          role: "operator",
          createdAt,
        });
      const redeem = (linkId: NodeLinkId) =>
        bootstrap
          .issueOneTimeToken({ role: "client", subject: nodeLinkSessionSubject(linkId) })
          .pipe(
            Effect.flatMap((issued) =>
              serverAuth.exchangeBootstrapCredentialForBearerSession(issued.credential, {
                deviceType: "bot",
              }),
            ),
          );
      const oldLink = NodeLinkId.make("link_eeeeeeeeeeeeeeeeeeee");
      const newLink = NodeLinkId.make("link_ffffffffffffffffffff");
      yield* inbound(oldLink, "2026-12-12T10:00:00.000Z");
      const oldBearer = yield* redeem(oldLink);
      yield* inbound(newLink, "2026-12-12T11:00:00.000Z");
      // Prepared but not redeemed: the old link still works, and using it keeps the new one.
      yield* serverAuth.authenticateHttpRequest(makeBearerRequest(oldBearer.sessionToken));
      expect(yield* links.getInbound(newLink)).not.toBeNull();
      const newBearer = yield* redeem(newLink);
      expect((yield* links.getInbound(newLink))?.redeemedAt).toBeDefined();
      // Redeemed but not used yet (the acting node may never have seen the answer): both stand.
      yield* serverAuth.authenticateHttpRequest(makeBearerRequest(oldBearer.sessionToken));
      expect(yield* links.getInbound(oldLink)).not.toBeNull();
      // The new session's first use supersedes the old link.
      yield* serverAuth.authenticateHttpRequest(makeBearerRequest(newBearer.sessionToken));
      expect(yield* links.getInbound(oldLink)).toBeNull();
      const refused = yield* Effect.flip(
        serverAuth.authenticateHttpRequest(makeBearerRequest(oldBearer.sessionToken)),
      );
      expect(refused.status).toBe(401);
      // A link's invite never becomes a browser cookie.
      const asCookie = yield* bootstrap.issueOneTimeToken({
        role: "client",
        subject: nodeLinkSessionSubject(newLink),
      });
      const cookie = yield* Effect.flip(
        serverAuth.exchangeBootstrapCredential(asCookie.credential, requestMetadata),
      );
      expect(cookie.status).toBe(401);
    }).pipe(Effect.provide(makeLinkedServerAuthLayer())),
  );

  it.effect("refuses a node link's invite where the node keeps no links", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const bootstrap = yield* BootstrapCredentialService;
      const issued = yield* bootstrap.issueOneTimeToken({
        role: "client",
        subject: nodeLinkSessionSubject(NodeLinkId.make("link_dddddddddddddddddddd")),
      });
      const refused = yield* Effect.flip(
        serverAuth.exchangeBootstrapCredentialForBearerSession(issued.credential, {
          deviceType: "bot",
        }),
      );
      expect(refused.status).toBe(401);
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("issues client pairing credentials by default", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;

      const pairingCredential = yield* serverAuth.issuePairingCredential();
      const exchanged = yield* serverAuth.exchangeBootstrapCredential(
        pairingCredential.credential,
        requestMetadata,
      );
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(exchanged.sessionToken),
      );

      expect(verified.sessionId.length).toBeGreaterThan(0);
      expect(verified.role).toBe("client");
      expect(verified.subject).toBe("one-time-token");
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("refuses cookie-authenticated mutations from documents the app does not own", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const pairingCredential = yield* serverAuth.issuePairingCredential();
      const { sessionToken } = yield* serverAuth.exchangeBootstrapCredential(
        pairingCredential.credential,
        requestMetadata,
      );
      const request = (method: string, headers: Record<string, string>, bearer = false) =>
        ({
          method,
          cookies: bearer ? {} : { ryco_session: sessionToken },
          headers: {
            host: "127.0.0.1:3773",
            ...(bearer ? { authorization: `Bearer ${sessionToken}` } : {}),
            ...headers,
          },
        }) as unknown as Parameters<ServerAuthShape["authenticateHttpRequest"]>[0];

      // A sandboxed agent page in WebKit: opaque origin, and a beacon that
      // reuses the embedding page's Origin but is still cross-site.
      for (const headers of [
        { origin: "null" },
        { origin: "null", "sec-fetch-site": "cross-site" },
        { origin: "http://127.0.0.1:3773", "sec-fetch-site": "cross-site" },
        { origin: "http://127.0.0.1:4000" },
      ]) {
        const refused = yield* Effect.flip(
          serverAuth.authenticateHttpRequest(request("POST", headers)),
        );
        expect(refused.status).toBe(403);
      }

      // The app's own requests, safe reads, and bearer callers still pass.
      for (const allowed of [
        request("POST", { origin: "http://127.0.0.1:3773", "sec-fetch-site": "same-origin" }),
        request("POST", {}),
        request("GET", { origin: "null", "sec-fetch-site": "cross-site" }),
        request("POST", { origin: "null" }, true),
      ]) {
        const session = yield* serverAuth.authenticateHttpRequest(allowed);
        expect(session.sessionId.length).toBeGreaterThan(0);
      }
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("keeps dev servers with separate homes signed in side by side in one browser", () => {
    const devUrl = new URL("http://localhost:5750");
    const cookieRequest = (cookies: Record<string, string>) =>
      ({ cookies, headers: {} }) as unknown as Parameters<
        ServerAuthShape["authenticateHttpRequest"]
      >[0];
    const pairInBrowser = Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const pairing = yield* serverAuth.issuePairingCredential();
      const { sessionToken } = yield* serverAuth.exchangeBootstrapCredential(
        pairing.credential,
        requestMetadata,
      );
      const state = yield* serverAuth.getSessionState(cookieRequest({}));
      return {
        cookieName: state.auth.sessionCookieName,
        sessionToken,
        authenticate: (cookies: Record<string, string>) =>
          serverAuth.authenticateHttpRequest(cookieRequest(cookies)),
      };
    });
    // Fresh layers: two servers with their own homes, not one server's memoized services.
    return Effect.gen(function* () {
      const first = yield* pairInBrowser;
      yield* Effect.gen(function* () {
        const second = yield* pairInBrowser;
        // Cookies are per host, not per port: one jar holds both, plus a server's that uses
        // the shared name.
        expect(second.cookieName).not.toBe(first.cookieName);
        const jar = {
          ryco_session: second.sessionToken,
          [first.cookieName]: first.sessionToken,
          [second.cookieName]: second.sessionToken,
        };
        expect((yield* first.authenticate(jar)).role).toBe("client");
        expect((yield* second.authenticate(jar)).role).toBe("client");
        // A worktree home never reads the shared name, which another key signed.
        const foreignOnly = yield* Effect.flip(
          first.authenticate({ ryco_session: second.sessionToken }),
        );
        expect(foreignOnly.status).toBe(401);
      }).pipe(Effect.provide(Layer.fresh(makeServerAuthLayer({ devUrl, port: 14020 }))));
    }).pipe(Effect.provide(Layer.fresh(makeServerAuthLayer({ devUrl, port: 13790 }))));
  });

  it.effect("issues startup pairing URLs that bootstrap owner sessions", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;

      const pairingUrl = yield* serverAuth.issueStartupPairingUrl("http://127.0.0.1:3773");
      const token = new URLSearchParams(new URL(pairingUrl).hash.slice(1)).get("token");
      const listedPairingLinks = yield* serverAuth.listPairingLinks();
      expect(token).toBeTruthy();
      expect(
        listedPairingLinks.some((pairingLink) => pairingLink.subject === "owner-bootstrap"),
      ).toBe(false);

      const exchanged = yield* serverAuth.exchangeBootstrapCredential(token ?? "", requestMetadata);
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(exchanged.sessionToken),
      );

      expect(verified.role).toBe("owner");
      expect(verified.subject).toBe("owner-bootstrap");
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("lists owner pairing links next to client links, never the startup owner link", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const authControlPlane = yield* AuthControlPlane;

      yield* serverAuth.issueStartupPairingUrl("http://127.0.0.1:3773");
      const owner = yield* authControlPlane.createPairingLink({
        role: "owner",
        label: "Desktop SSH",
      });
      const client = yield* serverAuth.issuePairingCredential({ label: "Julius iPhone" });

      const listed = yield* serverAuth.listPairingLinks();
      expect(listed.map((link) => [link.id, link.role]).toSorted()).toEqual(
        [
          [owner.id, "owner"],
          [client.id, "client"],
        ].toSorted(),
      );
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("caps owner pairing links at 15 minutes", () =>
    Effect.gen(function* () {
      const authControlPlane = yield* AuthControlPlane;

      const tooLong = yield* Effect.flip(
        authControlPlane.createPairingLink({ role: "owner", ttl: Duration.minutes(16) }),
      );
      expect(tooLong.message).toBe("An owner pairing link can last at most 15 minutes.");
      const atCap = yield* authControlPlane.createPairingLink({
        role: "owner",
        ttl: Duration.minutes(15),
      });
      expect(atCap.role).toBe("owner");
      const client = yield* authControlPlane.createPairingLink({ ttl: Duration.hours(1) });
      expect(client.role).toBe("client");
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("ignores an empty session cookie and uses the bearer header", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const pairing = yield* serverAuth.issuePairingCredential();
      const { sessionToken } = yield* serverAuth.exchangeBootstrapCredential(
        pairing.credential,
        requestMetadata,
      );
      const session = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(sessionToken, { ryco_session: "" }),
      );
      expect(session.sessionId.length).toBeGreaterThan(0);

      const refused = yield* Effect.flip(
        serverAuth.authenticateHttpRequest(makeBearerRequest(undefined, { ryco_session: "" })),
      );
      expect(refused.status).toBe(401);
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("reports the presented session's own id in the session state", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const pairing = yield* serverAuth.issuePairingCredential({ label: "Desktop SSH" });
      const paired = yield* serverAuth.exchangeBootstrapCredentialForBearerSession(
        pairing.credential,
        requestMetadata,
      );
      const request = makeBearerRequest(paired.sessionToken);
      const session = yield* serverAuth.authenticateHttpRequest(request);

      const state = yield* serverAuth.getSessionState(request);
      expect(state).toMatchObject({
        authenticated: true,
        role: "client",
        sessionId: session.sessionId,
      });
      const anonymous = yield* serverAuth.getSessionState(makeBearerRequest("not-a-session"));
      expect(anonymous.sessionId).toBeUndefined();
    }).pipe(Effect.provide(makeServerAuthLayer())),
  );

  it.effect("lists pairing links and revokes other client sessions while keeping the owner", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;

      const ownerExchange = yield* serverAuth.exchangeBootstrapCredential(
        "desktop-bootstrap-token",
        requestMetadata,
      );
      const ownerSession = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(ownerExchange.sessionToken),
      );
      const pairingCredential = yield* serverAuth.issuePairingCredential({
        label: "Julius iPhone",
      });
      const listedPairingLinks = yield* serverAuth.listPairingLinks();
      const clientExchange = yield* serverAuth.exchangeBootstrapCredential(
        pairingCredential.credential,
        {
          ...requestMetadata,
          deviceType: "mobile",
          os: "iOS",
          browser: "Safari",
          ipAddress: "192.168.1.88",
        },
      );
      const clientSession = yield* serverAuth.authenticateHttpRequest(
        makeCookieRequest(clientExchange.sessionToken),
      );
      const clientsBeforeRevoke = yield* serverAuth.listClientSessions(ownerSession.sessionId);
      const revokedCount = yield* serverAuth.revokeOtherClientSessions(ownerSession.sessionId);
      const clientsAfterRevoke = yield* serverAuth.listClientSessions(ownerSession.sessionId);

      expect(listedPairingLinks.map((entry) => entry.id)).toContain(pairingCredential.id);
      expect(listedPairingLinks.find((entry) => entry.id === pairingCredential.id)?.label).toBe(
        "Julius iPhone",
      );
      expect(clientsBeforeRevoke).toHaveLength(2);
      expect(
        clientsBeforeRevoke.find((entry) => entry.sessionId === ownerSession.sessionId)?.current,
      ).toBe(true);
      expect(
        clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.current,
      ).toBe(false);
      expect(
        clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
          .label,
      ).toBe("Julius iPhone");
      expect(
        clientsBeforeRevoke.find((entry) => entry.sessionId === clientSession.sessionId)?.client
          .deviceType,
      ).toBe("mobile");
      expect(revokedCount).toBe(1);
      expect(clientsAfterRevoke).toHaveLength(1);
      expect(clientsAfterRevoke[0]?.sessionId).toBe(ownerSession.sessionId);
    }).pipe(
      Effect.provide(
        makeServerAuthLayer({
          desktopBootstrapToken: "desktop-bootstrap-token",
        }),
      ),
    ),
  );

  it.effect("answers a session store fault as unavailable, never as a rejected credential", () => {
    const store = { failing: false };
    return Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const pairing = yield* serverAuth.issuePairingCredential({ label: "Studio Mac" });
      const paired = yield* serverAuth.exchangeBootstrapCredentialForBearerSession(
        pairing.credential,
        requestMetadata,
      );
      const request = makeBearerRequest(paired.sessionToken);
      const session = yield* serverAuth.authenticateHttpRequest(request);
      const websocket = yield* serverAuth.issueWebSocketToken(session);

      // The database is busy: the client is told to retry, not to pair again.
      store.failing = true;
      const sessionState = yield* Effect.flip(serverAuth.getSessionState(request));
      expect(sessionState.status).toBe(503);
      const http = yield* Effect.flip(serverAuth.authenticateHttpRequest(request));
      expect(http.status).toBe(503);
      const upgrade = yield* Effect.flip(
        serverAuth.authenticateWebSocketUpgrade(makeWebSocketRequest(websocket.token)),
      );
      expect(upgrade.status).toBe(503);
      // A credential the node rejects is still answered as one.
      expect(yield* serverAuth.getSessionState(makeBearerRequest("not-a-session-token"))).toEqual(
        expect.objectContaining({ authenticated: false }),
      );

      store.failing = false;
      expect(yield* serverAuth.getSessionState(request)).toEqual(
        expect.objectContaining({ authenticated: true, role: "client" }),
      );
    }).pipe(Effect.provide(makeFaultyServerAuthLayer(store)));
  });

  it.effect("renews a direct bearer pairing over its own bearer only", () =>
    Effect.gen(function* () {
      const serverAuth = yield* ServerAuth;
      const pairing = yield* serverAuth.issuePairingCredential({ label: "Julius iPhone" });
      const paired = yield* serverAuth.exchangeBootstrapCredentialForBearerSession(
        pairing.credential,
        { ...requestMetadata, deviceType: "mobile" },
      );

      const original = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(paired.sessionToken),
      );

      // Renewed right after pairing: nothing to renew yet.
      const tooSoon = yield* Effect.flip(
        serverAuth.rotateBearerSession(makeBearerRequest(paired.sessionToken)),
      );
      expect(tooSoon.status).toBe(409);

      yield* TestClock.adjust(Duration.days(2));
      const renewed = yield* serverAuth.rotateBearerSession(makeBearerRequest(paired.sessionToken));
      expect(renewed).toMatchObject({
        authenticated: true,
        role: "client",
        sessionMethod: "bearer-session-token",
      });
      expect(renewed.sessionToken).not.toBe(paired.sessionToken);
      const verified = yield* serverAuth.authenticateHttpRequest(
        makeBearerRequest(renewed.sessionToken),
      );
      expect(verified.subject).toBe("one-time-token");
      // A new session of the same pairing: work it started before the renewal keeps its owner.
      expect(verified.sessionId).not.toBe(original.sessionId);
      expect(verified.chainId).toBe(original.chainId);
      expect(rpcPrincipalOwnerKey(directRpcPrincipal(verified))).toBe(
        rpcPrincipalOwnerKey(directRpcPrincipal(original)),
      );

      // A browser session cookie never renews into anything, as a cookie or
      // presented as a bearer.
      const ownerPairing = yield* serverAuth.issuePairingCredential({ role: "owner" });
      const browser = yield* serverAuth.exchangeBootstrapCredential(
        ownerPairing.credential,
        requestMetadata,
      );
      const cookieOnly = yield* Effect.flip(
        serverAuth.rotateBearerSession(makeCookieRequest(browser.sessionToken)),
      );
      expect(cookieOnly.status).toBe(401);
      const cookieAsBearer = yield* Effect.flip(
        serverAuth.rotateBearerSession(makeBearerRequest(browser.sessionToken)),
      );
      expect(cookieAsBearer.status).toBe(403);
    }).pipe(Effect.provide(Layer.merge(makeServerAuthLayer(), TestClock.layer()))),
  );
});
