import type {
  AuthBearerBootstrapResult,
  AuthBootstrapResult,
  AuthClientMetadata,
  AuthClientSession,
  AuthCreatePairingCredentialInput,
  AuthPairingLink,
  AuthPairingCredentialResult,
  AuthSessionId,
  AuthSessionState,
  ServerAuthDescriptor,
  ServerAuthSessionMethod,
  AuthWebSocketTokenResult,
} from "@ryco/contracts";
import { Data, DateTime, Context } from "effect";
import type { Effect } from "effect";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";
import type { EnvironmentId } from "@ryco/contracts";
import type { NodeLinkId, NodeLinkRole } from "@ryco/contracts/node-links";
import type { AuthAccessLink } from "../../persistence/Services/AuthAccessLink.ts";
import type { SessionRole } from "./SessionCredentialService.ts";

export interface AuthenticatedSession {
  readonly sessionId: AuthSessionId;
  /** The pairing (rotation chain) the session belongs to: its first session's id. */
  readonly chainId: AuthSessionId;
  readonly subject: string;
  readonly method: ServerAuthSessionMethod;
  readonly role: SessionRole;
  readonly expiresAt?: DateTime.DateTime;
  /** A Hub-linked session's device and role ceiling; see `directRpcPrincipal`. */
  readonly link?: AuthAccessLink;
  /**
   * A session another node holds over a link (`docs/linked-nodes.md`): the role the link grants
   * here, read from the inbound link on every authentication, so removing the link ends it.
   */
  readonly nodeLink?: AuthenticatedNodeLink;
}

export interface AuthenticatedNodeLink {
  readonly linkId: NodeLinkId;
  readonly role: NodeLinkRole;
  readonly peerEnvironmentId: EnvironmentId;
  readonly peerLabel: string;
}

export class AuthError extends Data.TaggedError("AuthError")<{
  readonly message: string;
  /** `503`: the credential could not be checked right now; retrying may succeed. */
  readonly status?: 400 | 401 | 403 | 409 | 500 | 503;
  readonly cause?: unknown;
}> {}

export interface ServerAuthShape {
  readonly getDescriptor: () => Effect.Effect<ServerAuthDescriptor>;
  /**
   * The request's session, or `authenticated: false` for a missing or rejected
   * credential. Fails only when the credential could not be checked at all.
   */
  readonly getSessionState: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<AuthSessionState, AuthError>;
  readonly exchangeBootstrapCredential: (
    credential: string,
    requestMetadata: AuthClientMetadata,
  ) => Effect.Effect<
    {
      readonly response: AuthBootstrapResult;
      readonly sessionToken: string;
    },
    AuthError
  >;
  readonly exchangeBootstrapCredentialForBearerSession: (
    credential: string,
    requestMetadata: AuthClientMetadata,
  ) => Effect.Effect<AuthBearerBootstrapResult, AuthError>;
  readonly issuePairingCredential: (
    input?: AuthCreatePairingCredentialInput & {
      readonly role?: SessionRole;
    },
  ) => Effect.Effect<AuthPairingCredentialResult, AuthError>;
  readonly listPairingLinks: () => Effect.Effect<ReadonlyArray<AuthPairingLink>, AuthError>;
  readonly revokePairingLink: (id: string) => Effect.Effect<boolean, AuthError>;
  readonly listClientSessions: (
    currentSessionId: AuthSessionId,
  ) => Effect.Effect<ReadonlyArray<AuthClientSession>, AuthError>;
  readonly revokeClientSession: (
    currentSessionId: AuthSessionId,
    targetSessionId: AuthSessionId,
  ) => Effect.Effect<boolean, AuthError>;
  readonly revokeOtherClientSessions: (
    currentSessionId: AuthSessionId,
  ) => Effect.Effect<number, AuthError>;
  readonly authenticateHttpRequest: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<AuthenticatedSession, AuthError>;
  readonly authenticateWebSocketUpgrade: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<AuthenticatedSession, AuthError>;
  readonly issueWebSocketToken: (
    session: AuthenticatedSession,
  ) => Effect.Effect<AuthWebSocketTokenResult, AuthError>;
  /**
   * Renews the request's bearer session by rotation. Direct transport only: it
   * reads the `Authorization` bearer, never a cookie, and no relay path reaches
   * this node's HTTP auth routes.
   */
  readonly rotateBearerSession: (
    request: HttpServerRequest.HttpServerRequest,
  ) => Effect.Effect<AuthBearerBootstrapResult, AuthError>;
  readonly issueStartupPairingUrl: (baseUrl: string) => Effect.Effect<string, AuthError>;
}

export class ServerAuth extends Context.Service<ServerAuth, ServerAuthShape>()(
  "ryco/auth/Services/ServerAuth",
) {}
