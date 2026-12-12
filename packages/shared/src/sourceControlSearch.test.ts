import { Option } from "effect";
import { describe, expect, it } from "vite-plus/test";
import type { SourceControlIssueSummary } from "@ryco/contracts";
import {
  explorerSearchResults,
  explorerSearchNotice,
  planExplorerSearch,
  searchSourceControlSummaries,
  type ExplorerSummary,
} from "./sourceControlSearch.ts";

const summaries: SourceControlIssueSummary[] = [
  {
    provider: "github",
    number: 42 as any,
    title: "Remove stale todos_manager.html" as any,
    url: "u" as any,
    state: "open",
    updatedAt: Option.none(),
  },
  {
    provider: "github",
    number: 41 as any,
    title: "remote-install.sh shows wrong port" as any,
    url: "u" as any,
    state: "open",
    updatedAt: Option.none(),
  },
  {
    provider: "github",
    number: 40 as any,
    title: "AK-47 keychain canvas position not calibrated" as any,
    url: "u" as any,
    state: "open",
    updatedAt: Option.none(),
  },
];

describe("searchSourceControlSummaries", () => {
  it("returns all when query is empty", () => {
    expect(searchSourceControlSummaries(summaries, "")).toEqual(summaries);
  });
  it("matches by number", () => {
    const result = searchSourceControlSummaries(summaries, "42");
    expect(result[0]?.number).toBe(42);
  });
  it("matches title substring", () => {
    const result = searchSourceControlSummaries(summaries, "todos_manager");
    expect(result[0]?.number).toBe(42);
  });
  it("ranks prefix matches above substring matches", () => {
    const more = [
      ...summaries,
      {
        provider: "github" as const,
        number: 1 as any,
        title: "ak-47 followup" as any,
        url: "u" as any,
        state: "open" as const,
        updatedAt: Option.none(),
      },
    ];
    const result = searchSourceControlSummaries(more, "ak-47");
    expect(result[0]?.number).toBe(1);
  });
});

describe("Explorer repository search", () => {
  const items = Array.from({ length: 100 }, (_, i): ExplorerSummary => ({
    number: i + 1,
    title: i === 1 ? "Fix bug" : "Unrelated",
    state: "open",
    provider: "github",
  }));
  const query = { items, query: "bug", settledQuery: "bug", state: "open" as const };

  it("lets a reader expand beyond the first hundred and prefers updated remote duplicates", () => {
    const initial = planExplorerSearch(query);
    expect(initial.canSearchAll).toBe(true);
    expect(initial.searchHost).toBe(false);
    const plan = planExplorerSearch({ ...query, searchAll: true });
    const remote: ExplorerSummary[] = [
      { provider: "github", number: 2, title: "Bug fix updated", state: "open" },
      { provider: "github", number: 101, title: "Older issue", state: "open" },
      { provider: "github", number: 102, title: "Already closed", state: "closed" },
    ];
    expect(explorerSearchResults(initial, remote, "open")).toEqual(initial.local);
    expect(explorerSearchResults(plan, remote, "open")).toEqual(remote.slice(0, 2));
    expect(explorerSearchResults(plan, null, "open")).toEqual(initial.local);
  });

  it("keeps an expanded search across a first-page refresh without duplicate rows", () => {
    const remote = Array.from({ length: 50 }, (_, index): ExplorerSummary => ({
      number: 101 + index,
      title: "Bug fix",
      state: "open",
      provider: "github",
    }));
    const firstPage = [...remote.slice(0, 1), ...items.slice(0, 99)];
    const refreshed = planExplorerSearch({ ...query, items: firstPage, searchAll: true });
    const combined = explorerSearchResults(refreshed, remote, "open");
    expect(combined).toHaveLength(51);
    expect(combined.filter((entry) => entry.number === 101)).toHaveLength(1);
    expect(explorerSearchNotice(refreshed, remote, "open")).toContain("up to 50");
  });

  it("never renders the previous query's results during a debounce or after clearing", () => {
    for (const text of ["keyboard", "", "a"]) {
      const plan = planExplorerSearch({ ...query, query: text, searchAll: true });
      expect(plan.searchHost).toBe(false);
      expect(explorerSearchResults(plan, items, "open")).toBe(plan.local);
    }
  });

  it("checks the selected state before deciding whether there is a local hit", () => {
    const plan = planExplorerSearch({ ...query, state: "merged" });
    expect(plan.searchHost).toBe(true);
    const merged = { provider: "github", number: 200, title: "Fix bug", state: "merged" as const };
    expect(explorerSearchResults(plan, [...items, merged], "merged")).toEqual([merged]);
  });

  it("drops local matches that the server reports in another state", () => {
    const plan = planExplorerSearch({ ...query, searchAll: true });
    const closed = { provider: "github", number: 2, title: "Fix bug", state: "closed" as const };
    expect(explorerSearchResults(plan, [closed], "open")).toEqual([]);
  });
});
