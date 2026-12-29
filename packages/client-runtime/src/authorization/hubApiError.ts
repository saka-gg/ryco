/**
 * What the Hub client says when a request fails. Beside `api.ts` rather than in
 * it, so a surface that only reads the error (the desktop app's window, whose
 * Hub requests run in main) does not load the client.
 */

import type { NativeNodeClaimRejectionReason } from "@ryco/contracts/hosted-identity";

/**
 * Which account operation a request belongs to.
 *
 * The Hub's error body is **only** `{ error: <code> }` — the precise reason is
 * recorded in its audit log and never put on the wire. So a bare `forbidden` or
 * `conflict` is not self-describing, and the only thing that makes it
 * actionable is knowing which route produced it. Each of these intents narrows a
 * generic code to exactly one meaning on that route; the narrowing is read off
 * the Hub's error paths, not guessed.
 */
export type HostedAccountIntent =
  | "set-password"
  | "remove-password"
  | "begin-totp-enrollment"
  | "confirm-totp-enrollment"
  | "revoke-totp"
  | "request-email-verification"
  | "confirm-email-verification"
  | "cancel-email-verification"
  | "revoke-passkey"
  | "add-passkey"
  | "regenerate-recovery-codes"
  | "connect-external-identity"
  | "disconnect-external-identity"
  | "delete-account";

/**
 * The operations where a `403` is *most likely* the fallback-session step-up
 * gate — and where nothing else on the route is known to raise one.
 *
 * On these routes the step-up gate is the only `forbidden` this client can
 * account for: a session minted from a password, recovery code, or email link
 * that did not present a valid current TOTP code where TOTP is enrolled. The
 * owner-role check that also raises `forbidden` guards the admin routes, not
 * these.
 *
 * **This remains an inference.** See {@link narrowCode}.
 */
const STEP_UP_INTENTS: ReadonlySet<HostedAccountIntent> = new Set([
  "set-password",
  "remove-password",
  "revoke-totp",
  "request-email-verification",
  "add-passkey",
  "regenerate-recovery-codes",
  "connect-external-identity",
  "disconnect-external-identity",
  "delete-account",
]);

/** The operations where a `403` is most likely "this needs a passkey session". */
const PASSKEY_SESSION_INTENTS: ReadonlySet<HostedAccountIntent> = new Set([
  "begin-totp-enrollment",
  "confirm-totp-enrollment",
]);

/** A step-up is required but was not satisfied. Distinguishable, and actionable. */
export const STEP_UP_REQUIRED_CODE = "step_up_required";

/** The action requires a passkey-authenticated session, not a fallback one. */
export const PASSKEY_SESSION_REQUIRED_CODE = "passkey_session_required";

/**
 * The narrowed code, and whether narrowing actually happened.
 *
 * `wire` is always what the Hub sent, verbatim (bounded by
 * {@link ERROR_CODE_PATTERN}). `code` is what a surface should act on. They
 * differ only when `inferred` is `true`.
 */
interface NarrowedCode {
  readonly code: string;
  readonly wire: string;
  readonly inferred: boolean;
}

/**
 * Narrow a wire code to what it most likely means on the route that produced it.
 *
 * **This is an inference, not a contract, and a caller must not treat the
 * narrowed code as authoritative.**
 *
 * The Hub's error body is only `{ error: <code> }`. It does have a precise
 * reason for each refusal, but that reason is recorded in its audit log and is
 * deliberately never put on the wire, so `step_up_required` and
 * `passkey_session_required` are codes this client *synthesises* — the Hub
 * never sends either. Without the narrowing a user who simply needs to type a
 * TOTP code is told "You are not authorized to perform this action.", which is
 * useless, so the narrowing earns its place. But it is a guess about which of
 * several possible `forbidden` producers applied, and today it is only correct
 * because these routes happen to have exactly one:
 *
 * - a role or lockout check added to any of these routes later,
 * - an operator disabling an account mid-session,
 * - a reverse proxy, WAF, or gateway answering `403 {"error":"forbidden"}`,
 *
 * would each render a TOTP prompt that can never succeed while the real cause
 * is never surfaced. So the narrowing is deliberately *reported* rather than
 * hidden: {@link HostedHubApiError.wireCode} keeps the code the Hub actually
 * sent and {@link HostedHubApiError.inferred} marks the substitution, and both
 * ride the account-action outcome. A surface that renders a step-up prompt off
 * an inferred code must leave the user a way out (dismiss, retry, sign out) and
 * must not loop on a repeated refusal.
 *
 * It is also applied no more widely than the gate it models: narrowing is
 * suppressed on request legs where the Hub has no step-up gate at all — the
 * add-passkey *options* leg, where a `forbidden` cannot be a step-up and
 * calling it one would be pure fabrication.
 *
 * Returns the code unchanged when there is nothing to narrow.
 */
