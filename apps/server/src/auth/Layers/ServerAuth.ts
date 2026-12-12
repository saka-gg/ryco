import {
  type AuthBearerBootstrapResult,
  type AuthClientSession,
  type AuthBootstrapResult,
  type AuthPairingCredentialResult,
  type AuthSessionState,
  type AuthWebSocketTokenResult,
} from "@ryco/contracts";
import { DateTime, Effect, Layer, Option } from "effect";
import * as HttpServerRequest from "effect/http/HttpServerRequest";

import { ServerConfig, type ServerConfigShape } from "../../config.ts";
import { isLocalListenerHost } from "../../startupAccess.ts";
import { AuthControlPlane, OWNER_BOOTSTRAP_PAIRING_SUBJECT } from "../Services/AuthControlPlane.ts";
import { ServerAuthPolicyLive } from "./ServerAuthPolicy.ts";
import { BootstrapCredentialService } from "../Services/BootstrapCredentialService.ts";
import { BootstrapCredentialError } from "../Services/BootstrapCredentialService.ts";
import { ServerAuthPolicy } from "../Services/ServerAuthPolicy.ts";
import {
  ServerAuth,
  type AuthenticatedSession,
  AuthError,
  type ServerAuthShape,
} from "../Services/ServerAuth.ts";
import {
  type SessionCredentialError,
  SessionCredentialService,
  type SessionCredentialUnavailableError,
  type SessionRotationRefusal,
  type VerifiedSession,
} from "../Services/SessionCredentialService.ts";
import { AuthControlPlaneLive, AuthCoreLive } from "./AuthControlPlane.ts";
import {
  isNodeLinkSessionSubject,
  nodeLinkIdOfSubject,
  type NodeLinkInbound,
  nodeLinkSessionSubject,
} from "@ryco/contracts/node-links";
import { NodeLinkStore } from "../../nodeLinks/NodeLinkStore.ts";

type BootstrapExchangeResult = {
  readonly response: AuthBootstrapResult;
  readonly sessionToken: string;
};

const AUTHORIZATION_PREFIX = "Bearer ";
const WEBSOCKET_TOKEN_QUERY_PARAM = "wsToken";

function normalizeHost(value: string | null | undefined): string | null {
  const trimmed = value?.trim().toLowerCase();
  return trimmed && trimmed.length > 0 ? trimmed : null;
}

function parseOrigin(value: string | undefined): URL | null {
  if (value === undefined || value.trim().length === 0) {
    return null;
  }
  try {
    return new URL(value);
  } catch {
    return null;
  }
}

function hostnameFromHostHeader(value: string | undefined): string | null {
  const host = normalizeHost(value);
  if (host === null) {
    return null;
  }
  try {
    return new URL(`http://${host}`).hostname.toLowerCase();
  } catch {
    return host.split(":")[0]?.toLowerCase() ?? null;
  }
}

function defaultPortForProtocol(protocol: string): string | null {
  switch (protocol) {
    case "http:":
      return "80";
    case "https:":
      return "443";
    default:
      return null;
  }
}

function resolvedOriginPort(origin: URL): string | null {
  return origin.port || defaultPortForProtocol(origin.protocol);
}

function portFromHostHeader(value: string | undefined): string | null {
  const host = normalizeHost(value);
  if (host === null) {
    return null;
  }
  try {
    return new URL(`http://${host}`).port || null;
  } catch {
    const port = host.split(":")[1];
    return port && /^\d+$/u.test(port) ? port : null;
  }
}

