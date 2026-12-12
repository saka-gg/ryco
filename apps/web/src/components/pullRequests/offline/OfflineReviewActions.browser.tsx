import "~/index.css";
import { parsePatchFiles } from "@pierre/diffs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import { cleanup, render } from "vitest-browser-react";
import { EnvironmentId } from "@ryco/contracts";
import {
  editReviewShelf,
  type ReviewChange,
} from "@ryco/client-runtime/state/pull-request-review/offlineReviewShelf";
import {
  createOfflineReview,
  type OfflineReview,
} from "@ryco/client-runtime/state/pull-request-review/offlineReview";
import { OfflineReviews as OfflineReviewActions } from "./OfflineReviews";

const state = vi.hoisted(() => ({
  version: 1,
  authorized: true,
  connected: true,
  shell: {},
  events: new EventTarget(),
  detail: vi.fn(),
  activity: vi.fn(),
}));
const id = EnvironmentId.make("node-a");
const detail = {
  headSha: "f".repeat(40),
  baseSha: "b".repeat(40),
  baseRefName: "main",
  provider: "github",
  number: 3,
  changedFiles: 1,
  url: "https://github.invalid/team/repo/pull/3",
  title: "Fixture change",
};
const activity = {
  viewer: { login: "reader" },
  provider: detail.provider,
  number: 3,
  headSha: detail.headSha,
};
const patch =
  "diff --git a/file b/file\n--- a/file\n+++ b/file\n@@ -0,0 +1,2 @@\n+<img src=x onerror=alert()>\n+https://example.invalid/\n";
const fileDiff = parsePatchFiles(patch, "test")[0]?.files[0];
if (!fileDiff) throw new Error("Missing test patch");
const files = {
  headSha: detail.headSha,
  rawPatch: patch,
  files: [
    {
      fileDiff,
      path: "file",
      previousPath: null,
      additions: 2,
      deletions: 0,
      renderKey: "file",
      startsCollapsed: false,
      status: "modified",
      tier: "source",
    },
  ],
  paths: ["file"],
  byPath: new Map(),
  tree: [],
  status: "ready",
  isFetching: false,
  error: null,
} as const;
let rows: readonly OfflineReview[] = [];
const emit = () => state.events.dispatchEvent(new Event("change"));
const scope = {
  key: "account:one",
  label: "One",
  id,
  read: vi.fn(async () => rows),
  edit: vi.fn(async (change: ReviewChange) => {
    const next = editReviewShelf(rows, id, change);
    if (!next) return false;
    rows = next;
    emit();
    return true;
  }),
};

vi.mock("./reviewStorage", () => ({
  currentReviewStore: () => (state.authorized ? scope : null),
  reviewStores: () => (state.authorized ? [scope] : []),
  reviewStoreKey: () => (state.authorized ? "account" : "[]"),
  subscribeReviewStores: (f: () => void) => {
    state.events.addEventListener("change", f);
    return () => state.events.removeEventListener("change", f);
  },
}));
vi.mock("~/env", async (load) => ({
  ...(await load<typeof import("~/env")>()),
  isHostedHubMode: () => true,
}));
vi.mock("~/hostedHub/capabilities", () => ({
  readHostedRpcCapability: () => ({ allowed: state.authorized }),
  useHostedRpcCapability: () => ({ allowed: state.authorized }),
  readHostedSessionGeneration: () => state.version,
}));
vi.mock("@ryco/client-runtime/rpc", () => ({
  getWsConnectionStatusForEnvironment: () => ({ phase: state.connected ? "connected" : "closed" }),
}));
vi.mock("~/environments/runtime", () => {
  const connection = {
    sessionReadiness: { read: () => true },
    shellSnapshotReadiness: { read: () => state.shell },
  };
  return { readEnvironmentConnection: () => connection };
});
vi.mock("~/rpc/sourceControlAtoms", () => ({
  changeRequestDetailBinding: { refreshAsync: state.detail },
  changeRequestActivityBinding: { refreshAsync: state.activity },
}));
vi.mock("../PullRequestsPageContext", () => ({
  usePullRequestsPage: () => ({
    model: { environmentId: id, cwd: "/repo" },
    repository: { environmentId: id, projectId: "repo" },
    nav: { search: {} },
  }),
  usePullRequestSelection: () => ({
    detail: { data: detail },
    activity: { data: activity },
    number: 3,
    reference: "3",
  }),
}));

const button = (name: string | RegExp) => page.getByRole("button", { name });
beforeEach(() => {
  vi.clearAllMocks();
  state.detail.mockResolvedValue({ data: detail });
  state.activity.mockResolvedValue({ data: activity });
  state.authorized = true;
  state.connected = true;
  rows = [];
});
afterEach(async () => {
  await cleanup();
});

