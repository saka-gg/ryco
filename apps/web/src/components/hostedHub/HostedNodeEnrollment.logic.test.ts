import {
  HostedHubApiError,
  type HostedHubFailureReason,
} from "@ryco/client-runtime/authorization/hubApiError";
import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { hubEnrollmentMessages } from "@ryco/client-runtime/i18n/messages/hubEnrollment";
import { describe, expect, it } from "vite-plus/test";

import { ENROLLMENT_FAILURES, enrollmentFailureText } from "./HostedNodeEnrollment.logic";

const t = sourceTranslator(hubEnrollmentMessages);
const REASONS: ReadonlyArray<HostedHubFailureReason> = ["request-timeout", "transport-unavailable"];

describe("why a device code failed", () => {
  // The Hub client's words are not translated, so the ones shown here are kept twice.
  it("says in English what the Hub client says", () => {
    for (const failure of ENROLLMENT_FAILURES) {
      const reason = REASONS.find((entry) => entry === failure);
      const error = new HostedHubApiError(
        reason === undefined ? failure : "unavailable",
        reason === undefined ? 400 : 0,
        undefined,
        undefined,
        undefined,
        reason,
      );
      expect(enrollmentFailureText(t, error), failure).toBe(error.message);
    }
  });

  it("keeps the words of a failure it does not know", () => {
    const error = new HostedHubApiError("server_draining", 503);
    expect(enrollmentFailureText(t, error)).toBe(error.message);
    expect(enrollmentFailureText(t, new Error("boom"))).toBe("Hub is temporarily unavailable.");
  });
});
