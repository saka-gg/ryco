import * as Schema from "effect/Schema";

import {
  ExecutionEnvironmentPlatformArch,
  ExecutionEnvironmentPlatformOs,
  rejectExcessProperties,
} from "./baseSchemas.ts";
import {
  NativeNodeClaimEnvironmentId,
  NativeNodeClaimFinishResponse,
  NativeNodeClaimPublicKey,
  NativeNodeClaimStartResponse,
} from "./hostedIdentity.ts";
import { HubNodePublicKeyFingerprint } from "./hubConnector.ts";

export const DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION = 1 as const;
export const DESKTOP_NATIVE_NODE_CLAIM_DESCRIPTOR_PATH =
  "/api/desktop/hub/native-node-claim/descriptor" as const;
export const DESKTOP_NATIVE_NODE_CLAIM_SIGN_PATH =
  "/api/desktop/hub/native-node-claim/sign" as const;
export const DESKTOP_NATIVE_NODE_CLAIM_COMMIT_PATH =
  "/api/desktop/hub/native-node-claim/commit" as const;
/**
 * Makes room for a claim, on the person's own sign-in only: `pending-enrollment`
 * cancels a device code that still waits for approval, `identity` forgets this
 * node's Hub identity (what leaving a Hub does), so the next descriptor is a new
 * node's.
 */
export const DESKTOP_NATIVE_NODE_CLAIM_RESET_PATH =
  "/api/desktop/hub/native-node-claim/reset" as const;
export const DESKTOP_NATIVE_NODE_CLAIM_MAX_BODY_BYTES = 16 * 1_024;
/**
 * Desktop main asks its own backend, over the same per-child local control
 * channel, whether other devices can reach this node through the Hub, to keep
 * the machine awake only while they can.
 */
export const DESKTOP_HUB_REACHABILITY_PATH = "/api/desktop/hub/reachability" as const;

export const DesktopNativeNodeClaimDescriptorResponse = rejectExcessProperties(
  Schema.Struct({
    protocolVersion: Schema.Literal(DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION),
    state: Schema.Literals(["prepared", "active"]),
    hubOrigin: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(2_048)),
    environmentId: NativeNodeClaimEnvironmentId,
    label: Schema.Trim.check(Schema.isNonEmpty(), Schema.isMaxLength(100)),
    platformOs: ExecutionEnvironmentPlatformOs,
    platformArch: ExecutionEnvironmentPlatformArch,
    clientVersion: Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(64)),
    algorithm: Schema.Literal("ed25519"),
    publicKey: NativeNodeClaimPublicKey,
    fingerprint: HubNodePublicKeyFingerprint,
  }),
);
export type DesktopNativeNodeClaimDescriptorResponse =
  typeof DesktopNativeNodeClaimDescriptorResponse.Type;

export const DesktopNativeNodeClaimSignRequest = rejectExcessProperties(
  Schema.Struct({ claim: NativeNodeClaimStartResponse }),
);
export type DesktopNativeNodeClaimSignRequest = typeof DesktopNativeNodeClaimSignRequest.Type;

export const DesktopNativeNodeClaimSignResponse = rejectExcessProperties(
  Schema.Struct({
    protocolVersion: Schema.Literal(DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION),
    signature: Schema.String.check(
      Schema.isMinLength(86),
      Schema.isMaxLength(86),
      Schema.isPattern(/^[A-Za-z0-9_-]{85}[AQgw]$/),
    ),
  }),
);
export type DesktopNativeNodeClaimSignResponse = typeof DesktopNativeNodeClaimSignResponse.Type;

export const DesktopNativeNodeClaimCommitRequest = rejectExcessProperties(
  Schema.Struct({
    claim: NativeNodeClaimStartResponse,
    result: NativeNodeClaimFinishResponse,
  }),
);
export type DesktopNativeNodeClaimCommitRequest = typeof DesktopNativeNodeClaimCommitRequest.Type;

export const DesktopNativeNodeClaimCommitResponse = rejectExcessProperties(
  Schema.Struct({
    protocolVersion: Schema.Literal(DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION),
    status: Schema.Literal("active"),
    result: NativeNodeClaimFinishResponse,
  }),
);
export type DesktopNativeNodeClaimCommitResponse = typeof DesktopNativeNodeClaimCommitResponse.Type;

export const DesktopNativeNodeClaimResetRequest = rejectExcessProperties(
  Schema.Struct({ what: Schema.Literals(["pending-enrollment", "identity"]) }),
);
export type DesktopNativeNodeClaimResetRequest = typeof DesktopNativeNodeClaimResetRequest.Type;

export const DesktopNativeNodeClaimResetResponse = rejectExcessProperties(
  Schema.Struct({
    protocolVersion: Schema.Literal(DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION),
    status: Schema.Literal("reset"),
  }),
);
export type DesktopNativeNodeClaimResetResponse = typeof DesktopNativeNodeClaimResetResponse.Type;

export const DesktopHubReachabilityResponse = rejectExcessProperties(
  Schema.Struct({
    protocolVersion: Schema.Literal(DESKTOP_NATIVE_NODE_CLAIM_PROTOCOL_VERSION),
    reachable: Schema.Boolean,
    /**
     * Whether the backend runs its connector at all. A standby launch can
     * resolve to off, which only a relaunch with an explicit enable changes.
     */
    connectorEnabled: Schema.Boolean,
  }),
);
export type DesktopHubReachabilityResponse = typeof DesktopHubReachabilityResponse.Type;

export const DesktopNativeNodeClaimErrorResponse = rejectExcessProperties(
  Schema.Struct({
    error: Schema.Literals([
      "native_node_claim_unavailable",
      "native_node_claim_rejected",
      "native_node_claim_conflict",
      "native_node_claim_expired",
    ]),
    /**
     * Why the backend cannot take part, where it knows: it was started without
     * its Hub connection, or its key store does not open.
     */
    detail: Schema.optional(Schema.Literals(["connection-off", "key-store"])),
  }),
);
export type DesktopNativeNodeClaimErrorResponse = typeof DesktopNativeNodeClaimErrorResponse.Type;
