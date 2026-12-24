import { derivePullRequestSelectionChecks } from "@ryco/client-runtime/state/pull-request-review";
import { EnvironmentId, type SourceControlChangeRequestDetail } from "@ryco/contracts";
import { getChangeRequestHostCapabilities } from "@ryco/shared/changeRequestHostCapabilities";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";

// The pull request screen's rows feed a list of native Markdown views: new
// rows re-render every visible one. The reads around the rows' data are new
// objects on every render, so the rows must be keyed on the data itself. Run
// as a plain function over a `useMemo` that keeps its last value across calls
// the way React keeps it across renders (no React renderer exists here).

const hoisted = vi.hoisted(() => ({
  memos: [] as Array<{ deps: ReadonlyArray<unknown>; value: unknown }>,
  index: 0,
  rows: [] as SourceControlChangeRequestDetail[],
  empty: [],
  fetching: false,
  live: true,
  activityError: null as Error | null,
  requestFreshList: vi.fn(),
}));

vi.mock("react", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react")>();
  return {
    ...actual,
    useMemo: <T>(factory: () => T, deps: ReadonlyArray<unknown>): T => {
      const slot = hoisted.index++;
      const kept = hoisted.memos[slot];
      if (
        kept !== undefined &&
        kept.deps.length === deps.length &&
        kept.deps.every((dep, index) => Object.is(dep, deps[index]))
      ) {
        return kept.value as T;
      }
      const value = factory();
      hoisted.memos[slot] = { deps, value };
      return value;
    },
  };
});
vi.mock("../../connection/useEnvironmentApi", () => ({ useEnvironmentApi: () => undefined }));
vi.mock("@ryco/mobile-core/connection/hostedConnectionScopes", () => ({
  mobileHostedConnectionScopes: { retain: () => () => undefined },
}));
vi.mock("./usePullRequestLiveChecks", () => ({ usePullRequestLiveChecks: () => undefined }));
vi.mock("../../rpc/pullRequestAtoms", () => ({
  pullRequestListQuery: "list",
  requestFreshPullRequestList: hoisted.requestFreshList,
}));
vi.mock("../../rpc/useMobileQuery", () => ({
  useMobileQuery: (_query: unknown, input: { involvement?: string }) => ({
    data: input.involvement ? hoisted.empty : hoisted.rows,
    error: input.involvement === "authored" ? hoisted.activityError : null,
    isLoading: false,
    isFetching: hoisted.fetching,
    savedAt: null,
    fromCurrentSession: hoisted.live,
  }),
}));
vi.mock("../../rpc/sourceControlAtoms", () => ({}));
vi.mock("../../state/threadsRuntime", () => ({}));

import { usePullRequestDetailItems, usePullRequestList } from "./usePullRequestData";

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
  body: "Adds the pull request screens.",
  comments: [],
  truncated: false,
} as SourceControlChangeRequestDetail;
const CHECKS = derivePullRequestSelectionChecks(DETAIL, null);
const CAPABILITIES = getChangeRequestHostCapabilities("github");

/** One render's inputs: every read result is a fresh object, as the hooks return them. */
function render(tab: "conversation" | "checks" = "conversation") {
  hoisted.index = 0;
  const read = <T>(data: T) => ({
    data,
    isLoading: false,
    isFetching: false,
    error: null,
    savedAt: null,
    isCurrent: true,
    fromCurrentSession: true,
    refetch: async () => ({ data }),
  });
  return usePullRequestDetailItems({
    tab,
    hostName: "GitHub",
    hostKnown: true,
    pullRequest: {
      detail: read(DETAIL),
      activity: read(null),
      capabilities: CAPABILITIES,
      checks: CHECKS,
    },
    diff: { status: "waiting", files: null, error: null },
  });
}

describe("usePullRequestDetailItems", () => {
  it("keeps the rows while the data under them is the same", () => {
    const first = render();
    expect(first.some((item) => item.kind === "description")).toBe(true);
    expect(render()).toBe(first);
  });

  it("derives them again when what they show changes", () => {
    const conversation = render();
    expect(render("checks")).not.toBe(conversation);
  });
});

describe("usePullRequestList", () => {
  function list(q?: string) {
    hoisted.index = 0;
    return usePullRequestList({
      environmentId: EnvironmentId.make("machine"),
      cwd: "/repo",
      provider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
      filters: { q },
    });
  }

  it("keeps ranked rows through unrelated renders and flags old reads through reconnect and failure", () => {
    hoisted.rows = [DETAIL];
    const first = list();
    expect(first.screen.items.length).toBeGreaterThan(0);
    expect(first.refreshNotice).toBeNull();
    expect(list().screen).toBe(first.screen);
    expect(hoisted.requestFreshList).not.toHaveBeenCalled();
    first.refresh();
    expect(hoisted.requestFreshList.mock.calls.map(([input]) => input.involvement)).toEqual([
      undefined,
      "authored",
      "review-requested",
    ]);
    hoisted.live = false;
    hoisted.fetching = true;
    const pending = list();
    expect(pending.screen).toBe(first.screen);
    expect(pending.refreshNotice).toContain("Checking");
    hoisted.fetching = false;
    hoisted.live = true;
    hoisted.activityError = new Error("Offline");
    expect(list().refreshNotice).toContain("Couldn’t refresh");
    hoisted.activityError = null;
    const current = list();
    expect(current.refreshNotice).toBeNull();
    expect(list("no match").screen.items).toHaveLength(0);
    hoisted.rows = [{ ...DETAIL, title: "Different PR title" }];
    expect(list().screen).not.toBe(current.screen);
  });
});
