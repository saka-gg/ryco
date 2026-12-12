import "~/index.css";
// The feature stylesheet loads with its page or dialog chunk in the app.
import "../pullRequests.css";

import {
  EMPTY_REVIEW_DRAFT,
  selectReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import { reviewTransferTarget } from "@ryco/shared/reviewDraftTransfer";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { render } from "vitest-browser-react";

vi.mock("~/rpc/useSourceControl", async (importOriginal) => {
  const { createSourceControlRpcMock } =
    await import("~/components/pullRequests/testing/sourceControlRpcMock");
  return createSourceControlRpcMock(await importOriginal());
});

const node = vi.hoisted(() => ({ supportsTransfer: false }));
vi.mock("~/hooks/useChatsAvailability", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/hooks/useChatsAvailability")>()),
  useEnvironmentServerConfigSelector: (_id: string, select: (config: unknown) => unknown) =>
    select({ environment: { capabilities: { reviewDraftTransfer: node.supportsTransfer } } }),
}));

import {
  usePullRequestReviewDraftStore,
  useReviewDraftConflicts,
  useReviewDraftStorageFailed,
} from "~/pullRequestReviewDraftStore";

import {
  FIXTURE_CWD,
  FIXTURE_PROJECT_ID,
  FIXTURE_NOW_MS,
  PullRequestsTestProvider,
  fixtureReviewDraftKey,
  pullRequestFixtureStore,
  resetPullRequestsTestState,
  sourceControlRpcMock,
} from "../testing/PullRequestsTestProvider";
import { ReviewSubmitPopover } from "./ReviewSubmitPopover";

afterEach(() => {
  node.supportsTransfer = false;
  resetPullRequestsTestState();
  document.body.innerHTML = "";
});

/** The popover fed from the draft store, as the bar's Review button feeds it. */
function StoreBackedPopover(props: { readonly number: number }) {
  const draftKey = fixtureReviewDraftKey(props.number);
  const draft = usePullRequestReviewDraftStore((state) => selectReviewDraft(state, draftKey));
  return <ReviewSubmitPopover draftKey={draftKey} draft={draft} onClose={() => undefined} />;
}

async function renderVerdicts(number: number) {
  vi.setSystemTime(FIXTURE_NOW_MS);
  const screen = await render(
    <PullRequestsTestProvider selected={number} search={{ tab: "files" }} width={1192}>
      <StoreBackedPopover number={number} />
    </PullRequestsTestProvider>,
  );
  const verdict = (name: string) =>
    screen.getByRole("radiogroup", { name: "Verdict" }).getByRole("radio", { name });
  await expect.element(verdict("Comment")).toBeVisible();
  return { screen, verdict };
}

