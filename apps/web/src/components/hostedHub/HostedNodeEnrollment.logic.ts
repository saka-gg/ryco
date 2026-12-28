import { HostedHubApiError } from "@ryco/client-runtime/authorization/hubApiError";
import type { hubEnrollmentMessages } from "@ryco/client-runtime/i18n/messages/hubEnrollment";

import type { Translator } from "../../i18n";

/** What looking up, approving or denying a device code can meet, by the error's code or reason. */
export const ENROLLMENT_FAILURES = [
  "enrollment_unavailable",
  "not_found",
  "conflict",
  "invalid_request",
  "rate_limited",
  "forbidden",
  "csrf_rejected",
  "unavailable",
  "request-timeout",
  "transport-unavailable",
] as const;

/** Why a request failed. A failure this page does not expect keeps the Hub client's own words. */
export function enrollmentFailureText(
  t: Translator<typeof hubEnrollmentMessages.source>,
  error: unknown,
): string {
  if (!(error instanceof HostedHubApiError)) return t("failure.unavailable");
  const cause = error.reason ?? error.code;
  const known = ENROLLMENT_FAILURES.find((failure) => failure === cause);
  return known === undefined ? error.message : t(`failure.${known}`);
}
