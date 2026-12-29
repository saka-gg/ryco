import { describe, expect, it } from "vite-plus/test";

import {
  approvePullRequestConfirmation,
  checkRowDetail,
  pullRequestReadNotice,
  updateBranchConfirmation,
} from "./pullRequestConfirmations.ts";

describe("approvePullRequestConfirmation", () => {
  it("names everything that goes out with the approval", () => {
    const plain = { number: 42, comments: 0, outdatedNote: null, summary: "  " };
    expect(approvePullRequestConfirmation(plain)).toEqual({
      title: "Approve #42?",
      message: "Sends an approving review.",
      confirm: "Approve",
    });
    expect(
      approvePullRequestConfirmation({
        number: 42,
        comments: 2,
        outdatedNote: "1 comment stays here.",
        summary: "Nice",
      }).message,
    ).toBe(
      "Sends an approving review with your 2 line comments. 1 comment stays here. Includes your draft summary.",
    );
  });
});

describe("updateBranchConfirmation", () => {
  it("warns of the rewrite only for a rebase", () => {
    expect(updateBranchConfirmation("rebase").message).toContain("will need to pull");
    expect(updateBranchConfirmation("merge").message).toBe(
      "Merges the base branch into this branch.",
    );
  });
});

describe("pullRequestReadNotice", () => {
  const current = { state: "current", message: null, savedAt: null } as const;

  it("says offline before anything else, without a way to retry", () => {
    expect(
      pullRequestReadNotice({
        freshness: { state: "failed", message: "Failed.", savedAt: 5 },
        offlineLabel: "Studio",
        revisionChange: "New commits.",
      }),
    ).toEqual({
      savedAt: 5,
      message: "Studio is offline. Reconnect for the latest review.",
      action: null,
    });
  });

  it("asks to accept a moved revision only once the reads are current", () => {
    const moved = { offlineLabel: null, revisionChange: "New commits." };
    expect(pullRequestReadNotice({ freshness: current, ...moved })?.action).toBe("use-latest");
    expect(
      pullRequestReadNotice({
        freshness: { state: "checking", message: "Checking…", savedAt: null },
        ...moved,
      }),
    ).toEqual({ savedAt: null, message: "Checking…", action: null });
    expect(
      pullRequestReadNotice({ freshness: current, offlineLabel: null, revisionChange: null }),
    ).toBeNull();
  });
});

describe("checkRowDetail", () => {
  it("leaves out what the row does not know and a workflow named like its check", () => {
    const row = {
      id: "1",
      label: "CI",
      workflowName: "CI",
      stateLabel: "Passed",
      overall: "passing",
      duration: null,
      url: null,
      required: true,
    } as const;
    expect(checkRowDetail(row)).toBe("Passed · Required");
    expect(checkRowDetail({ ...row, workflowName: "Build", duration: "2m" })).toBe(
      "Passed · 2m · Required · Build",
    );
  });
});
