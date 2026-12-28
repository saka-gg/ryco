import {
  DESKTOP_NATIVE_NODE_CLAIM_MAX_BODY_BYTES,
  DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION,
  DesktopNativeNodeClaimCommitRequest,
  type DesktopNativeNodeClaimErrorResponse,
  DesktopNativeNodeClaimResetRequest,
  DesktopNativeNodeClaimSignRequest,
} from "@ryco/contracts/desktop-native-node-claim";
import { Data, Effect } from "effect";
import { HttpServerRequest, HttpServerResponse } from "effect/http";

import { ServerConfig, type ServerConfigShape } from "../config.ts";
import { ServerEnvironment } from "../environment/Services/ServerEnvironment.ts";
import {
  NodeNativeClaimError,
  type NodeNativeClaimErrorCode,
  type NodeNativeClaimErrorDetail,
} from "../hubIdentity/NodeNativeClaimError.ts";
import {
  DESKTOP_LOCAL_NO_STORE_HEADERS,
  DesktopLocalControlRefused,
  requireBoundedDesktopJsonBody,
  requireDesktopLocalControl,
} from "./localIntroductionHttp.ts";
import { resolveHubEnrollmentLabel } from "./HubEnrollmentLabel.ts";
import { awaitHubConnector, type HubConnectorServiceShape } from "./HubConnectorService.ts";

class NativeClaimOperationFailed extends Data.TaggedError("NativeClaimOperationFailed")<{
  readonly cause: unknown;
  /** The connector could not open its key store, which is why nothing here works. */
  readonly keyStore?: boolean;
}> {}

/** A failed identity operation, with whether the key store is what failed. */
const operationFailed = (connector: HubConnectorServiceShape) => (cause: unknown) =>
  new NativeClaimOperationFailed({
    cause,
    keyStore: connector.status().failure === "identity_store_unavailable",
  });

function activeHubConfig(
  config: ServerConfigShape,
): Effect.Effect<
  { readonly origin: string; readonly nodeName: string | undefined },
  NodeNativeClaimError
> {
  const hub = config.hubConnector;
  if (hub?.enabled !== true || hub.origin === undefined || hub.configurationIssue !== undefined) {
    // Started without its Hub connection: only a restart with it turned on changes that.
    return Effect.fail(
      new NodeNativeClaimError(
        "native_node_claim_unavailable",
        hub?.enabled !== true ? "connection-off" : undefined,
      ),
    );
  }
  return Effect.succeed({ origin: hub.origin, nodeName: hub.nodeName });
}

function errorStatus(code: NodeNativeClaimErrorCode): number {
  switch (code) {
    case "native_node_claim_rejected":
      return 400;
    case "native_node_claim_conflict":
    case "native_node_claim_expired":
      return 409;
    case "native_node_claim_unavailable":
      return 503;
  }
}

function errorResponse(
  code: NodeNativeClaimErrorCode,
  status = errorStatus(code),
  detail?: NodeNativeClaimErrorDetail,
) {
  const body: DesktopNativeNodeClaimErrorResponse = {
    error: code,
    ...(detail === undefined ? {} : { detail }),
  };
  return HttpServerResponse.jsonUnsafe(body, {
    status,
    headers: DESKTOP_LOCAL_NO_STORE_HEADERS,
  });
}

const handleFailure = (error: unknown) => {
  if (error instanceof DesktopLocalControlRefused) {
    return Effect.succeed(
      errorResponse(
        error.reason === "authentication"
          ? "native_node_claim_unavailable"
          : "native_node_claim_rejected",
        error.reason === "authentication" ? 404 : 400,
      ),
    );
  }
  const cause = error instanceof NativeClaimOperationFailed ? error.cause : error;
  if (cause instanceof NodeNativeClaimError) {
    return Effect.succeed(errorResponse(cause.code, undefined, cause.detail));
  }
  return Effect.succeed(
    errorResponse(
      "native_node_claim_unavailable",
      undefined,
      error instanceof NativeClaimOperationFailed && error.keyStore === true
        ? "key-store"
        : undefined,
    ),
  );
};

export const handleNativeNodeClaimDescriptor = Effect.gen(function* () {
  yield* requireDesktopLocalControl;
  const config = yield* ServerConfig;
  const hub = yield* activeHubConfig(config);
  const environment = yield* ServerEnvironment;
  const environmentDescriptor = yield* environment.getDescriptor;
  const connector = yield* awaitHubConnector;
  const descriptor = yield* Effect.tryPromise({
    try: () => connector.nativeNodeClaim.prepare(hub.origin),
    catch: operationFailed(connector),
  });
  const label = resolveHubEnrollmentLabel({
    configuredNodeName: hub.nodeName,
    machineLabel: environmentDescriptor.label,
    environmentId: descriptor.environmentId,
  });
  return HttpServerResponse.jsonUnsafe(
    {
      protocolVersion: DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION,
      state: descriptor.state,
      hubOrigin: descriptor.hubOrigin,
      environmentId: descriptor.environmentId,
      label,
      platformOs: environmentDescriptor.platform.os,
      platformArch: environmentDescriptor.platform.arch,
      clientVersion: environmentDescriptor.serverVersion,
      algorithm: descriptor.algorithm,
      publicKey: Buffer.from(descriptor.publicKey).toString("base64url"),
      fingerprint: `SHA256:${Buffer.from(descriptor.fingerprint).toString("base64url")}`,
    },
    { status: 200, headers: DESKTOP_LOCAL_NO_STORE_HEADERS },
  );
}).pipe(Effect.catch(handleFailure));

