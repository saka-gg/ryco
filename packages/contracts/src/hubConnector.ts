import * as Schema from "effect/Schema";

import {
  RELAY_AUTHORIZED_CHANNEL_MINOR,
  RELAY_MAX_CHANNELS,
  RELAY_MAX_QUEUED_BYTES,
  RELAY_PROTOCOL_MAJOR,
  RELAY_PROTOCOL_MINOR,
} from "./relay.ts";
import {
  ExecutionEnvironmentPlatformArch,
  ExecutionEnvironmentPlatformOs,
  IsoDateTime,
  NonNegativeInt,
} from "./baseSchemas.ts";

export const HubConnectorState = Schema.Literals([
  "disabled",
  "enrolling",
  "awaiting_approval",
  "connecting",
  "authenticating",
  "online",
  "degraded",
  "revoked",
  "version_incompatible",
  "stopping",
]);
export type HubConnectorState = typeof HubConnectorState.Type;

export const HubConnectorDegradedMode = Schema.Literals([
  "backing_off",
  "operator_action_required",
]);
export type HubConnectorDegradedMode = typeof HubConnectorDegradedMode.Type;

export const HUB_CONNECTOR_FAILURE_CODES = [
  "configuration_invalid",
  "identity_unavailable",
  "identity_store_unavailable",
  "identity_origin_mismatch",
  "enrollment_unavailable",
  "enrollment_expired",
  "network_unavailable",
  "tls_unavailable",
  "authentication_timeout",
  "authentication_failed",
  "connection_replaced",
  "server_draining",
  "rate_limited",
  "heartbeat_timeout",
  "slow_consumer",
  "protocol_invalid",
  "internal_error",
] as const;

export const HubConnectorFailureCode = Schema.Literals(HUB_CONNECTOR_FAILURE_CODES);
export type HubConnectorFailureCode = typeof HubConnectorFailureCode.Type;

const BoundedReconnectAttempt = NonNegativeInt.check(Schema.isLessThanOrEqualTo(1_000_000));
const BoundedProtocolVersion = NonNegativeInt.check(Schema.isLessThanOrEqualTo(65_535));
const BoundedChannelCount = NonNegativeInt.check(Schema.isLessThanOrEqualTo(RELAY_MAX_CHANNELS));
const BoundedQueuedBytes = NonNegativeInt.check(Schema.isLessThanOrEqualTo(RELAY_MAX_QUEUED_BYTES));

export const HubConnectorStatus = Schema.Struct({
  state: HubConnectorState,
  /** Turned off by the owner while this process runs: `POST /api/hub/resume` connects again. */
  paused: Schema.optional(Schema.Literal(true)),
  transitionedAt: IsoDateTime,
  degradedMode: Schema.optional(HubConnectorDegradedMode),
  failure: Schema.optional(HubConnectorFailureCode),
  reconnectAttempt: Schema.optional(BoundedReconnectAttempt),
  nextRetryAt: Schema.optional(IsoDateTime),
  protocolMajor: Schema.optional(BoundedProtocolVersion),
  protocolMinor: Schema.optional(BoundedProtocolVersion),
  activeChannels: BoundedChannelCount,
  queuedBytes: BoundedQueuedBytes,
}).check(
  Schema.makeFilter((status) => {
    if (status.paused === true && status.state !== "disabled") {
      return "a paused connector is disabled";
    }
    if (status.state === "degraded" && status.degradedMode === undefined) {
      return "degraded status requires degradedMode";
    }
    if (status.state !== "degraded" && status.degradedMode !== undefined) {
      return "degradedMode is allowed only for degraded status";
    }
    if (status.state === "online") {
      if (
        status.protocolMajor !== RELAY_PROTOCOL_MAJOR ||
        status.protocolMinor === undefined ||
        status.protocolMinor < RELAY_AUTHORIZED_CHANNEL_MINOR ||
        status.protocolMinor > RELAY_PROTOCOL_MINOR
      ) {
        return "online status requires the supported relay protocol";
      }
    } else if (status.protocolMajor !== undefined || status.protocolMinor !== undefined) {
      return "protocol is exposed only while online";
    }
    if (status.nextRetryAt !== undefined && status.degradedMode !== "backing_off") {
      return "nextRetryAt requires backing_off";
    }
    if (status.state !== "online" && status.activeChannels !== 0) {
      return "active channels require online status";
    }
  }),
);
export type HubConnectorStatus = typeof HubConnectorStatus.Type;

