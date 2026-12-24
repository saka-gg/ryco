import { ApprovalRequestId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import { alertShowsWholeApproval, wholeApprovalText } from "./approvalAlert.ts";
import vectors from "./approvalAlert.vectors.json" with { type: "json" };
import { decideNotificationThreadAction } from "./notificationActions.ts";

type Approval = Parameters<typeof wholeApprovalText>[0];

const PUSH: Approval = { requestKind: "command", detail: "git push" };
const SHOWN = { title: "Needs approval", body: "Run command: git push", previewsAlways: true };

describe("wholeApprovalText", () => {
  it.each(vectors)("$name", ({ approval: { kind, ...rest }, text }) => {
    expect(wholeApprovalText({ requestKind: kind as Approval["requestKind"], ...rest })).toBe(text);
  });
});

describe("alertShowsWholeApproval", () => {
  it("takes the alert that says it all", () => {
    expect(alertShowsWholeApproval(SHOWN, PUSH)).toBe(true);
  });

  it.each([
    ["another command", { ...SHOWN, body: "Run command: git status" }],
    ["the chat's title only", { ...SHOWN, body: "Fix the build" }],
    ["another title", { ...SHOWN, title: "Task completed" }],
    ["text iOS may have hidden", { ...SHOWN, previewsAlways: false }],
  ])("refuses %s", (_name, shown) => {
    expect(alertShowsWholeApproval(shown, PUSH)).toBe(false);
  });

  it("refuses an alert without the reason the machine gave", () => {
    expect(alertShowsWholeApproval(SHOWN, { ...PUSH, reason: "Needs the network" })).toBe(false);
  });
});

describe("answering from an alert", () => {
  const decide = (kind: "approve" | "deny", shown: typeof SHOWN | undefined) =>
    decideNotificationThreadAction({
      pending: {
        action: { kind, turnId: null, requestId: "r1", ...(shown === undefined ? {} : { shown }) },
        at: 0,
      },
      nowMs: 0,
      threadLoaded: true,
      ready: true,
      pendingApprovals: [{ ...PUSH, requestId: ApprovalRequestId.make("r1"), createdAt: "" }],
      pendingUserInputs: [],
      composer: { disabled: false, editingQueuedMessage: false },
    });
  const cut = { ...SHOWN, body: "Run command: git" };

  it("approves what the alert showed in full, and nothing else", () => {
    expect(decide("approve", SHOWN)).toMatchObject({ kind: "respond", decision: "accept" });
    expect(decide("approve", cut)).toEqual({
      kind: "refuse",
      message: "Not approved: the notification did not show all of this request. Decide here.",
    });
  });

  it("denies either way", () => {
    expect(decide("deny", cut)).toMatchObject({ kind: "respond", decision: "decline" });
  });

  it("asks nothing of an app that does not say what stood there", () => {
    expect(decide("approve", undefined)).toMatchObject({ kind: "respond", decision: "accept" });
  });
});