const SAFE_HTTP_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Whether a state-changing request that rides the session cookie came from a
 * document other than the app's own. Browsers can attach the cookie to
 * requests the app never made: WebKit sends it from sandboxed, opaque-origin
 * frames such as agent HTML renders (`Origin: null`, and a beacon that reuses
 * the parent's Origin but says `Sec-Fetch-Site: cross-site`), and SameSite
 * ignores ports. Bearer callers carry their own credential and are not checked.
 */
function isForeignCookieMutation(
  request: HttpServerRequest.HttpServerRequest,
  config: ServerConfigShape,
): boolean {
  if (SAFE_HTTP_METHODS.has((request.method ?? "GET").toUpperCase())) return false;
  if (request.headers["sec-fetch-site"]?.trim().toLowerCase() === "cross-site") return true;
  return !isAcceptedWebSocketOrigin({
    origin: request.headers.origin,
    host: request.headers.host,
    config,
  });
}

function isAcceptedWebSocketOrigin(input: {
  readonly origin: string | undefined;
  readonly host: string | undefined;
  readonly config: ServerConfigShape;
}): boolean {
  const origin = parseOrigin(input.origin);
  if (origin === null) {
    return input.origin === undefined || input.origin.trim().length === 0;
  }

  const originHost = normalizeHost(origin.host);
  if (originHost === null) {
    return false;
  }

  const requestHost = normalizeHost(input.host);
  if (requestHost !== null && originHost === requestHost) {
    return true;
  }

  if (input.config.devUrl !== undefined && origin.origin === input.config.devUrl.origin) {
    return true;
  }

  const configuredHost = normalizeHost(input.config.host);
  const configuredPort = String(input.config.port);
  const originPort = resolvedOriginPort(origin);
  if (
    configuredHost !== null &&
    origin.hostname.toLowerCase() === configuredHost &&
    originPort === configuredPort
  ) {
    return true;
  }

  const requestHostname = hostnameFromHostHeader(input.host);
  const requestPort = portFromHostHeader(input.host);
  return (
    requestHostname !== null &&
    requestPort !== null &&
    originPort === requestPort &&
    isLocalListenerHost(origin.hostname) &&
    isLocalListenerHost(requestHostname)
  );
}

export function toBootstrapExchangeAuthError(cause: BootstrapCredentialError): AuthError {
  if (cause.status === 500) {
    return new AuthError({
      message: "Failed to validate bootstrap credential.",
      status: 500,
      cause,
    });
  }

  return new AuthError({
    message: "Invalid bootstrap credential.",
    status: 401,
    cause,
  });
}

const toCredentialRejection = (cause: SessionCredentialError) =>
  new AuthError({
    message: "Unauthorized request.",
    status: 401,
    cause,
  });

/** The session store did not answer: a passing fault, not a rejected credential. */
const toCredentialCheckUnavailable = (cause: SessionCredentialUnavailableError) =>
  new AuthError({
    message: "Session credentials cannot be checked right now. Try again.",
    status: 503,
    cause,
  });

const ROTATION_REFUSAL_STATUS = {
  "not-bearer": 403,
  superseded: 409,
  "renewed-recently": 409,
  "renewal-limit": 409,
  idle: 401,
} as const satisfies Record<SessionRotationRefusal, 401 | 403 | 409>;

/**
 * A checked credential as the request's session. Both the HTTP and the socket
 * paths use it, so a Hub-linked session keeps its link (its role ceiling and its
 * end) on either.
 */
const toAuthenticatedSession = (session: VerifiedSession): AuthenticatedSession => ({
  sessionId: session.sessionId,
  chainId: session.chainId,
  subject: session.subject,
  method: session.method,
  role: session.role,
  ...(session.expiresAt ? { expiresAt: session.expiresAt } : {}),
  ...(session.link === null ? {} : { link: session.link }),
});

function parseBearerToken(request: HttpServerRequest.HttpServerRequest): string | null {
  const header = request.headers["authorization"];
  if (typeof header !== "string" || !header.startsWith(AUTHORIZATION_PREFIX)) {
    return null;
  }
  const token = header.slice(AUTHORIZATION_PREFIX.length).trim();
  return token.length > 0 ? token : null;
}

export const makeServerAuth = Effect.gen(function* () {
  const policy = yield* ServerAuthPolicy;
  const config = yield* ServerConfig;
  const bootstrapCredentials = yield* BootstrapCredentialService;
  const authControlPlane = yield* AuthControlPlane;
  const sessions = yield* SessionCredentialService;
  const descriptor = yield* policy.getDescriptor();
  // Absent where no links are kept (tools, tests): a link's session is then refused.
  const nodeLinks = yield* Effect.serviceOption(NodeLinkStore);

  /**
   * A link's session acts with the role its inbound link grants now; once the link is removed,
   * the session no longer authenticates (and its pairing was revoked with it).
   */
  const attachNodeLink = (
    session: AuthenticatedSession,
  ): Effect.Effect<AuthenticatedSession, AuthError> => {
    if (!isNodeLinkSessionSubject(session.subject)) return Effect.succeed(session);
    const linkId = nodeLinkIdOfSubject(session.subject);
    const refused = new AuthError({ message: "This node link was removed.", status: 401 });
    if (linkId === null || Option.isNone(nodeLinks)) return Effect.fail(refused);
    return nodeLinks.value.getInbound(linkId).pipe(
      Effect.tap((inbound) => (inbound === null ? Effect.void : supersedeOlderLinks(inbound))),
      Effect.flatMap((inbound) =>
        inbound === null
          ? Effect.fail(refused)
          : Effect.succeed({
              ...session,
              nodeLink: {
                linkId,
                role: inbound.role,
                peerEnvironmentId: inbound.peerEnvironmentId,
                peerLabel: inbound.peerLabel,
              },
            } satisfies AuthenticatedSession),
      ),
    );
  };

  const authenticateToken = (token: string): Effect.Effect<AuthenticatedSession, AuthError> =>
    sessions.verify(token).pipe(
      Effect.map(toAuthenticatedSession),
      Effect.flatMap(attachNodeLink),
      Effect.catchTags({
        SessionCredentialError: (cause) =>
          Effect.logWarning("Rejected authenticated session credential.").pipe(
            Effect.annotateLogs({
              reason: cause.message,
            }),
            Effect.andThen(Effect.fail(toCredentialRejection(cause))),
          ),
        SessionCredentialUnavailableError: (cause) =>
          Effect.fail(toCredentialCheckUnavailable(cause)),
      }),
    );

  const authenticateRequest = (request: HttpServerRequest.HttpServerRequest) => {
    const cookieToken = [sessions.cookieName, ...sessions.legacyCookieNames]
      .map((cookieName) => request.cookies[cookieName])
      .find((token): token is string => typeof token === "string" && token.length > 0);
    const bearerToken = parseBearerToken(request);
    const credential = cookieToken ?? bearerToken;
    if (!credential) {
      return Effect.fail(
        new AuthError({
          message: "Authentication required.",
          status: 401,
        }),
      );
    }
    if (cookieToken !== undefined && isForeignCookieMutation(request, config)) {
      return Effect.logWarning("Rejected a cross-site request carrying the session cookie.", {
        method: request.method,
        origin: request.headers.origin ?? null,
        fetchSite: request.headers["sec-fetch-site"] ?? null,
      }).pipe(
        Effect.andThen(
          Effect.fail(new AuthError({ message: "Invalid request origin.", status: 403 })),
        ),
      );
    }
    return authenticateToken(credential);
  };

  const getSessionState: ServerAuthShape["getSessionState"] = (request) =>
    authenticateRequest(request).pipe(
      Effect.map(
        (session) =>
          ({
            authenticated: true,
            auth: descriptor,
            sessionId: session.sessionId,
            role: session.role,
            sessionMethod: session.method,
            ...(session.expiresAt ? { expiresAt: DateTime.toUtc(session.expiresAt) } : {}),
            ...(session.link ? { linkedRole: session.link.role } : {}),
            ...(session.nodeLink ? { linkedRole: session.nodeLink.role } : {}),
          }) satisfies AuthSessionState,
      ),
      // A missing or rejected credential is an answer; a credential that could
      // not be checked is not one, and is left to fail for the caller to retry.
      Effect.catchIf(
        (error) => error.status === 401,
        () =>
          Effect.succeed({
            authenticated: false,
            auth: descriptor,
          } satisfies AuthSessionState),
      ),
    );

  const exchangeBootstrapCredential: ServerAuthShape["exchangeBootstrapCredential"] = (
    credential,
    requestMetadata,
  ) =>
    bootstrapCredentials.consume(credential).pipe(
      Effect.mapError(toBootstrapExchangeAuthError),
      // A Hub-linked grant belongs to a native device's bearer store, and a node link's to the
      // acting node's; neither ever becomes a browser cookie.
      Effect.filterOrFail(
        (grant) => grant.link === undefined && !isNodeLinkSessionSubject(grant.subject),
        () => new AuthError({ message: "Invalid bootstrap credential.", status: 401 }),
      ),
      Effect.flatMap((grant) =>
        sessions
          .issue({
            method: "browser-session-cookie",
            subject: grant.subject,
            role: grant.role,
            client: {
              ...requestMetadata,
              ...(grant.label ? { label: grant.label } : {}),
            },
          })
          .pipe(
            Effect.mapError(
              (cause) =>
                new AuthError({
                  message: "Failed to issue authenticated session.",
                  cause,
                }),
            ),
          ),
      ),
      Effect.map(
        (session) =>
          ({
            response: {
              authenticated: true,
              role: session.role,
              sessionMethod: session.method,
              expiresAt: DateTime.toUtc(session.expiresAt),
            } satisfies AuthBootstrapResult,
            sessionToken: session.token,
          }) satisfies BootstrapExchangeResult,
      ),
    );

  /** A link's invite is redeemed only while its inbound link still stands. */
  const checkNodeLinkGrant = (subject: string) => {
    if (!isNodeLinkSessionSubject(subject)) return Effect.void;
    const linkId = nodeLinkIdOfSubject(subject);
    const refused = new AuthError({ message: "This node link was removed.", status: 401 });
    if (linkId === null || Option.isNone(nodeLinks)) return Effect.fail(refused);
    return nodeLinks.value
      .getInbound(linkId)
      .pipe(Effect.flatMap((inbound) => (inbound === null ? Effect.fail(refused) : Effect.void)));
  };

  const noteNodeLinkRedeemed = (subject: string) =>
    Effect.gen(function* () {
      const linkId = nodeLinkIdOfSubject(subject);
      if (linkId === null || Option.isNone(nodeLinks)) return;
      const redeemedAt = DateTime.formatIso(yield* DateTime.now);
      yield* nodeLinks.value.updateInbound(linkId, (link) => ({ ...link, redeemedAt }));
    }).pipe(Effect.catch((cause) => Effect.logWarning("node-links.redeem-note-failed", { cause })));

  /**
   * A link's session is used: it supersedes the links the same node held here before it (they
   * are removed and their sessions end), so relinking a node never leaves two links. Superseding
   * waits for the first use, not the redemption: a relink whose redemption the acting node never
   * saw (it timed out, and the app then removes the new link) leaves the old link working.
   */
  const supersedeOlderLinks = (inbound: NodeLinkInbound) =>
    Effect.gen(function* () {
      if (Option.isNone(nodeLinks)) return;
      const store = nodeLinks.value;
      const superseded = (yield* store.listInbound).filter(
        (link) =>
          link.linkId !== inbound.linkId &&
          link.peerEnvironmentId === inbound.peerEnvironmentId &&
          link.createdAt < inbound.createdAt,
      );
      if (superseded.length === 0) return;
      const subjects = new Set(superseded.map((link) => nodeLinkSessionSubject(link.linkId)));
      for (const link of superseded) yield* store.removeInbound(link.linkId);
      const active = yield* sessions.listActive();
      for (const session of active.filter((entry) => subjects.has(entry.subject))) {
        yield* sessions.revoke(session.sessionId);
      }
    }).pipe(
      // The link works either way; an old one left behind is removed by hand.
      Effect.catch((cause) => Effect.logWarning("node-links.supersede-failed", { cause })),
    );

  const exchangeBootstrapCredentialForBearerSession: ServerAuthShape["exchangeBootstrapCredentialForBearerSession"] =
    (credential, requestMetadata) =>
      bootstrapCredentials.consume(credential).pipe(
        Effect.mapError(toBootstrapExchangeAuthError),
        Effect.tap((grant) => checkNodeLinkGrant(grant.subject)),
        Effect.flatMap((grant) =>
          sessions
            .issue({
              method: "bearer-session-token",
              subject: grant.subject,
              role: grant.role,
              client: {
                ...requestMetadata,
                ...(grant.label ? { label: grant.label } : {}),
              },
              ...(grant.link === undefined ? {} : { link: grant.link }),
            })
            .pipe(
              Effect.mapError(
                (cause) =>
                  new AuthError({
                    message: "Failed to issue authenticated session.",
                    cause,
                  }),
              ),
              Effect.tap(() =>
                isNodeLinkSessionSubject(grant.subject)
                  ? noteNodeLinkRedeemed(grant.subject)
                  : Effect.void,
              ),
            ),
        ),
        Effect.map(
          (session) =>
            ({
              authenticated: true,
              role: session.role,
              sessionMethod: "bearer-session-token",
              expiresAt: DateTime.toUtc(session.expiresAt),
              sessionToken: session.token,
            }) satisfies AuthBearerBootstrapResult,
        ),
      );

  const issuePairingCredential: ServerAuthShape["issuePairingCredential"] = (input) =>
    authControlPlane
      .createPairingLink({
        role: input?.role ?? "client",
        subject: input?.role === "owner" ? OWNER_BOOTSTRAP_PAIRING_SUBJECT : "one-time-token",
        ...(input?.label ? { label: input.label } : {}),
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AuthError({
              message: "Failed to issue pairing credential.",
              cause,
            }),
        ),
        Effect.map(
          (issued) =>
            ({
              id: issued.id,
              credential: issued.credential,
              ...(issued.label ? { label: issued.label } : {}),
              expiresAt: issued.expiresAt,
            }) satisfies AuthPairingCredentialResult,
        ),
      );

  // Client and owner links alike; the startup owner link is the node's own.
  const listPairingLinks: ServerAuthShape["listPairingLinks"] = () =>
    authControlPlane
      .listPairingLinks({
        excludeSubjects: [OWNER_BOOTSTRAP_PAIRING_SUBJECT],
      })
      .pipe(
        Effect.mapError(
          (cause) =>
            new AuthError({
              message: "Failed to load pairing links.",
              cause,
            }),
        ),
      );

  const revokePairingLink: ServerAuthShape["revokePairingLink"] = (id) =>
    authControlPlane.revokePairingLink(id).pipe(
      Effect.mapError(
        (cause) =>
          new AuthError({
            message: "Failed to revoke pairing link.",
            cause,
          }),
      ),
    );

  const listClientSessions: ServerAuthShape["listClientSessions"] = (currentSessionId) =>
    authControlPlane.listSessions().pipe(
      Effect.mapError(
        (cause) =>
          new AuthError({
            message: "Failed to load paired clients.",
            cause,
          }),
      ),
      Effect.map((clientSessions) =>
        clientSessions.map((clientSession): AuthClientSession => ({
          ...clientSession,
          current: clientSession.sessionId === currentSessionId,
        })),
      ),
    );

  const revokeClientSession: ServerAuthShape["revokeClientSession"] = (
    currentSessionId,
    targetSessionId,
  ) =>
    Effect.gen(function* () {
      if (currentSessionId === targetSessionId) {
        return yield* new AuthError({
          message: "Use revoke other clients to keep the current owner session active.",
          status: 403,
        });
      }
      return yield* authControlPlane.revokeSession(targetSessionId).pipe(
        Effect.mapError(
          (cause) =>
            new AuthError({
              message: "Failed to revoke client session.",
              cause,
            }),
        ),
      );
    });

  const revokeOtherClientSessions: ServerAuthShape["revokeOtherClientSessions"] = (
    currentSessionId,
  ) =>
    authControlPlane.revokeOtherSessionsExcept(currentSessionId).pipe(
      Effect.mapError(
        (cause) =>
          new AuthError({
            message: "Failed to revoke other client sessions.",
            cause,
          }),
      ),
    );

  const issueStartupPairingUrl: ServerAuthShape["issueStartupPairingUrl"] = (baseUrl) =>
    issuePairingCredential({ role: "owner" }).pipe(
      Effect.map((issued) => {
        const url = new URL(baseUrl);
        url.pathname = "/pair";
        url.searchParams.delete("token");
        url.hash = new URLSearchParams([["token", issued.credential]]).toString();
        return url.toString();
      }),
    );

  const issueWebSocketToken: ServerAuthShape["issueWebSocketToken"] = (session) =>
    sessions.issueWebSocketToken(session.sessionId).pipe(
      Effect.mapError(
        (cause) =>
          new AuthError({
            message: "Failed to issue websocket token.",
            cause,
          }),
      ),
      Effect.map(
        (issued) =>
          ({
            token: issued.token,
            expiresAt: DateTime.toUtc(issued.expiresAt),
          }) satisfies AuthWebSocketTokenResult,
      ),
    );

  const rotateBearerSession: ServerAuthShape["rotateBearerSession"] = (request) =>
    Effect.gen(function* () {
      // Only the bearer itself renews: a cookie on the same request is ignored.
      const bearerToken = parseBearerToken(request);
      if (!bearerToken) {
        return yield* new AuthError({
          message: "A bearer session is required.",
          status: 401,
        });
      }
      const session = yield* authenticateToken(bearerToken);
      if (session.method !== "bearer-session-token") {
        return yield* new AuthError({
          message: "Only bearer sessions renew by rotation.",
          status: 403,
        });
      }
      const rotated = yield* sessions.rotate(session.sessionId).pipe(
        Effect.catchTags({
          SessionRotationError: (cause) =>
            Effect.fail(
              new AuthError({
                message: cause.message,
                status: ROTATION_REFUSAL_STATUS[cause.reason],
                cause,
              }),
            ),
          SessionCredentialError: (cause) =>
            Effect.fail(
              new AuthError({
                message: "Failed to renew the session.",
                cause,
              }),
            ),
        }),
      );
      return {
        authenticated: true,
        role: rotated.role,
        sessionMethod: "bearer-session-token",
        expiresAt: DateTime.toUtc(rotated.expiresAt),
        sessionToken: rotated.token,
      } satisfies AuthBearerBootstrapResult;
    });

  const authenticateWebSocketUpgrade: ServerAuthShape["authenticateWebSocketUpgrade"] = (request) =>
    Effect.gen(function* () {
      if (
        !isAcceptedWebSocketOrigin({
          origin: request.headers.origin,
          host: request.headers.host,
          config,
        })
      ) {
        yield* Effect.logWarning("Rejected websocket upgrade from unexpected origin.", {
          origin: request.headers.origin ?? null,
          host: request.headers.host ?? null,
        });
        return yield* new AuthError({
          message: "WebSocket origin is not allowed.",
          status: 403,
        });
      }

      const requestUrl = HttpServerRequest.toURL(request);
      if (Option.isSome(requestUrl)) {
        const websocketToken = requestUrl.value.searchParams.get(WEBSOCKET_TOKEN_QUERY_PARAM);
        if (websocketToken && websocketToken.trim().length > 0) {
          return yield* sessions.verifyWebSocketToken(websocketToken).pipe(
            Effect.map(toAuthenticatedSession),
            Effect.mapError((cause) =>
              cause._tag === "SessionCredentialUnavailableError"
                ? toCredentialCheckUnavailable(cause)
                : toCredentialRejection(cause),
            ),
            Effect.flatMap(attachNodeLink),
          );
        }
      }

      return yield* new AuthError({
        message: "WebSocket token required.",
        status: 401,
      });
    });

  return {
    getDescriptor: () => Effect.succeed(descriptor),
    getSessionState,
    exchangeBootstrapCredential,
    exchangeBootstrapCredentialForBearerSession,
    issuePairingCredential,
    listPairingLinks,
    revokePairingLink,
    listClientSessions,
    revokeClientSession,
    revokeOtherClientSessions,
    authenticateHttpRequest: authenticateRequest,
    authenticateWebSocketUpgrade,
    issueWebSocketToken,
    rotateBearerSession,
    issueStartupPairingUrl,
  } satisfies ServerAuthShape;
});

export const ServerAuthLive = Layer.effect(ServerAuth, makeServerAuth).pipe(
  Layer.provideMerge(AuthControlPlaneLive),
  Layer.provideMerge(AuthCoreLive),
  Layer.provideMerge(ServerAuthPolicyLive),
);