export function narrowCode(
  code: string,
  intent: HostedAccountIntent | undefined,
  narrowing: boolean,
): NarrowedCode {
  const unchanged: NarrowedCode = { code, wire: code, inferred: false };
  if (!narrowing || code !== "forbidden" || intent === undefined) return unchanged;
  if (STEP_UP_INTENTS.has(intent)) {
    return { code: STEP_UP_REQUIRED_CODE, wire: code, inferred: true };
  }
  if (PASSKEY_SESSION_INTENTS.has(intent)) {
    return { code: PASSKEY_SESSION_REQUIRED_CODE, wire: code, inferred: true };
  }
  return unchanged;
}

export class HostedHubApiError extends Error {
  readonly code: string;
  readonly status: number;
  readonly retryAfterMs: number | undefined;
  /** The account operation this error came from, when it had one. */
  readonly intent: HostedAccountIntent | undefined;
  /**
   * The code exactly as the Hub sent it, before any route narrowing. Equal to
   * {@link code} unless {@link inferred} is `true`.
   */
  readonly wireCode: string;
  /**
   * `true` when {@link code} was synthesised client-side by {@link narrowCode}
   * rather than received. A security branch may act on an inferred code, but it
   * must not present it as the Hub's own answer, and it must stay escapable —
   * see {@link narrowCode}.
   */
  readonly inferred: boolean;
  /** A bounded client-known cause; never populated from provider or server detail. */
  readonly reason: HostedHubFailureReason | null;
  /** Why the Hub refused a node claim, when it said (`NativeNodeClaimRejectionReason`). */
  readonly nodeClaimReason: NativeNodeClaimRejectionReason | null;

  constructor(
    code: string,
    status: number,
    retryAfterMs?: number,
    intent?: HostedAccountIntent,
    wireCode?: string,
    reason?: HostedHubFailureReason,
    nodeClaimReason?: NativeNodeClaimRejectionReason,
  ) {
    super(reason ? hostedHubFailureExplanation(reason).message : messageForCode(code, intent));
    this.name = "HostedHubApiError";
    this.code = code;
    this.status = status;
    this.retryAfterMs = retryAfterMs;
    this.intent = intent;
    this.wireCode = wireCode ?? code;
    this.inferred = wireCode !== undefined && wireCode !== code;
    this.reason = reason ?? null;
    this.nodeClaimReason = nodeClaimReason ?? null;
  }
}

export type HostedHubFailureReason =
  | "missing-signer"
  | "missing-token"
  | "proof-signing-failed"
  | "token-invalidated"
  | "request-timeout"
  | "transport-unavailable";

export type HostedHubFailureRecovery = "retry" | "sign-in" | "restart-app";

export interface HostedHubFailureExplanation {
  readonly reason: HostedHubFailureReason;
  readonly title: string;
  readonly message: string;
  readonly recovery: HostedHubFailureRecovery;
}

const HOSTED_HUB_FAILURE_EXPLANATIONS: Readonly<
  Record<HostedHubFailureReason, HostedHubFailureExplanation>
> = {
  "missing-signer": {
    reason: "missing-signer",
    title: "Secure session unavailable",
    message:
      "Secure session signing is unavailable on this device. Restart the app, then try again.",
    recovery: "restart-app",
  },
  "missing-token": {
    reason: "missing-token",
    title: "Sign in again",
    message: "This device no longer has its secure Hub session. Sign in again to continue.",
    recovery: "sign-in",
  },
  "proof-signing-failed": {
    reason: "proof-signing-failed",
    title: "Secure session could not be verified",
    message:
      "This device could not verify its secure Hub session. Unlock the device and try again; if it continues, sign in again.",
    recovery: "retry",
  },
  "token-invalidated": {
    reason: "token-invalidated",
    title: "Session no longer valid",
    message: "Your secure Hub session is no longer valid. Sign in again to continue.",
    recovery: "sign-in",
  },
  "request-timeout": {
    reason: "request-timeout",
    title: "Hub did not respond",
    message: "The Hub did not respond in time. Check your connection and try again.",
    recovery: "retry",
  },
  "transport-unavailable": {
    reason: "transport-unavailable",
    title: "Hub could not be reached",
    message: "Ryco could not reach the Hub. Check your connection and try again.",
    recovery: "retry",
  },
};

export function hostedHubFailureExplanation(
  reason: HostedHubFailureReason,
): HostedHubFailureExplanation {
  return HOSTED_HUB_FAILURE_EXPLANATIONS[reason];
}

