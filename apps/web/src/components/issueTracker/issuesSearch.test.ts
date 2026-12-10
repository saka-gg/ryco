import { describe, expect, it } from "vitest";

import { compactIssuesSearch, parseIssuesSearch } from "./issuesSearch";

describe("parseIssuesSearch", () => {
  it("keeps known trackers and states and drops the rest", () => {
    expect(
      parseIssuesSearch({
        project: "project-1",
        tracker: "linear",
        state: "in_progress",
        q: "  carry  ",
        assignee: "ada",
        unassigned: "true",
        label: "bug",
        scope: "ENG",
        issue: "linear:ENG-12",
      }),
    ).toEqual({
      project: "project-1",
      tracker: "linear",
      state: "in_progress",
      q: "carry",
      assignee: "ada",
      unassigned: true,
      label: "bug",
      scope: "ENG",
      issue: "linear:ENG-12",
    });
    expect(parseIssuesSearch({ tracker: "trello", state: "stuck", unassigned: "yes" })).toEqual({});
  });

  it("leaves the default state, empty and oversized text out of the address", () => {
    expect(parseIssuesSearch({ state: "open", q: "   ", label: "x".repeat(201) })).toEqual({});
    expect(compactIssuesSearch({ state: "all", q: undefined, tracker: "github" })).toEqual({
      state: "all",
      tracker: "github",
    });
  });
});
