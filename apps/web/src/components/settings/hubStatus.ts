import type {
  DesktopWorkspaceMachineProjection,
  DesktopWorkspaceStateProjection,
  HubConnectorStatus,
  HubConnectorFailureCode,
  HubIdentitySummary,
} from "@ryco/contracts";
import { describeHubLinkOutcome } from "@ryco/client-runtime/connection";
import type { Translator } from "@ryco/client-runtime/i18n";
import type { settingsAccountMessages } from "@ryco/client-runtime/i18n/messages/settingsAccount";

export type HubTranslator = Translator<typeof settingsAccountMessages.source>;
/** The failure and hint keys: plain text, no placeholders. */
type HubMessageKey = Extract<
  keyof typeof settingsAccountMessages.source,
  `failure.${string}` | `selfHealing.${string}`
>;

/**
 * What the Hub row offers the operator.
 *
 * `none` is not "nothing is wrong" — it is "there is nothing useful for a person
 * to press", which is true while the connector is working and true while it is
 * backing off from a network failure on its own. A slow retry of a failure a
 * person can clear sooner — a locked keychain, a duplicate process — still
 * offers Retry.
 */
export type HubAction =
  | "none"
  | "enable"
  | "disable"
  | "enroll"
  | "cancel-enrollment"
  | "open-hub"
  | "retry"
  | "leave"
  | "restart";

export type HubDot = "success" | "warning" | "destructive" | "idle";

export interface HubPresentation {
  readonly dot: HubDot;
  /** Whether the dot pulses. Reserved for states that are actively moving. */
  readonly ping: boolean;
  readonly headline: string;
  readonly detail: string | null;
  readonly action: HubAction;
  /** A second, lower-emphasis action. */
  readonly secondaryAction: HubAction;
  /** True when the connector will retry on its own and the operator need not act. */
  readonly retrying: boolean;
}

/**
 * Copy for every operator-action failure.
 *
 * Keyed on the full failure code rather than on `degradedMode` alone, because
 * the seven codes that reach `operator_action_required` do not share a remedy —
 * offering "Enroll" for an origin mismatch throws, and offering "Retry" for a
 * dead credential store does nothing.
 *
 * `satisfies` makes this exhaustive: adding a failure code fails the typecheck
 * until copy exists for it, so a new code can never reach the panel as a blank.
 */
const OPERATOR_FAILURES = {
  configuration_invalid: {
    headline: "failure.configuration_invalid.headline",
    detail: "failure.configuration_invalid.detail",
    action: "none",
  },
  identity_unavailable: {
    headline: "failure.identity_unavailable.headline",
    detail: "failure.identity_unavailable.detail",
    action: "retry",
  },
  // A restart alone repeats the failure when the host has no credential store
  // at all, which is the common headless-Linux cause, so name the fixes first.
  identity_store_unavailable: {
    headline: "failure.identity_store_unavailable.headline",
    detail: "failure.identity_store_unavailable.detail",
    action: "restart",
  },
  identity_origin_mismatch: {
    headline: "failure.identity_origin_mismatch.headline",
    detail: "failure.identity_origin_mismatch.detail",
    action: "leave",
  },
  enrollment_unavailable: {
    headline: "failure.enrollment_unavailable.headline",
    detail: "failure.enrollment_unavailable.detail",
    action: "enroll",
  },
  enrollment_expired: {
    headline: "failure.enrollment_expired.headline",
    detail: "failure.enrollment_expired.detail",
    action: "enroll",
  },
  // Retry first: the same refusal follows a Hub-side incident that clears, and
  // a proxy error once landed here too. Leave stays available as the
  // secondary action for a node that really was removed.
  authentication_failed: {
    headline: "failure.authentication_failed.headline",
    detail: "failure.authentication_failed.detail",
    action: "retry",
  },
  connection_replaced: {
    headline: "failure.connection_replaced.headline",
    detail: "failure.connection_replaced.detail",
    action: "retry",
  },
  protocol_invalid: {
    headline: "failure.protocol_invalid.headline",
    detail: "failure.protocol_invalid.detail",
    action: "retry",
  },
  // Reached only via `backing_off`, never as an operator action — present so the
  // table stays exhaustive over the failure enum.
  network_unavailable: {
    headline: "failure.network_unavailable.headline",
    detail: null,
    action: "none",
  },
  tls_unavailable: { headline: "failure.tls_unavailable.headline", detail: null, action: "none" },
  authentication_timeout: {
    headline: "failure.authentication_timeout.headline",
    detail: null,
    action: "none",
  },
  server_draining: { headline: "failure.server_draining.headline", detail: null, action: "none" },
  rate_limited: { headline: "failure.rate_limited.headline", detail: null, action: "none" },
  heartbeat_timeout: {
    headline: "failure.heartbeat_timeout.headline",
    detail: null,
    action: "none",
  },
  slow_consumer: { headline: "failure.slow_consumer.headline", detail: null, action: "none" },
  internal_error: { headline: "failure.internal_error.headline", detail: null, action: "none" },
} satisfies Record<
  HubConnectorFailureCode,
  {
    readonly headline: HubMessageKey;
    readonly detail: HubMessageKey | null;
    readonly action: HubAction;
  }