export const handleNativeNodeClaimSign = Effect.gen(function* () {
  yield* requireDesktopLocalControl;
  yield* requireBoundedDesktopJsonBody(DESKTOP_NATIVE_NODE_CLAIM_MAX_BODY_BYTES);
  const body = yield* HttpServerRequest.schemaBodyJson(DesktopNativeNodeClaimSignRequest).pipe(
    Effect.mapError(() => new DesktopLocalControlRefused({ reason: "body" })),
  );
  const hub = yield* activeHubConfig(yield* ServerConfig);
  const connector = yield* awaitHubConnector;
  const signature = yield* Effect.tryPromise({
    try: () =>
      connector.nativeNodeClaim.sign({
        hubOrigin: hub.origin,
        claim: body.claim,
      }),
    catch: operationFailed(connector),
  });
  return HttpServerResponse.jsonUnsafe(
    {
      protocolVersion: DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION,
      signature: Buffer.from(signature).toString("base64url"),
    },
    { status: 200, headers: DESKTOP_LOCAL_NO_STORE_HEADERS },
  );
}).pipe(Effect.catch(handleFailure));

export const handleNativeNodeClaimCommit = Effect.gen(function* () {
  yield* requireDesktopLocalControl;
  yield* requireBoundedDesktopJsonBody(DESKTOP_NATIVE_NODE_CLAIM_MAX_BODY_BYTES);
  const body = yield* HttpServerRequest.schemaBodyJson(DesktopNativeNodeClaimCommitRequest).pipe(
    Effect.mapError(() => new DesktopLocalControlRefused({ reason: "body" })),
  );
  const config = yield* ServerConfig;
  const hub = yield* activeHubConfig(config);
  const environment = yield* ServerEnvironment;
  const environmentDescriptor = yield* environment.getDescriptor;
  const expectedLabel = resolveHubEnrollmentLabel({
    configuredNodeName: hub.nodeName,
    machineLabel: environmentDescriptor.label,
    environmentId: body.claim.environmentId,
  });
  const connector = yield* awaitHubConnector;
  yield* Effect.tryPromise({
    try: () =>
      connector.nativeNodeClaim.commit({
        hubOrigin: hub.origin,
        expectedLabel,
        claim: body.claim,
        result: body.result,
      }),
    catch: operationFailed(connector),
  });
  // The connector may already be parked in `enrolling` from startup. The
  // native claim committed an active identity out-of-band, so wake that same
  // state machine instead of waiting for an app restart or a user retry.
  //
  // The durable commit above is the transaction this endpoint acknowledges.
  // A concurrent relay teardown or reconnect can make this opportunistic wake
  // fail even though the identity is active. Do not turn that committed state
  // into a 503: the Desktop would retry the already-finished claim forever and
  // never continue to its local trusted introduction. The connector owns its
  // own bounded reconnect lifecycle, so a failed wake is safe to leave there.
  yield* Effect.promise(() => connector.resume().catch(() => undefined));
  return HttpServerResponse.jsonUnsafe(
    {
      protocolVersion: DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION,
      status: "active",
      result: body.result,
    },
    { status: 200, headers: DESKTOP_LOCAL_NO_STORE_HEADERS },
  );
}).pipe(Effect.catch(handleFailure));

/**
 * Makes room for a claim, for the person's own sign-in (`automaticNodeClaim.ts`).
 *
 * A device code that still waits for approval is cancelled: signing in is the
 * newer wish. Forgetting the identity is what leaving a Hub does, with a new
 * environment id: the Hub said that this one's node was removed, or that the id
 * belongs to another computer, so nothing that works is given up.
 */
export const handleNativeNodeClaimReset = Effect.gen(function* () {
  yield* requireDesktopLocalControl;
  yield* requireBoundedDesktopJsonBody(DESKTOP_NATIVE_NODE_CLAIM_MAX_BODY_BYTES);
  const body = yield* HttpServerRequest.schemaBodyJson(DesktopNativeNodeClaimResetRequest).pipe(
    Effect.mapError(() => new DesktopLocalControlRefused({ reason: "body" })),
  );
  yield* activeHubConfig(yield* ServerConfig);
  const connector = yield* awaitHubConnector;
  yield* Effect.tryPromise({
    try: async () => {
      if (body.what === "identity") {
        await connector.leave();
      } else if (connector.status().state === "awaiting_approval") {
        await connector.cancelEnrollment();
      } else {
        // Nothing waits: what is in the way is not a device code.
        throw new NodeNativeClaimError("native_node_claim_conflict");
      }
    },
    catch: operationFailed(connector),
  });
  return HttpServerResponse.jsonUnsafe(
    { protocolVersion: DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION, status: "reset" },
    { status: 200, headers: DESKTOP_LOCAL_NO_STORE_HEADERS },
  );
}).pipe(Effect.catch(handleFailure));
