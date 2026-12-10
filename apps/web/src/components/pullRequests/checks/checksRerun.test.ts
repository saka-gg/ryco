import { i18n } from "@ryco/client-runtime/i18n";
import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import { describe, expect, it } from "vitest";

import { checksRerunStartedTitle, describeChecksRerunFailure } from "./checksRerun";

const t = i18n.translator(i18n.getSnapshot(), pullRequestsChangesMessages);

describe("describeChecksRerunFailure", () => {
  it("names missing permissions", () => {
    const failure = describeChecksRerunFailure(
      new Error(
        "Source control provider github failed in rerunWorkflow: Resource not accessible by integration",
      ),
      t,
    );
    expect(failure.kind).toBe("permission-denied");
  });

  it("explains runs that are still going", () => {
    expect(describeChecksRerunFailure(new Error("HTTP 422: Unprocessable Entity"), t).kind).toBe(
      "not-rerunnable",
    );
  });

  it("passes other messages through without the provider prefix", () => {
    expect(
      describeChecksRerunFailure(
        new Error("Source control provider github failed in rerunWorkflow: network down"),
        t,
      ),
    ).toEqual({ kind: "error", title: "Re-run failed", description: "network down" });
  });
});

describe("checksRerunStartedTitle", () => {
  it("names one job or counts failed ones", () => {
    expect(checksRerunStartedTitle({ jobName: "Test · web" }, t)).toBe("Re-running Test · web");
    expect(checksRerunStartedTitle({ failedJobs: 1 }, t)).toBe("Re-running 1 failed job");
    expect(checksRerunStartedTitle({ failedJobs: 3 }, t)).toBe("Re-running 3 failed jobs");
  });
});