describe("offline PR copies", () => {
  it("saves only on request, reads literal patch text disconnected and removes without RPC", async () => {
    await render(
      <>
        <OfflineReviewActions files={files} />
        <OfflineReviewActions />
      </>,
    );
    expect(state.detail).not.toHaveBeenCalled();
    await button("Save patch offline").click();
    await expect.element(page.getByText("Saved on this device for seven days.")).toBeVisible();
    expect(state.detail).toHaveBeenCalledWith({
      environmentId: id,
      cwd: "/repo",
      reference: "3",
      fullContent: true,
    });
    expect(rows).toEqual([
      expect.objectContaining({
        viewer: "reader",
        patch,
        headSha: detail.headSha,
        baseSha: detail.baseSha,
      }),
    ]);
    state.connected = false;
    await button("Saved reviews").click();
    await button(/#3 · Fixture change/).click();
    await expect.element(page.getByLabelText("Saved patch")).toBeVisible();
    expect(page.getByLabelText("Saved patch").element().textContent).toBe(patch);
    expect(document.querySelector("pre img, pre a")).toBeNull();
    await button("All saved reviews").click();
    await button("Remove saved copy of Fixture change").click();
    await expect.element(page.getByText(/Save a complete patch from Files/)).toBeVisible();
    expect(state.detail).toHaveBeenCalledTimes(1);
    expect(state.activity).toHaveBeenCalledTimes(1);
    expect(rows).toEqual([]);
  });
  it("blocks changed viewer and base, and does not commit after a session replacement", async () => {
    await render(<OfflineReviewActions files={files} />);
    state.activity.mockResolvedValueOnce({ data: { ...activity, viewer: { login: "another" } } });
    await button("Save patch offline").click();
    await expect.element(page.getByText(/Review changed/)).toBeVisible();
    state.detail.mockResolvedValueOnce({ data: { ...detail, baseSha: "9".repeat(40) } });
    await button("Save patch offline").click();
    await expect.element(page.getByText(/Review changed/)).toBeVisible();
    state.activity.mockImplementationOnce(async () => {
      state.version++;
      return { data: activity };
    });
    await button("Save patch offline").click();
    await expect.element(button("Save patch offline")).toBeEnabled();
    state.activity.mockImplementationOnce(async () => {
      // The exact same connection reconnected and accepted a new shell.
      state.shell = {};
      return { data: activity };
    });
    await button("Save patch offline").click();
    await expect.element(button("Save patch offline")).toBeEnabled();
    expect(state.detail).toHaveBeenCalledTimes(4);
    expect(scope.edit).not.toHaveBeenCalled();
  });
  it("checks a stale route against the server before deleting a newer copy and closes on revocation", async () => {
    const newer = { ...detail, baseSha: "9".repeat(40) };
    rows = [
      createOfflineReview(
        { ...newer, environmentId: id, projectId: "repo", cwd: "/repo", viewer: "reader" },
        detail.title,
        patch,
      )!,
    ];
    state.detail.mockResolvedValue({ data: newer });
    await render(
      <>
        <OfflineReviewActions files={files} />
        <OfflineReviewActions />
      </>,
    );
    await vi.waitFor(() => expect(state.detail).toHaveBeenCalledTimes(1));
    await button("Saved reviews").click();
    await button(/#3 · Fixture change/).click();
    await expect.element(page.getByLabelText("Saved patch")).toBeVisible();
    expect(scope.edit).not.toHaveBeenCalled();
    state.authorized = false;
    emit();
    await vi.waitFor(() => expect(document.querySelector("pre, [role=dialog]")).toBeNull());
  });
  it("removes the previous account's other PRs only in the verified checkout", async () => {
    const saved = (number: number, cwd: string) =>
      createOfflineReview(
        {
          ...detail,
          number,
          url: `https://github.invalid/team/repo/pull/${number}`,
          environmentId: id,
          projectId: "repo",
          cwd,
          viewer: "previous",
        },
        detail.title,
        patch,
      )!;
    const otherCheckout = saved(2, "/worktree");
    rows = [saved(1, "/repo"), saved(2, "/repo"), otherCheckout];
    await render(<OfflineReviewActions files={files} />);
    await vi.waitFor(() => expect(rows).toEqual([otherCheckout]));
    expect(state.detail).toHaveBeenCalledTimes(1);
    expect(state.activity).toHaveBeenCalledTimes(1);
    expect(scope.edit).toHaveBeenCalledTimes(2);
  });
  it("checks parsed file count against both the displayed and refreshed full detail", async () => {
    const screen = await render(<OfflineReviewActions files={files} />);
    await expect.element(button("Save patch offline")).toBeVisible();
    state.detail.mockResolvedValueOnce({ data: { ...detail, changedFiles: 2 } });
    await button("Save patch offline").click();
    await expect.element(page.getByText(/Review changed/)).toBeVisible();
    expect(scope.edit).not.toHaveBeenCalled();
    await screen.rerender(
      <OfflineReviewActions files={{ ...files, files: [...files.files, ...files.files] }} />,
    );
    expect(document.querySelector("button")).toBeNull();
  });
  it("still parses GitLab files but excludes a partial comparison from saved reviews", async () => {
    const rawPatch = "# GitLab omitted changes from this comparison.\n" + patch;
    expect(parsePatchFiles(rawPatch, "test").flatMap((page) => page.files)).toHaveLength(1);
    await render(<OfflineReviewActions files={{ ...files, rawPatch }} />);
    expect(document.querySelector("button")).toBeNull();
    expect(scope.edit).not.toHaveBeenCalled();
  });
  it("does not offer an old or provisional patch", async () => {
    const screen = await render(<OfflineReviewActions files={files} />);
    await expect.element(button("Save patch offline")).toBeVisible();
    await screen.rerender(
      <>
        <OfflineReviewActions files={{ ...files, headSha: "a".repeat(40) }} />
        <OfflineReviewActions files={{ ...files, isFetching: true }} />
      </>,
    );
    expect(document.querySelector("button")).toBeNull();
  });
});
