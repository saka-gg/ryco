import * as Crypto from "node:crypto";

import type { HostedHubApi } from "@ryco/client-runtime/authorization";
import type { DesktopComputerJoinProblem } from "@ryco/contracts";
import type {
  NativeNodeClaimFinishResponse,
  NativeNodeClaimRejectionReason,
  NativeNodeClaimStartResponse,
} from "@ryco/contracts/hosted-identity";

import { DesktopHubControlError, type DesktopHubControlClient } from "./desktopHubControl.ts";

export type DesktopAutomaticNodeClaimErrorCode =
  | "authentication_required"
  | "claim_unavailable"
  | "claim_conflict";

/** What the claim can do about a failure before it gives up; see `DesktopHubControlClient.resetNodeClaim`. */
export type DesktopNodeClaimRemedy = "pending-enrollment" | "identity";

export class DesktopAutomaticNodeClaimError extends Error {
  readonly code: DesktopAutomaticNodeClaimErrorCode;
  /**
   * What to tell the person. `null` for a claim that was never tried (a
   * background resume that leaves the computer to the person's own sign-in).
   */
  readonly problem: DesktopComputerJoinProblem | null;
  /** The Hub's own reason for a refusal, when it gave one. */
  readonly hubReason: NativeNodeClaimRejectionReason | null;
  /** The step that makes room for another try, on the person's own sign-in. */
  readonly remedy: DesktopNodeClaimRemedy | null;

  constructor(
    code: DesktopAutomaticNodeClaimErrorCode,
    detail: {
      readonly problem?: DesktopComputerJoinProblem;
      readonly hubReason?: NativeNodeClaimRejectionReason | null;
      readonly remedy?: DesktopNodeClaimRemedy;
    } = {},
  ) {
    super("Automatic Desktop node claim failed.");
    this.name = "DesktopAutomaticNodeClaimError";
    this.code = code;
    this.problem = detail.problem ?? null;
    this.hubReason = detail.hubReason ?? null;
    this.remedy = detail.remedy ?? null;
  }
}

function fail(
  code: DesktopAutomaticNodeClaimErrorCode,
  detail?: ConstructorParameters<typeof DesktopAutomaticNodeClaimError>[1],
): never {
  throw new DesktopAutomaticNodeClaimError(code, detail);
}

/** This computer's own backend did not do its part. */
function localFailure(cause: unknown): never {
  // A conflict is an identity that is in the way: a device code that still
  // waits for approval, or a node of another Hub.
  if (cause instanceof DesktopHubControlError && cause.code === "native_node_claim_conflict") {
    return fail("claim_conflict", { problem: "other-setup", remedy: "pending-enrollment" });
  }
  return fail("claim_unavailable", {
    problem: (cause instanceof DesktopHubControlError ? cause.detail : undefined) ?? "not-ready",
  });
}

/** A later step on this computer failed: nothing is in the way that a remedy clears. */
function notReady(cause: unknown): never {
  return fail("claim_unavailable", {
    problem: (cause instanceof DesktopHubControlError ? cause.detail : undefined) ?? "not-ready",
  });
}

/** The Hub did not take the claim. Only what it said by a known code counts as a refusal. */
function hubFailure(cause: unknown): never {
  const error = cause as {
    readonly code?: unknown;
    readonly status?: unknown;
    readonly nodeClaimReason?: unknown;
  } | null;
  const reason =
    error?.nodeClaimReason === "environment_taken" || error?.nodeClaimReason === "node_removed"
      ? error.nodeClaimReason
      : null;
  if (reason !== null) {
    return fail("claim_unavailable", {
      problem: reason === "environment_taken" ? "environment-taken" : "removed",
      hubReason: reason,
      remedy: "identity",
    });
  }
  // Asked to wait, or cut short: the Hub did not say no.
  const refused =
    typeof error?.status === "number" &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 408 &&
    error.status !== 429;
  return fail("claim_unavailable", { problem: refused ? "refused" : "unreachable" });
}

export interface DesktopAutomaticNodeClaimResult {
  readonly claim: NativeNodeClaimStartResponse;
  readonly result: NativeNodeClaimFinishResponse;
}

/**
 * Claim the exact backend child through the authenticated Hub-native session.
 * A failure says what to tell the person (`problem`) and, where the computer
 * can make room for another try itself, how (`remedy`).
 */
export async function runDesktopAutomaticNodeClaim(input: {
  readonly api: HostedHubApi;
  readonly control: DesktopHubControlClient;
  readonly installationId: string;
  readonly expectedHubOrigin: string;
  readonly expectedAccountId: string;
  readonly randomIdempotencyKey?: () => string;
  readonly signal?: AbortSignal;
}): Promise<DesktopAutomaticNodeClaimResult> {
  if (!input.api.hasSessionMaterial) return fail("authentication_required", { problem: "refused" });
  const descriptor = await input.control.nodeClaimDescriptor().catch(localFailure);
  if (descriptor.hubOrigin !== input.expectedHubOrigin) {
    return fail("claim_conflict", { problem: "other-setup" });
  }

  let claim: NativeNodeClaimStartResponse;
  try {
    claim = await input.api.startNativeNodeClaim(
      {
        installationId: input.installationId as never,
        node: {
          environmentId: descriptor.environmentId,
          label: descriptor.label,
          platformOs: descriptor.platformOs,
          platformArch: descriptor.platformArch,
          clientVersion: descriptor.clientVersion,
          algorithm: descriptor.algorithm,
          publicKey: descriptor.publicKey,
          fingerprint: descriptor.fingerprint,
        },
      },
      input.signal,
    );
  } catch (cause) {
    return hubFailure(cause);
  }
  if (
    claim.installationId !== input.installationId ||
    claim.accountId !== input.expectedAccountId ||
    claim.environmentId !== descriptor.environmentId ||
    claim.nodeFingerprint !== descriptor.fingerprint
  ) {
    return fail("claim_conflict", { problem: "refused" });
  }

  const signed = await input.control.signNodeClaim({ claim }).catch(notReady);
  let result: NativeNodeClaimFinishResponse;
  try {
    result = await input.api.finishNativeNodeClaim(
      {
        claimId: claim.claimId,
        challenge: claim.challenge,
        signature: signed.signature,
        idempotencyKey: (
          input.randomIdempotencyKey ?? (() => Crypto.randomBytes(32).toString("base64url"))
        )() as never,
      },
      input.signal,
    );
  } catch (cause) {
    return hubFailure(cause);
  }
  if (
    result.node.environmentId !== descriptor.environmentId ||
    (result.node.label !== descriptor.label &&
      !(descriptor.state === "active" && result.disposition === "reconnected")) ||
    result.node.fingerprint !== descriptor.fingerprint ||
    result.node.effectiveRole !== "owner"
  ) {
    return fail("claim_conflict", { problem: "refused" });
  }
  const committed = await input.control.commitNodeClaim({ claim, result }).catch(notReady);
  if (committed.status !== "active" || committed.result !== result) {
    // The strict child response contains the same JSON value, not object identity.
    if (JSON.stringify(committed.result) !== JSON.stringify(result)) {
      return fail("claim_conflict", { problem: "refused" });
    }
  }
  return { claim, result };
}