>;

/**
 * Failures the connector retries on its own slow schedule that a person may
 * still be able to clear sooner.
 *
 * Reported as `backing_off` with the specific code, so the row can say both
 * what went wrong and that nobody has to act. Showing them as a generic
 * "Reconnecting" would hide a duplicate process or a removed node for an hour;
 * showing them as failures needing action would send people to Leave over a
 * locked keychain.
 */
const SELF_HEALING_FAILURES: Partial<
  Record<
    HubConnectorFailureCode,
    { readonly hint: HubMessageKey; readonly secondaryAction: Exclude<HubAction, "retry"> }
  >
> = {
  identity_unavailable: {
    hint: "selfHealing.identity_unavailable",
    secondaryAction: "none",
  },
  connection_replaced: {
    hint: "selfHealing.connection_replaced",
    secondaryAction: "none",
  },
  authentication_failed: {
    hint: "selfHealing.authentication_failed",
    secondaryAction: "leave",
  },
};

const formatCountdown = (t: HubTranslator, target: string, now: number): string | null => {
  const remainingMs = new Date(target).getTime() - now;
  if (Number.isNaN(remainingMs)) return null;
  // A past retry time means the attempt is due; saying "in -3s" is worse than
  // saying nothing precise.
  if (remainingMs <= 0) return "now";
  const seconds = Math.ceil(remainingMs / 1_000);
  if (seconds < 60) return t("status.countdownSeconds", { seconds });
  return t("status.countdownMinutes", { minutes: Math.ceil(seconds / 60) });
};

/**
 * Map connector and identity state to exactly what one settings row shows.
 *
 * Keyed on `(state, degradedMode, failure)` together. The failure code alone can
 * never drive the button: `protocol_invalid` and `authentication_failed` each
 * appear in both a retrying and a non-retrying form, and `revoked` is reported
 * *as* `authentication_failed` with a terminal state.
 */