/**
 * Whether this node holds a Hub identity — a sibling of `HubConnectorStatus`,
 * deliberately not a field on it.
 *
 * The status schema is closed and carries a cross-field invariant over every
 * legal combination; a field with no invariant would weaken that. The two also
 * answer different questions: status reports `disabled` both for a node that was
 * never enrolled and for an enrolled node whose connector is switched off, so a
 * caller that must not offer to re-point an enrolled node cannot use it.
 *
 * `unknown` is the fail-safe value, reported when key custody cannot be read at
 * all (a locked or unavailable credential store). A caller must treat it like
 * `active` — refuse destructive or re-pointing actions — because the alternative
 * is offering to overwrite an identity that may well exist.
 *
 * Carries no origin and no node/key/environment identifier. An active identity
 * may include only its canonical public fingerprint so local recovery surfaces
 * can compare the same bounded value outside an enrollment ceremony.
 */
export const HubIdentitySummary = Schema.Struct({
  enrolled: Schema.Literals(["none", "pending", "active", "unknown"]),
  fingerprint: Schema.optional(
    Schema.String.check(Schema.isPattern(/^SHA256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/)),
  ),
}).check(
  Schema.makeFilter((summary) => {
    if (summary.fingerprint !== undefined && summary.enrolled !== "active") {
      return "fingerprint is exposed only for an active identity";
    }
  }),
);
export type HubIdentitySummary = typeof HubIdentitySummary.Type;

export const HubNodePublicKeyFingerprint = Schema.String.check(
  Schema.isPattern(/^SHA256:[A-Za-z0-9_-]{42}[AEIMQUYcgkosw048]$/),
);
export type HubNodePublicKeyFingerprint = typeof HubNodePublicKeyFingerprint.Type;

/**
 * The fields an approver compares, in the order the approval screen renders them.
 *
 * The node and the approval surface must show the same set: a reviewer holding
 * both screens is asked to compare every field, so a field present on one and
 * absent on the other silently narrows the check.
 */
export const HubEnrollmentCeremonyDetail = Schema.Struct({
  deviceCode: Schema.String.check(Schema.isPattern(/^[A-Z0-9-]{4,32}$/)),
  fingerprint: HubNodePublicKeyFingerprint,
  label: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(100)),
  platformOs: ExecutionEnvironmentPlatformOs,
  platformArch: ExecutionEnvironmentPlatformArch,
  clientVersion: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  algorithm: Schema.Literals(["ed25519"]),
  expiresAt: IsoDateTime,
  pollIntervalMs: NonNegativeInt.check(Schema.isBetween({ minimum: 1_000, maximum: 60_000 })),
});
export type HubEnrollmentCeremonyDetail = typeof HubEnrollmentCeremonyDetail.Type;

/**
 * An app on the local network that asks to add this node to its account
 * (`docs/adding-devices.md`). `name` is what the app says of itself; only `code`,
 * equal on both screens, tells that it is the person's own.
 */
export const HubNearbyRequest = Schema.Struct({
  id: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{22}$/)),
  name: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
  address: Schema.String.check(Schema.isMaxLength(45)),
  code: Schema.String.check(Schema.isPattern(/^[0-9]{6}$/)),
  /** `approving`: agreed to here, and waiting for the approval in the other app. */
  state: Schema.Literals(["asking", "adding", "approving", "added", "failed"]),
  expiresAt: IsoDateTime,
});
export type HubNearbyRequest = typeof HubNearbyRequest.Type;

export const HubNearbyState = Schema.Struct({
  /** `off`: the owner's setting; `added`: it has an account; `unavailable`: it has no Hub to join. */
  availability: Schema.Literals(["available", "off", "added", "unavailable"]),
  /** Whether it answers now when an app on the network looks for devices. */
  findable: Schema.Boolean,
  /** When it stops by itself; `null` when it stays findable until it is added. */
  until: Schema.NullOr(IsoDateTime),
  request: Schema.NullOr(HubNearbyRequest),
});
export type HubNearbyState = typeof HubNearbyState.Type;

export const HubNearbyAction = Schema.Union([
  Schema.Struct({ action: Schema.Literals(["open", "close"]) }),
  Schema.Struct({
    action: Schema.Literal("answer"),
    requestId: Schema.String.check(Schema.isMaxLength(64)),
    accept: Schema.Boolean,
  }),
]);
export type HubNearbyAction = typeof HubNearbyAction.Type;

export const HubEnrollmentStartResult = Schema.Struct({
  status: HubConnectorStatus,
  ...HubEnrollmentCeremonyDetail.fields,
});
export type HubEnrollmentStartResult = typeof HubEnrollmentStartResult.Type;
