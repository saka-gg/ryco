import {
  reviewDraftKey,
  selectReviewDraft,
  type ChangeRequestNextAction,
} from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId, SourceControlChangeRequestDetail } from "@ryco/contracts";
import { ProjectId } from "@ryco/contracts/base-schemas";
import { getChangeRequestHostCapabilities } from "@ryco/shared/changeRequestHostCapabilities";
import * as Option from "effect/Option";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The review draft changes on every keystroke. The pull request screen calls
// `usePullRequestActions` and renders the whole timeline, so nothing it reads
// from the draft store may change with one; only the review sheet's
// `usePullRequestReviewDraft` reads the draft. Hooks run as plain functions
// (no React renderer exists in this suite) over the real shared draft store.

const hoisted = vi.hoisted(() => ({
  selectors: [] as Array<(state: unknown) => unknown>,
  submitChangeRequestReview: vi.fn(async (_input: unknown) => ({})),
  updateChangeRequest: vi.fn(async (_input: unknown) => ({})),
  refreshPullRequestReads: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useState: <T>(initial: T | (() => T)) =>
      [typeof initial === "function" ? (initial as () => T)() : initial, () => {}] as const,
  };
});
vi.mock("./pullRequestReviewDrafts", async () => {
  const { createReviewDraftStore } = await import("@ryco/client-runtime/state/pull-request-review");
  const store = createReviewDraftStore();
  const usePullRequestReviewDrafts = <T>(selector: (state: unknown) => T): T => {
    hoisted.selectors.push(selector);
    return selector(store.getState());
  };
  const hook = Object.assign(usePullRequestReviewDrafts, store);
  return { usePullRequestReviewDrafts: hook, pullRequestReviewDrafts: hook };
});
vi.mock("../../providers/ConnectionRegistryProvider", () => ({
  useConnectionRegistry: () => ({ driver: { supervisor: { read: () => null } } }),
}));
vi.mock("../../connection/environmentApi", () => ({
  readRpcClient: () => ({
    sourceControl: {
      submitChangeRequestReview: hoisted.submitChangeRequestReview,
      updateChangeRequest: hoisted.updateChangeRequest,
    },
  }),
}));
vi.mock("../../rpc/pullRequestAtoms", () => ({
  refreshPullRequestReads: hoisted.refreshPullRequestReads,
}));
vi.mock("@ryco/client-runtime/state/composer", () => ({
  captureReviewedSendReadiness: () => () => undefined,
}));

import { usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";
import { usePullRequestActions, usePullRequestReviewDraft } from "./usePullRequestActions";

const ENVIRONMENT_ID = "env-1" as EnvironmentId;
const KEY = reviewDraftKey({ environmentId: ENVIRONMENT_ID, cwd: "/repo", number: 42 });

const DETAIL = {
  provider: "github",
  number: 42,
  title: "Phone pull requests",
  url: "https://github.com/acme/app/pull/42",
  baseRefName: "main",
  headRefName: "feature/prs",
  state: "open",
  updatedAt: Option.none(),
  headSha: "abc1234",
  body: "",
  comments: [],
  truncated: false,
} as SourceControlChangeRequestDetail;

const NEXT_ACTION: ChangeRequestNextAction = {
  kind: "merge",
  label: "Merge",
  tone: "neutral",
  blocking: false,
  viewerCanAct: true,
};

const screenActions = (overrides: Partial<Parameters<typeof usePullRequestActions>[0]> = {}) =>
  usePullRequestActions({
    projectId: ProjectId.make("app"),
    environmentId: ENVIRONMENT_ID,
    cwd: "/repo",
    number: 42,
    detail: DETAIL,
    activity: {
      provider: "github",
      number: 42,
      headSha: "abc1234",
      viewer: {
        login: "reviewer",
        isAuthor: false,
        canReview: true,
        canUpdate: true,
        canMerge: true,
        canUpdateBranch: true,
        canEnableAutoMerge: false,
        canDisableAutoMerge: false,
      },
      timeline: [],
      timelineTruncated: false,
      reviewThreads: [],
      reviewThreadsTruncated: false,
      pendingReview: null,
    },
    freshness: { state: "current", message: null, savedAt: null },
    readsStillCurrent: () => true,
    nextAction: NEXT_ACTION,
    capabilities: getChangeRequestHostCapabilities("github"),
    mutationReady: true,
    role: "owner",
    hostPendingComments: 0,
    ...overrides,
  });

describe("the review draft and the pull request screen", () => {
  beforeEach(() => {
    hoisted.selectors.length = 0;
    hoisted.submitChangeRequestReview.mockClear();
    usePullRequestReviewDrafts.getState().clear(KEY);
  });

  it("only offers draft transfer to an owner with a current review on a supporting node", () => {
    const transfer = { projectId: ProjectId.make("app"), allowed: () => true };
    expect(screenActions().transfer).toBeUndefined();
    expect(screenActions({ transfer, role: "viewer" }).transfer).toBeUndefined();
    expect(screenActions({ transfer, mutationReady: false }).transfer).toBeUndefined();
    expect(screenActions({ transfer, activity: null }).transfer).toBeUndefined();
    expect(screenActions({ transfer }).transfer?.target).toMatchObject({
      projectId: "app",
      cwd: "/repo",
      number: 42,
      viewer: "reviewer",
      headSha: "abc1234",
    });
  });

  it("binds local edits even without transfer support, and hides them after role and repository changes", () => {
    const control = screenActions();
    const sheet = usePullRequestReviewDraft(control);
    sheet.setSummary("Private summary");
    sheet.setEvent("approve");
    expect(usePullRequestReviewDraft(control)).toMatchObject({
      access: "ready",
      summary: "Private summary",
      event: "approve",
    });
    for (const other of [
      screenActions({ detail: { ...DETAIL, url: "https://github.com/acme/other/pull/42" } }),
      screenActions({ projectId: ProjectId.make("replacement") }),
      screenActions({ activity: null }),
      screenActions({ role: "viewer" }),
      screenActions({ mutationReady: false }),
      screenActions({ freshness: { state: "checking", message: "Checking", savedAt: null } }),
    ]) {
      const blocked = usePullRequestReviewDraft(other);
      expect(blocked).toMatchObject({ access: "hidden", summary: "", comments: 0 });
      blocked.setSummary("Replacement");
      blocked.setEvent("request_changes");
      blocked.submit(vi.fn());
    }
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    expect(usePullRequestReviewDraft(control)).toMatchObject({
      access: "ready",
      summary: "Private summary",
      event: "approve",
    });
  });

  it("never reveals a received summary or comment count to another reviewer", () => {
    const control = screenActions({ transfer: { allowed: () => true } });
    const target = { ...control.draftTarget!, viewer: "other-account" };
    const store = usePullRequestReviewDrafts.getState();
    store.receive(KEY, target, {
      summary: "Private received text",
      event: "comment",
      comments: [
        {
          path: "src/a.ts",
          body: "Line note",
          headSha: target.headSha,
          subjectType: "line",
          side: "right",
          line: 1,
        },
      ],
    });
    const sheet = usePullRequestReviewDraft(control);
    expect(sheet).toMatchObject({ access: "hidden", summary: "", comments: 0, discardLocal: null });
    sheet.adopt();
    sheet.setSummary("Other");
    expect(selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY).summary).toBe(
      "Private received text",
    );
  });

  it("can safely discard a received verdict after the node loses transfer support", () => {
    const supported = screenActions({ transfer: { allowed: () => true } });
    const store = usePullRequestReviewDrafts.getState();
    store.receive(KEY, supported.draftTarget!, { summary: "", comments: [], event: "approve" });
    expect(usePullRequestReviewDraft(supported).discardLocal).toBeNull();
    const current = screenActions();
    const sheet = usePullRequestReviewDraft(current);
    sheet.submit(vi.fn());
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    sheet.setSummary("Keep this edit");
    sheet.discardLocal?.();
    const stale = screenActions({ readsStillCurrent: () => false });
    usePullRequestReviewDraft(stale).discardLocal?.();
    expect(usePullRequestReviewDraft(current).summary).toBe("Keep this edit");
    usePullRequestReviewDraft(current).discardLocal?.();
    expect(usePullRequestReviewDrafts.getState().draftsByKey[KEY]).toBeUndefined();
    expect(usePullRequestReviewDraft(current).discardLocal).toBeNull();
  });

  it("requires explicit adoption of an older local draft and checks the exact text at adoption", () => {
    const store = usePullRequestReviewDrafts.getState();
    store.setSummary(KEY, "Legacy");
    const control = screenActions();
    const sheet = usePullRequestReviewDraft(control);
    expect(sheet).toMatchObject({ access: "legacy", summary: "Legacy" });
    sheet.setSummary("Unauthorized edit");
    expect(selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY).summary).toBe("Legacy");
    sheet.submit(vi.fn());
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    store.setSummary(KEY, "Changed elsewhere");
    sheet.adopt();
    expect(usePullRequestReviewDraft(control).access).toBe("legacy");
    usePullRequestReviewDraft(control).adopt();
    expect(usePullRequestReviewDraft(control)).toMatchObject({
      access: "ready",
      summary: "Changed elsewhere",
    });
  });

  it("never sends an edit made after the approval alert opened or during dispatch", async () => {
    const control = screenActions();
    const store = usePullRequestReviewDrafts.getState();
    store.setSummary(KEY, "First", control.draftTarget);
    const confirmed = selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY);
    store.setSummary(KEY, "Second", control.draftTarget);
    control.submitReview(confirmed, vi.fn(), "approve");
    const next = selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY);
    control.submitReview(next, vi.fn(), "approve");
    store.setSummary(KEY, "Third", control.draftTarget);
    await Promise.resolve();
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    const done = vi.fn();
    control.submitReview(
      selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY),
      done,
      "approve",
    );
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(hoisted.submitChangeRequestReview).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ event: "approve", body: "Third" }),
    );
  });

  it("requires the verified revision and an explicit submit for a received draft", async () => {
    const transfer = { projectId: ProjectId.make("app"), allowed: () => true };
    const current = screenActions({ transfer });
    const target = current.transfer!.target;
    usePullRequestReviewDrafts.getState().receive(KEY, target, {
      summary: "Review from the other device",
      event: "comment",
      comments: [],
    });
    const done = vi.fn();
    const stale = screenActions({ transfer, detail: { ...DETAIL, baseRefName: "other" } });
    usePullRequestReviewDraft(stale).submit(done);
    await Promise.resolve();
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    usePullRequestReviewDraft(current).submit(done);
    await vi.waitFor(() => expect(done).toHaveBeenCalledOnce());
    expect(hoisted.submitChangeRequestReview).toHaveBeenCalledWith(
      expect.objectContaining({ transferTarget: target, body: "Review from the other device" }),
    );
  });

  it("re-renders the review sheet on a keystroke, and nothing the screen reads", () => {
    const control = screenActions();
    const screenSelectors = hoisted.selectors.splice(0);
    const before = usePullRequestReviewDrafts.getState();
    before.setSummary(KEY, "L");
    const after = usePullRequestReviewDrafts.getState();
    // The store re-renders a subscriber whose selection changed (Object.is).
    for (const select of screenSelectors) expect(select(after)).toBe(select(before));

    expect(usePullRequestReviewDraft(control).summary).toBe("L");
    const sheetSelectors = hoisted.selectors.splice(0);
    after.setSummary(KEY, "Lo");
    const typed = usePullRequestReviewDrafts.getState();
    expect(sheetSelectors.some((select) => select(typed) !== select(after))).toBe(true);
  });

  it("keeps the draft and blocks an open confirmation if reads change before dispatch", async () => {
    const store = usePullRequestReviewDrafts.getState();
    store.setSummary(KEY, "Please wait", screenActions().draftTarget);
    const stillCurrent = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const draft = usePullRequestReviewDraft(screenActions({ readsStillCurrent: stillCurrent }));
    const done = vi.fn();
    draft.submit(done);
    await vi.waitFor(() => expect(stillCurrent).toHaveBeenCalledTimes(2));
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
    expect(selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY).summary).toBe(
      "Please wait",
    );
  });

  it("keeps saved data read only despite a connected machine and cached viewer", async () => {
    const done = vi.fn();
    const control = screenActions({
      freshness: { state: "checking", savedAt: 5, message: "Refreshing…" },
    });
    expect(control.blockedReason).toBe("Refreshing…");
    const draft = usePullRequestReviewDraft(control);
    draft.submit(done);
    await Promise.resolve();
    expect(hoisted.submitChangeRequestReview).not.toHaveBeenCalled();
    expect(done).not.toHaveBeenCalled();
  });

  it("sends the sheet's draft with the verdict it picked, and clears it once the host accepts", async () => {
    const store = usePullRequestReviewDrafts.getState();
    store.setSummary(KEY, "Looks good", screenActions().draftTarget);
    store.setEvent(KEY, "approve", screenActions().draftTarget);
    const draft = usePullRequestReviewDraft(screenActions());
    expect(draft).toMatchObject({ summary: "Looks good", event: "approve" });

    const onDone = vi.fn();
    draft.submit(onDone);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(hoisted.submitChangeRequestReview).toHaveBeenCalledWith(
      expect.objectContaining({
        cwd: "/repo",
        reference: "42",
        event: "approve",
        body: "Looks good",
        expectedHeadSha: "abc1234",
      }),
    );
    expect(selectReviewDraft(usePullRequestReviewDrafts.getState(), KEY).summary).toBe("");
  });
});

describe("an edit of the pull request", () => {
  it.each([
    { kind: "edit", title: "Pull requests on the phone" },
    { kind: "labels", add: ["phone"], remove: [] },
    { kind: "reviewers", add: ["octocat"], remove: [] },
  ] as const)("reads the detail again after changing $kind", async (action) => {
    hoisted.refreshPullRequestReads.mockClear();
    const onDone = vi.fn();
    screenActions().runUpdate(action, "Saved.", onDone);
    await vi.waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
    expect(hoisted.updateChangeRequest).toHaveBeenLastCalledWith({
      cwd: "/repo",
      reference: "42",
      action,
    });
    expect(hoisted.refreshPullRequestReads).toHaveBeenCalledWith(
      expect.objectContaining({ scope: expect.objectContaining({ detail: true }) }),
    );
  });
});