export function presentHubStatus(
  t: HubTranslator,
  status: HubConnectorStatus,
  identity: HubIdentitySummary,
  now: number,
): HubPresentation {
  switch (status.state) {
    case "disabled":
      // Status cannot tell these apart on its own — hence the identity summary.
      return identity.enrolled === "none"
        ? {
            dot: "idle",
            ping: false,
            headline: t("status.notConnected"),
            detail: null,
            action: "enable",
            secondaryAction: "none",
            retrying: false,
          }
        : {
            dot: "idle",
            ping: false,
            headline: t("status.off"),
            detail: t("status.offDetail"),
            action: "enable",
            secondaryAction: "leave",
            retrying: false,
          };

    case "enrolling":
      // Not self-driving: it waits indefinitely for an explicit enrollment call.
      return {
        dot: "warning",
        ping: false,
        headline: t("status.readyToEnrol"),
        detail: t("status.readyToEnrolDetail"),
        action: "enroll",
        secondaryAction: "disable",
        retrying: false,
      };

    case "awaiting_approval":
      return {
        dot: "warning",
        ping: true,
        headline: t("status.awaitingApproval"),
        detail: t("status.awaitingApprovalDetail"),
        action: "open-hub",
        secondaryAction: "cancel-enrollment",
        retrying: false,
      };

    case "connecting":
      return {
        dot: "warning",
        ping: true,
        headline: t("status.connecting"),
        detail: null,
        action: "none",
        secondaryAction: "none",
        retrying: false,
      };

    case "authenticating":
      return {
        dot: "warning",
        ping: true,
        headline: t("status.authenticating"),
        detail: null,
        action: "none",
        secondaryAction: "none",
        retrying: false,
      };

    case "online":
      return {
        dot: "success",
        ping: true,
        headline: t("status.connected"),
        detail: t("status.activeSessions", { count: status.activeChannels }),
        action: "disable",
        secondaryAction: "none",
        retrying: false,
      };

    case "degraded": {
      if (status.degradedMode === "backing_off") {
        const countdown =
          status.nextRetryAt === undefined ? null : formatCountdown(t, status.nextRetryAt, now);
        const selfHealing =
          status.failure === undefined ? undefined : SELF_HEALING_FAILURES[status.failure];
        if (status.failure !== undefined && selfHealing !== undefined) {
          return {
            dot: "warning",
            ping: true,
            headline: t(OPERATOR_FAILURES[status.failure].headline),
            detail: `${
              countdown === null
                ? t("status.retrying")
                : countdown === "now"
                  ? t("status.retryingNow")
                  : t("status.retryingIn", { time: countdown })
            } ${t(selfHealing.hint)}`,
            action: "retry",
            secondaryAction: selfHealing.secondaryAction,
            retrying: true,
          };
        }
        const attempt = status.reconnectAttempt;
        return {
          dot: "warning",
          ping: true,
          headline: t("status.reconnecting"),
          detail: [
            countdown === null
              ? null
              : countdown === "now"
                ? t("status.nextAttemptNow")
                : t("status.nextAttemptIn", { time: countdown }),
            attempt === undefined || attempt === 0 ? null : t("status.attempt", { attempt }),
          ]
            .filter((part): part is string => part !== null)
            .join(" · "),
          action: "none",
          secondaryAction: "none",
          retrying: true,
        };
      }
      const failure = OPERATOR_FAILURES[status.failure ?? "internal_error"];
      return {
        dot: "destructive",
        ping: false,
        headline: t(failure.headline),
        detail: failure.detail === null ? null : t(failure.detail),
        action: failure.action,
        secondaryAction: failure.action === "leave" ? "none" : "leave",
        retrying: false,
      };
    }

    case "revoked":
      return {
        dot: "destructive",
        ping: false,
        headline: t("status.revoked"),
        // Saying so matters: this state looks identical to a stall otherwise,
        // and an operator waiting for a retry that will never come is worse off
        // than one told to act.
        detail: t("status.revokedDetail"),
        action: "leave",
        secondaryAction: "open-hub",
        retrying: false,
      };

    case "version_incompatible":
      return {
        dot: "destructive",
        ping: false,
        headline: t("status.incompatible"),
        detail: t("status.incompatibleDetail"),
        action: "none",
        secondaryAction: "none",
        retrying: false,
      };

    case "stopping":
      return {
        dot: "idle",
        ping: false,
        headline: t("status.stopping"),
        detail: null,
        action: "none",
        secondaryAction: "none",
        retrying: false,
      };
  }
}

/**
 * Whether the Hub address may be edited.
 *
 * `unknown` is treated exactly like `active`: when custody cannot be read, an
 * identity may well exist, and offering to re-point it would strand the node in
 * a permanent origin mismatch with no in-product recovery.
 */