describe("ReviewSubmitPopover", () => {
  it("warns before closing a review whose edits only exist in memory", async () => {
    const { screen } = await renderVerdicts(712);
    useReviewDraftStorageFailed.setState(true);
    try {
      await expect.element(screen.getByText(/Copy your edits before reloading/)).toBeVisible();
    } finally {
      useReviewDraftStorageFailed.setState(false);
    }
    await expect
      .element(screen.getByText(/Copy your edits before reloading/))
      .not.toBeInTheDocument();
  });

  it("offers a read-only copy of conflicting text only to its reviewer", async () => {
    const key = fixtureReviewDraftKey(712);
    const { screen } = await renderVerdicts(712);
    const field = screen.getByRole("textbox", { name: "Review summary" });
    await userEvent.fill(field, "Saved first");
    const saved = selectReviewDraft(usePullRequestReviewDraftStore.getState(), key);
    useReviewDraftConflicts.setState({ [key]: { ...saved, summary: "Other window edit" } });
    const toggle = screen.getByText(/Show my unsaved text/);
    await toggle.click();
    await expect.element(screen.getByText("Other window edit")).toBeVisible();
    await expect.element(field).toHaveValue("Saved first");
    await screen.getByRole("button", { name: "Dismiss unsaved text" }).click();
    await expect.element(toggle).not.toBeInTheDocument();
    expect(useReviewDraftConflicts.getState()[key]).toBeUndefined();
    useReviewDraftConflicts.setState({
      [key]: { ...saved, slot: "someone else", summary: "Private" },
    });
    await expect.element(toggle).not.toBeInTheDocument();
    expect(screen.getByText("Private").elements()).toHaveLength(0);
    useReviewDraftConflicts.setState({}, true);
    expect(sourceControlRpcMock.callsTo("useSubmitChangeRequestReviewMutation")).toHaveLength(0);
  });

  it("requires a fresh discard confirmation after an edit", async () => {
    const { screen } = await renderVerdicts(712);
    const field = screen.getByRole("textbox", { name: "Review summary" });
    const discard = screen.getByRole("button", { name: "Discard", exact: true });
    const confirm = screen.getByRole("button", { name: "Discard review?" });
    await userEvent.fill(field, "Initial summary");
    await discard.click();
    await expect.element(confirm).toBeVisible();
    await userEvent.fill(field, "Keep this edit");
    await expect.element(discard).toBeVisible();
    await discard.click();
    await expect.element(field).toHaveValue("Keep this edit");
    await confirm.click();
    await expect.element(field).toHaveValue("");
  });

  it("can discard a verdict without a summary or transfer support", async () => {
    const { screen, verdict } = await renderVerdicts(712);
    await verdict("Approve").click();
    await expect.element(verdict("Approve")).toHaveAttribute("aria-checked", "true");
    await screen.getByRole("button", { name: "Discard", exact: true }).click();
    await screen.getByRole("button", { name: "Discard review?" }).click();
    await expect.element(verdict("Comment")).toHaveAttribute("aria-checked", "true");
    expect(sourceControlRpcMock.callsTo("useSubmitChangeRequestReviewMutation")).toHaveLength(0);
  });

  it("binds a locally typed summary immediately and hides it on account change", async () => {
    node.supportsTransfer = true;
    const activity = pullRequestFixtureStore.activity(712);
    if (!activity?.viewer) throw new Error("Missing review account");
    const { screen } = await renderVerdicts(712);
    const field = screen.getByRole("textbox", { name: "Review summary" });
    await userEvent.fill(field, "Only for the original reviewer");
    const viewer = activity.viewer;
    pullRequestFixtureStore.updateActivity(712, (current) => ({
      ...current,
      viewer: { ...viewer, login: "other" },
    }));
    await expect.element(screen.getByText(/This draft is hidden/)).toBeVisible();
    expect(field.elements()).toHaveLength(0);
    expect(screen.getByRole("button", { name: "Transfer draft" }).elements()).toHaveLength(0);
    pullRequestFixtureStore.updateActivity(712, () => activity);
    await expect.element(field).toHaveValue("Only for the original reviewer");
    expect(sourceControlRpcMock.callsTo("useSubmitChangeRequestReviewMutation")).toHaveLength(0);
  });

  it("lets a reviewer inspect an old draft before adopting it explicitly", async () => {
    node.supportsTransfer = true;
    const key = fixtureReviewDraftKey(712);
    usePullRequestReviewDraftStore.getState().setSummary(key, "Older unverified text");
    const { screen } = await renderVerdicts(712);
    const field = screen.getByRole("textbox", { name: "Review summary" });
    await expect.element(field).toHaveValue("Older unverified text");
    await expect.element(screen.getByRole("button", { name: /Submit review/ })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Transfer draft" }).elements()).toHaveLength(0);
    await screen.getByRole("button", { name: "Use draft with this account" }).click();
    await expect.element(screen.getByRole("button", { name: "Transfer draft" })).toBeVisible();
    await expect.element(field).toHaveValue("Older unverified text");
    expect(sourceControlRpcMock.callsTo("useSubmitChangeRequestReviewMutation")).toHaveLength(0);
  });

  it.each([true, false])(
    "pins imported submissions and requires node support (%s)",
    async (supported) => {
      node.supportsTransfer = supported;
      const target = reviewTransferTarget(
        FIXTURE_PROJECT_ID,
        FIXTURE_CWD,
        712,
        pullRequestFixtureStore.detail(712),
        pullRequestFixtureStore.activity(712),
      );
      if (!target) throw new Error("Expected an open reviewable fixture");
      const key = fixtureReviewDraftKey(712);
      const store = usePullRequestReviewDraftStore;
      const summary = "From the phone";
      store.getState().receive(key, target, { summary, event: "comment", comments: [] });
      const { screen } = await renderVerdicts(712);
      expect(screen.getByRole("button", { name: "Transfer draft" }).elements()).toHaveLength(
        supported ? 1 : 0,
      );
      const calls = () => sourceControlRpcMock.callsTo("useSubmitChangeRequestReviewMutation");
      expect(calls()).toHaveLength(0);
      await screen.getByRole("button", { name: /Submit review/u }).click();
      if (!supported) {
        await expect.element(screen.getByText(/The received draft belongs/)).toBeVisible();
        expect(selectReviewDraft(store.getState(), key).summary).toBe(summary);
        expect(calls()).toHaveLength(0);
        return;
      }
      await expect.poll(() => calls().length).toBe(1);
      expect(calls()[0]?.args).toMatchObject({
        body: summary,
        transferTarget: target,
        expectedHeadSha: target.headSha,
      });
      await expect.poll(() => selectReviewDraft(store.getState(), key).summary).toBe("");
    },
  );

  it("submits a review the viewer started on GitHub, with no local comments or summary", async () => {
    vi.setSystemTime(FIXTURE_NOW_MS);
    // #712: the viewer reviews it and has one pending comment on GitHub.
    expect(pullRequestFixtureStore.activity(712)?.pendingReview?.commentsCount).toBe(1);
    const onClose = vi.fn();
    await render(
      <PullRequestsTestProvider selected={712} search={{ tab: "files" }} width={1192}>
        <ReviewSubmitPopover
          draftKey={fixtureReviewDraftKey(712)}
          draft={EMPTY_REVIEW_DRAFT}
          onClose={onClose}
        />
      </PullRequestsTestProvider>,
    );
    await expect
      .element(page.getByText("Also submits 1 comment from the review you started on GitHub."))
      .toBeVisible();

    await page.getByRole("button", { name: /Submit review/u }).click();

    await expect.poll(() => onClose.mock.calls.length).toBe(1);
    expect(sourceControlRpcMock.callsTo("useSubmitChangeRequestReviewMutation")[0]?.args).toEqual({
      event: "comment",
      comments: [],
      expectedHeadSha: pullRequestFixtureStore.detail(712)?.headSha,
    });
  });
});

describe("ReviewSubmitPopover verdict", () => {
  it("is one Tab stop that the arrows, Home and End move and select", async () => {
    // #712: the viewer reviews it, so every verdict is open to them.
    const { screen, verdict } = await renderVerdicts(712);
    const storedEvent = () =>
      selectReviewDraft(usePullRequestReviewDraftStore.getState(), fixtureReviewDraftKey(712))
        .event;
    await expect.element(verdict("Comment")).toHaveAttribute("aria-checked", "true");

    (screen.getByRole("textbox", { name: "Review summary" }).element() as HTMLElement).focus();
    await userEvent.tab();
    expect(document.activeElement).toBe(verdict("Comment").element());

    await userEvent.keyboard("{ArrowRight}");
    await expect.element(verdict("Approve")).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(verdict("Approve").element());
    expect(storedEvent()).toBe("approve");

    await userEvent.keyboard("{ArrowDown}");
    await expect.element(verdict("Request changes")).toHaveAttribute("aria-checked", "true");
    expect(storedEvent()).toBe("request_changes");

    // Wraps around, both ways.
    await userEvent.keyboard("{ArrowRight}");
    await expect.element(verdict("Comment")).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{ArrowUp}");
    await expect.element(verdict("Request changes")).toHaveAttribute("aria-checked", "true");

    await userEvent.keyboard("{Home}");
    await expect.element(verdict("Comment")).toHaveAttribute("aria-checked", "true");
    await userEvent.keyboard("{End}");
    await expect.element(verdict("Request changes")).toHaveAttribute("aria-checked", "true");
    expect(document.activeElement).toBe(verdict("Request changes").element());

    // Only the checked verdict is in the Tab order.
    expect(
      screen
        .getByRole("radio")
        .elements()
        .map((radio) => radio.getAttribute("tabindex")),
    ).toEqual(["-1", "-1", "0"]);
  });

  it("keeps the author on Comment: the verdicts they cannot give are skipped", async () => {
    // #703 is the viewer's own pull request.
    const { screen, verdict } = await renderVerdicts(703);
    await expect.element(verdict("Approve")).toBeDisabled();
    await expect.element(verdict("Request changes")).toBeDisabled();

    (verdict("Comment").element() as HTMLElement).focus();
    for (const key of ["{ArrowRight}", "{ArrowLeft}", "{End}", "{Home}"]) {
      await userEvent.keyboard(key);
      expect(document.activeElement).toBe(verdict("Comment").element());
    }
    await expect.element(verdict("Comment")).toHaveAttribute("aria-checked", "true");
    expect(
      selectReviewDraft(usePullRequestReviewDraftStore.getState(), fixtureReviewDraftKey(703))
        .event,
    ).toBeNull();
    expect(
      screen
        .getByRole("radio")
        .elements()
        .filter((radio) => radio.tabIndex === 0),
    ).toEqual([verdict("Comment").element()]);
  });
});
