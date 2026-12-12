import {
  buildWebReviewLink,
  reviewRevisionStatus,
} from "@ryco/client-runtime/state/pull-request-review";
import { parseRouterSearch, stringifyRouterSearch } from "../../lib/routerSearch";
import { describe, expect, it } from "vitest";

import {
  parsePullRequestsSearch,
  resolvePullRequestsTab,
  selectPullRequestSearch,
} from "./pullRequestsSearch";

describe("parsePullRequestsSearch", () => {
  it("round-trips a review through the router and clears its revision on PR switch", () => {
    const link = buildWebReviewLink(
      {
        environmentId: "node",
        projectId: "true",
        number: 5,
        file: "null",
        line: 7,
        tab: "files",
        headSha: "1".repeat(40),
        baseSha: "b".repeat(40),
        baseRefName: "2026",
        side: "left",
      },
      "https://hub.example.org",
    );
    const search = parsePullRequestsSearch(parseRouterSearch(new URL(link!).search));
    expect(search).toEqual({
      env: "node",
      project: "true",
      pr: 5,
      tab: "files",
      reviewHead: "1".repeat(40),
      reviewBase: "b".repeat(40),
      reviewTarget: "2026",
      file: "null",
      line: 7,
      side: "left",
    });
    expect(selectPullRequestSearch(search, 7)).toEqual({
      env: "node",
      project: "true",
      pr: 7,
      tab: "files",
    });
  });

  it("keeps defaults out of the parsed search", () => {
    expect(parsePullRequestsSearch({ tab: "conversation", state: "open" })).toEqual({});
  });

  it.each([
    "reviewHead=oops",
    "reviewHead=abcdef1&reviewHead=abcdef1",
    "reviewHead=abcdef1&reviewBase=oops",
    "reviewHead=abcdef1&reviewBase=1234567&reviewBase=abcdef1",
    "reviewHead=abcdef1&reviewTarget=null",
    "reviewHead=abcdef1&reviewTarget=main&reviewTarget=other",
    "reviewHead=abcdef1&commit=",
    "reviewHead=abcdef1&tab=unknown",
    "reviewHead=abcdef1&file=%20path.ts",
    "reviewHead=abcdef1&line=4",
    "reviewHead=abcdef1&file=path.ts&line=2&line=4",
    "reviewHead=abcdef1&file=path.ts&line=2&side=unknown",
    "reviewBase=",
  ])("keeps an invalid position blocked through URL rewrites and tab changes (%s)", (query) => {
    const search = parsePullRequestsSearch(
      parseRouterSearch(`?env=node&project=repo&pr=5&${query}`),
    );
    const current = { headSha: "abcdef1", baseSha: "1234567", baseRefName: "main" };
    expect(reviewRevisionStatus(search, current)).toBe("changed");
    const next = parsePullRequestsSearch(
      parseRouterSearch(stringifyRouterSearch({ ...search, tab: "checks" })),
    );
    expect(reviewRevisionStatus(next, current)).toBe("changed");
    expect(reviewRevisionStatus(selectPullRequestSearch(next, 6), current)).toBe("none");
  });

  it("does not pick the first PR of an ambiguous review link", () => {
    const raw = parseRouterSearch("?env=node&project=repo&pr=5&pr=8&reviewHead=abcdef1");
    expect(parsePullRequestsSearch(raw).pr).toBeUndefined();
  });

  it("accepts a pinned Files link with explicit right side and keeps ordinary URLs tolerant", () => {
    const query = "?env=node&project=repo&pr=5&tab=files&file=f&line=2";
    const search = parsePullRequestsSearch(
      parseRouterSearch(query + "&reviewHead=ABCDEF1&side=right"),
    );
    expect(reviewRevisionStatus(search, { headSha: "abcdef1" })).toBe("current");
    expect(search.line).toBe(2);
    const ordinary = parsePullRequestsSearch(parseRouterSearch(query + "&commit=bad&side=bad"));
    expect(ordinary).toEqual({
      env: "node",
      project: "repo",
      pr: 5,
      tab: "files",
      file: "f",
      line: 2,
    });
  });

  it("parses a deep link to a review thread in a commit-scoped diff", () => {
    expect(
      parsePullRequestsSearch({
        env: "env-1",
        project: "project-1",
        pr: "703",
        tab: "files",
        state: "all",
        commit: "ABCDEF1",
        file: "apps/web/src/index.css",
        thread: "PRRT_kwDO",
      }),
    ).toEqual({
      env: "env-1",
      project: "project-1",
      pr: 703,
      tab: "files",
      state: "all",
      commit: "abcdef1",
      file: "apps/web/src/index.css",
      thread: "PRRT_kwDO",
    });
  });

  it("drops invalid values", () => {
    expect(
      parsePullRequestsSearch({
        pr: "-3",
        tab: "nope",
        state: "draft",
        q: "   ",
        commit: "not-a-sha",
      }),
    ).toEqual({});
  });

  it("ignores PR-scoped params without a selected PR", () => {
    expect(parsePullRequestsSearch({ file: "a.ts", commit: "abcdef12", thread: "t" })).toEqual({});
  });

  it("parses list filters and line reveals", () => {
    expect(
      parsePullRequestsSearch({
        only: "review",
        label: ["b", "a", "a"],
        sort: "updated",
        pr: 5,
        file: "x.ts",
        line: "12",
        side: "left",
        job: "123",
      }),
    ).toEqual({
      only: "review",
      label: ["a", "b"],
      sort: "updated",
      pr: 5,
      file: "x.ts",
      line: 12,
      side: "left",
      job: "123",
    });
    expect(
      parsePullRequestsSearch({ sort: "readiness", pr: 5, file: "x", line: 3, side: "right" }),
    ).toEqual({ pr: 5, file: "x", line: 3 });
  });

  it("drops PR-scoped params when switching pull requests", () => {
    expect(
      selectPullRequestSearch(
        { q: "x", only: "mine", pr: 1, tab: "files", file: "a", line: 2, thread: "t", job: "j" },
        2,
      ),
    ).toEqual({ q: "x", only: "mine", pr: 2, tab: "files" });
    expect(selectPullRequestSearch({ pr: 1, tab: "checks" }, undefined)).toEqual({});
  });

  it("accepts numeric pr values from the router", () => {
    expect(parsePullRequestsSearch({ pr: 12 })).toEqual({ pr: 12 });
    expect(resolvePullRequestsTab({ pr: 12 })).toBe("conversation");
  });

  it("reads the all-repositories scope and keeps it across pull requests", () => {
    expect(parsePullRequestsSearch({ scope: "all", env: "e", project: "p", pr: 3 })).toEqual({
      scope: "all",
      env: "e",
      project: "p",
      pr: 3,
    });
    expect(parsePullRequestsSearch({ scope: "foo" })).toEqual({});
    expect(selectPullRequestSearch({ scope: "all", env: "e", pr: 3, tab: "files" }, 4)).toEqual({
      scope: "all",
      env: "e",
      pr: 4,
      tab: "files",
    });
  });
});