export function canEditHubOrigin(identity: HubIdentitySummary): boolean {
  return identity.enrolled === "none";
}

/**
 * How one Desktop workspace machine row reads, and whether it offers the
 * manual verification ceremony.
 *
 * An unpinned remote machine is account-trusted once this installation's Hub
 * enrollment is ready. Until then it is not "unverified" in any sense a person
 * can act on: the enrollment is being secured or retried on its own, and
 * offering Verify there would start a pairing request the node's owner then
 * has to answer for nothing. Verify stays available as the explicit recovery
 * path once enrollment has actually failed, and as the independent upgrade
 * for an account-trusted machine.
 */
export function desktopWorkspaceMachineTrustPresentation(
  t: HubTranslator,
  input: {
    readonly nativeTrust: DesktopWorkspaceMachineProjection["nativeTrust"];
    readonly online: boolean;
    readonly connected: boolean;
    readonly accountE2ee: DesktopWorkspaceStateProjection["accountE2ee"];
    /**
     * The machine this Desktop runs on. Desktop already holds its node's direct
     * local connection, so the row offers neither a relay connection to itself
     * nor a verification of itself.
     */
    readonly isThisDevice?: boolean;
    /** A direct connection to this machine was linked through the Hub. */
    readonly directLinked?: boolean;
  },
): {
  readonly label: string;
  readonly verifyAction: "verify" | "verify-independently" | null;
  readonly connectionActions: boolean;
  /** Offer "Add direct access": a trusted, online machine with no direct link yet. */
  readonly directAccessAction: boolean;
  /** Offer "Remove direct access": the machine has a link, reachable or not. */
  readonly removeDirectAccessAction: boolean;
} {
  if (input.isThisDevice === true) {
    return {
      label:
        input.nativeTrust === "verified"
          ? `${t("trust.verified")} · ${t("trust.thisDevice")}`
          : t("trust.thisDevice"),
      verifyAction: null,
      connectionActions: false,
      directAccessAction: false,
      removeDirectAccessAction: false,
    };
  }
  const offline = t("trust.offline");
  const presence = input.online
    ? input.connected
      ? t("trust.connected")
      : t("trust.online")
    : offline;
  const trusted = input.nativeTrust === "verified" || input.nativeTrust === "account-trusted";
  const row = (
    label: string,
    verifyAction: "verify" | "verify-independently" | null,
  ): ReturnType<typeof desktopWorkspaceMachineTrustPresentation> => ({
    label: trusted && input.directLinked === true ? `${label} · ${t("trust.directReady")}` : label,
    verifyAction,
    connectionActions: input.online && trusted,
    directAccessAction: input.online && trusted && input.directLinked !== true,
    removeDirectAccessAction: input.directLinked === true,
  });
  switch (input.nativeTrust) {
    case "verified":
      return row(`${t("trust.verified")} · ${presence}`, null);
    case "account-trusted":
      return row(
        `${t("trust.accountTrusted")} · ${presence}`,
        input.online ? "verify-independently" : null,
      );
    case "identity-conflict":
      return row(t("trust.identityConflict"), null);
    case "unverified":
    case "unknown":
    case "not-required":
      break;
  }
  if (input.accountE2ee === "securing") {
    const securing = t("trust.securing");
    return row(input.online ? securing : `${securing} · ${offline}`, null);
  }
  if (input.accountE2ee === "revoked") {
    return row(t("trust.revoked"), null);
  }
  return row(
    input.online ? t("trust.needsVerification") : `${t("trust.needsVerification")} · ${offline}`,
    input.online ? "verify" : null,
  );
}

/**
 * What "Add direct access" reports. `null` once linked: the row itself then
 * reads "Direct access ready". The phone shows the same words.
 */
export const desktopDirectAccessOutcomeMessage = describeHubLinkOutcome;