/**
 * Route-scoped messages for the codes whose generic text would be actively
 * misleading. Each mapping corresponds to exactly one Hub error path on that
 * route, so none of these is a guess about which of several causes applied.
 */
function intentMessage(code: string, intent: HostedAccountIntent): string | null {
  if (code === "conflict") {
    switch (intent) {
      case "set-password":
        return "That password has appeared in a known breach. Choose a different one.";
      case "revoke-passkey":
        return "That is the only passkey left on this account. Add another before removing it.";
      case "begin-totp-enrollment":
        return "Two-factor authentication is already set up on this account.";
      case "confirm-totp-enrollment":
        return "This setup is no longer in progress. Start again.";
      case "request-email-verification":
      case "confirm-email-verification":
        return "That email address is already in use.";
      case "disconnect-external-identity":
        return "GitHub is the only sign-in method on this account. Add another before disconnecting it.";
      default:
        return null;
    }
  }
  if (code === "authentication_failed" && intent === "confirm-totp-enrollment") {
    // The generic text names a passkey; this route only ever rejects a code.
    return "That code is not correct. Check your authenticator app and try again.";
  }
  if (
    code === "authentication_failed" &&
    (intent === "connect-external-identity" || intent === "disconnect-external-identity")
  ) {
    return "That code is not correct. Check your authenticator app and try again.";
  }
  if (code === "not_found" && intent === "revoke-passkey") {
    return "That passkey is no longer on this account.";
  }
  if (intent === "confirm-email-verification") {
    // The Hub answers a wrong code with `invalid_request` and a verification
    // that is no longer outstanding (expired, or dropped after too many wrong
    // codes) with `not_found`; `rate_limited` is the route's request budget.
    switch (code) {
      case "invalid_request":
        return "That code is not right. Check the newest email and try again.";
      case "not_found":
        return "That code expired. Send a new one.";
      case "rate_limited":
        return "Too many attempts. Send a new code.";
      default:
        return null;
    }
  }
  return null;
}

function messageForCode(code: string, intent?: HostedAccountIntent): string {
  const scoped = intent === undefined ? null : intentMessage(code, intent);
  if (scoped !== null) return scoped;
  switch (code) {
    case STEP_UP_REQUIRED_CODE:
      return "Enter a current code from your authenticator app to confirm this change.";
    case PASSKEY_SESSION_REQUIRED_CODE:
      return "Sign in with a passkey on this device to change two-factor settings.";
    case "invalid_credential_id":
      return "That passkey could not be identified.";
    case "external_provider_unavailable":
      return "GitHub sign-in is temporarily unavailable.";
    case "external_authorization_cancelled":
      return "GitHub authorization was cancelled.";
    case "external_authorization_expired":
      return "GitHub authorization expired. Try again.";
    case "external_authorization_rejected":
      return "GitHub could not authorize this request.";
    case "external_identity_already_linked":
      return "That GitHub account is already connected.";
    case "external_identity_email_conflict":
      return "Sign in another way, then connect GitHub from account settings.";
    case "external_identity_verified_email_required":
      return "GitHub must have a verified primary email to create an account.";
    case "signup_disabled":
      return "New account signup is currently closed.";
    case "username_unavailable":
      return "That username is unavailable.";
    case "last_primary_credential":
      return "Add another sign-in method before disconnecting GitHub.";
    case "native_authorization_unavailable":
      return "Secure browser authorization is unavailable on this device.";
    case "timeout":
      return "The request took too long. Check your connection and try again.";
    case "authentication_failed":
      return "The passkey could not be verified.";
    case "registration_unavailable":
      return "The invitation or registration challenge is unavailable or expired.";
    case "session_invalid":
    case "unauthorized":
      return "Your Hub session has expired.";
    case "csrf_rejected":
      return "The request could not be verified. Refresh and try again.";
    case "forbidden":
    case "authorization_failed":
      return "You are not authorized to perform this action.";
    case "not_found":
      return "The requested item is no longer available.";
    case "conflict":
    case "ticket_consumed":
      return "The request has already been used.";
    case "rate_limited":
    case "node_rate_limited":
      return "Too many attempts. Wait briefly and try again.";
    case "enrollment_unavailable":
      return "The node enrollment is unavailable or expired.";
    case "node_offline":
      return "The selected node is offline.";
    case "server_draining":
      return "Hub is temporarily draining relay connections.";
    case "unsupported_version":
      return "The selected node or Hub uses an incompatible relay version.";
    case "invalid_request":
      return "The response was malformed or expired.";
    case "browser_only_transport":
      return "This action is only available in a browser.";
    case "native_only_transport":
      return "This action is only available in the native app.";
    default:
      return "Hub is temporarily unavailable.";
  }
}
