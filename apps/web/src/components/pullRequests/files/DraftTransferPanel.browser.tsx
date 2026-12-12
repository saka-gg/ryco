import "~/index.css";
import {
  reviewDraftKey,
  selectReviewDraft,
  type TransferReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import { ProjectId, type ReviewDraftTarget, type ReviewDraftTransferResult } from "@ryco/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";
import { usePullRequestReviewDraftStore } from "~/pullRequestReviewDraftStore";
import { DraftTransferPanel } from "./DraftTransferPanel";

const target: ReviewDraftTarget = {
  projectId: ProjectId.make("app"),
  cwd: "/app",
  provider: "github",
  number: 12,
  viewer: "octo",
  url: "https://example.invalid/team/app/pull/12",
  headSha: "abc1234",
  baseRefName: "main",
  baseSha: "bcd2345",
};
const draftKey = reviewDraftKey({ environmentId: "node", ...target });
const copy = { version: "version-1", savedAt: 123, comments: 1, current: true };
const saved = { status: "ok", copy } as const;
const loaded: ReviewDraftTransferResult = {
  ...saved,
  draft: {
    summary: "From the phone",
    event: "comment",
    comments: [{ path: "file.md", body: "Fix typo", subjectType: "file", headSha: target.headSha }],
  },
};
const store = usePullRequestReviewDraftStore;
const local = () => selectReviewDraft(store.getState(), draftKey);
const button = (name: string) => page.getByRole("button", { name, exact: true });

afterEach(async () => {
  await cleanup();
  store.getState().clear(draftKey);
});

describe("review draft transfer", () => {
  it("only sends on an explicit Save and preserves the device draft after deleting the machine copy", async () => {
    store.getState().setSummary(draftKey, "Local draft", target);
    const empty = { status: "ok", copy: null } as const;
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValueOnce(empty)
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(empty);
    await render(<DraftTransferPanel draftKey={draftKey} target={target} request={request} />);
    expect(request).not.toHaveBeenCalled();
    await button("Transfer draft").click();
    expect(request).toHaveBeenLastCalledWith({ target, action: { kind: "inspect" } });
    await expect.element(page.getByText("octo · #12 · abc1234")).toBeVisible();
    await button("Save to machine").click();
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: {
        kind: "save",
        expectedVersion: null,
        draft: { summary: "Local draft", event: null, comments: [] },
      },
    });
    await button("Remove copy").click();
    expect(request).toHaveBeenCalledTimes(2);
    await button("Confirm").click();
    expect(request).toHaveBeenLastCalledWith({
      target,
      action: { kind: "remove", expectedVersion: "version-1" },
    });
    await expect.element(page.getByText(/Machine copy removed/)).toBeVisible();
    expect(local().summary).toBe("Local draft");
  });

  it("respects cancellation, then replaces local comments only on confirmation", async () => {
    store.getState().setSummary(draftKey, "Keep me", target);
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValueOnce(saved)
      .mockResolvedValueOnce(loaded);
    await render(<DraftTransferPanel draftKey={draftKey} target={target} request={request} />);
    await button("Transfer draft").click();
    await button("Load here").click();
    await button("Cancel").click();
    expect(request).toHaveBeenCalledTimes(1);
    expect(local().summary).toBe("Keep me");
    await button("Load here").click();
    await button("Confirm").click();
    await expect.element(page.getByText(/Draft loaded/)).toBeVisible();
    expect(local()).toMatchObject(loaded.draft!);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it("does not load obsolete positions", async () => {
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValue({ status: "ok", copy: { ...copy, current: false } });
    await render(<DraftTransferPanel draftKey={draftKey} target={target} request={request} />);
    await button("Transfer draft").click();
    await expect.element(page.getByText(/older revision/)).toBeVisible();
    expect(button("Load here").elements()).toHaveLength(0);
    await expect.element(button("Remove copy")).toBeVisible();
  });

  it("drops a late reply when the user leaves the review", async () => {
    let finish!: (value: ReviewDraftTransferResult) => void;
    const pending = new Promise<ReviewDraftTransferResult>((resolve) => {
      finish = resolve;
    });
    const request = vi
      .fn<TransferReviewDraft>()
      .mockResolvedValueOnce(saved)
      .mockReturnValueOnce(pending);
    const screen = await render(
      <DraftTransferPanel draftKey={draftKey} target={target} request={request} />,
    );
    await button("Transfer draft").click();
    await button("Load here").click();
    await expect.poll(() => request.mock.calls.length).toBe(2);
    await screen.unmount();
    finish(loaded);
    await pending;
    expect(local().summary).toBe("");
  });
});
