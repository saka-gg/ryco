import { EnvironmentId } from "@ryco/contracts/base-schemas";
import { describe, expect, it } from "vite-plus/test";

import {
  buildSearchSections,
  searchEmptyState,
  searchNoResultsCopy,
  searchNotice,
  searchQueryOf,
  searchScopeChips,
  searchShowAllLabel,
  searchSourcesLive,
  scopesForFilter,
  SEARCH_EVERYTHING_RESULTS_PER_SCOPE,
  type SearchGroup,
  type SearchResult,
  type SearchScope,
} from "./searchModel.ts";

const TASK = {
  name: "TaskDetail",
  params: { environmentId: EnvironmentId.make("env"), taskId: "t" },
} as const;

function results(scope: SearchScope, count: number): SearchResult[] {
  return Array.from({ length: count }, (_, index) => ({
    key: `${scope}-${index}`,
    scope,
    icon: "bubble.left",
    title: `${scope} ${index}`,
    accessibilityLabel: `${scope} ${index}`,
    route: TASK,
  }));
}

const AVAILABLE = new Set<SearchScope>(["chats", "messages"]);

describe("search scopes", () => {
  it("offers Everything and only the scopes a source serves, in order", () => {
    expect(searchScopeChips(AVAILABLE)).toEqual(["everything", "chats", "messages"]);
    expect(searchScopeChips(new Set(["tasks", "chats"]))).toEqual(["everything", "chats", "tasks"]);
  });

  it("searches every available scope under Everything, one under its chip", () => {
    expect([...scopesForFilter("everything", AVAILABLE)]).toEqual(["chats", "messages"]);
    expect([...scopesForFilter("messages", AVAILABLE)]).toEqual(["messages"]);
    expect([...scopesForFilter("tasks", AVAILABLE)]).toEqual([]);
  });

  it("runs nothing for blank text", () => {
    expect(searchQueryOf("   ")).toBeNull();
    expect(searchQueryOf(" redirect ")).toBe("redirect");
  });
});

describe("buildSearchSections", () => {
  const groups: SearchGroup[] = [
    { scope: "messages", results: results("messages", 5), loading: false },
    { scope: "chats", results: results("chats", 2), loading: false },
    { scope: "pullRequests", results: [], loading: false },
    { scope: "tasks", results: [], loading: true },
  ];

  it("lists scopes in order, trims each under Everything and keeps a loading scope", () => {
    const sections = buildSearchSections(groups, "everything");
    expect(
      sections.map((section) => [section.scope, section.results.length, section.hiddenCount]),
    ).toEqual([
      ["chats", 2, 0],
      ["messages", SEARCH_EVERYTHING_RESULTS_PER_SCOPE, 5 - SEARCH_EVERYTHING_RESULTS_PER_SCOPE],
      ["tasks", 0, 0],
    ]);
    expect(sections[1]?.title).toBe("In messages");
    expect(sections.map(searchShowAllLabel)).toEqual([null, "Show all 5", null]);
  });

  it("lists one scope in full under its chip", () => {
    expect(
      buildSearchSections(groups, "messages").map((section) => [
        section.scope,
        section.results.length,
      ]),
    ).toEqual([["messages", 5]]);
  });
});

describe("searchSourcesLive", () => {
  it("keeps the sources unmounted until the first query, then for the rest of the visit", () => {
    expect(searchSourcesLive(false, null)).toBe(false);
    expect(searchSourcesLive(false, "fix")).toBe(true);
    // Clearing the field keeps them: typing again must not pay their mount twice.
    expect(searchSourcesLive(true, null)).toBe(true);
  });
});

describe("searchEmptyState", () => {
  it("prompts before a query, waits while loading, and says when nothing matched", () => {
    expect(searchEmptyState({ query: null, sections: [] })).toBe("prompt");
    const loading = buildSearchSections(
      [{ scope: "tasks", results: [], loading: true }],
      "everything",
    );
    expect(searchEmptyState({ query: "x", sections: loading })).toBe("searching");
    expect(searchEmptyState({ query: "x", sections: [] })).toBe("no-results");
    const found = buildSearchSections(
      [{ scope: "chats", results: results("chats", 1), loading: false }],
      "everything",
    );
    expect(searchEmptyState({ query: "x", sections: found })).toBeNull();
  });
});

describe("searchNoResultsCopy", () => {
  it("names the scope, and admits what was not searched", () => {
    expect(searchNoResultsCopy({ query: "x", filter: "everything", partial: false }).detail).toBe(
      "Nothing matches “x”.",
    );
    expect(searchNoResultsCopy({ query: "x", filter: "pullRequests", partial: false })).toEqual({
      title: "No results",
      detail: "Nothing matches “x” in PRs.",
    });
    expect(searchNoResultsCopy({ query: "x", filter: "pullRequests", partial: true }).title).toBe(
      "No matches in available results",
    );
  });
});

describe("searchNotice", () => {
  const notice = { savedAt: null, message: "Mac is offline." };
  const empty: SearchGroup = { scope: "pullRequests", results: [], loading: false, notice };
  const found: SearchGroup = { ...empty, results: results("pullRequests", 1) };

  it("speaks for the PRs scope alone, and under Everything only beside its results", () => {
    expect(searchNotice({ query: "x", filter: "pullRequests", groups: [empty] })).toBe(notice);
    expect(searchNotice({ query: "x", filter: "everything", groups: [empty] })).toBeUndefined();
    expect(searchNotice({ query: "x", filter: "everything", groups: [found] })?.message).toBe(
      "Pull requests · Mac is offline.",
    );
    expect(searchNotice({ query: null, filter: "pullRequests", groups: [found] })).toBeUndefined();
  });
});
