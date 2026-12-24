import { describe, expect, it } from "vitest";

import {
  applyIssueView,
  isIssueViewActive,
  ISSUE_VIEWS_MAX,
  removeIssueView,
  saveIssueView,
  type IssueView,
} from "./issueViews";

describe("issue views", () => {
  it("saves only the list's filters, and replaces a view of the same name", () => {
    const first = saveIssueView([], {
      id: "v1",
      name: "  My bugs ",
      search: {
        env: "other",
        project: "p1",
        issue: "linear:ENG-1",
        label: "bug",
        assignee: "ada",
        state: "all",
      },
    });
    expect(first).toEqual([
      { id: "v1", name: "My bugs", search: { label: "bug", assignee: "ada", state: "all" } },
    ]);
    const replaced = saveIssueView(first, { id: "v2", name: "my BUGS", search: { label: "bug" } });
    expect(replaced).toEqual([{ id: "v1", name: "my BUGS", search: { label: "bug" } }]);
    expect(saveIssueView(first, { id: "v3", name: "   ", search: {} })).toBe(first);
  });

  it("applies a view on the current project and issue, dropping anything unknown", () => {
    const view: IssueView = {
      id: "v1",
      name: "Linear in progress",
      search: {
        tracker: "linear",
        state: "in_progress",
        env: "other",
        project: "elsewhere",
        bogus: "x",
      },
    };
    const applied = applyIssueView(
      { env: "node1", project: "p1", issue: "github:3", q: "old" },
      view,
    );
    expect(applied).toEqual({
      env: "node1",
      project: "p1",
      issue: "github:3",
      tracker: "linear",
      state: "in_progress",
    });
    expect(isIssueViewActive(applied, view)).toBe(true);
    expect(isIssueViewActive({ ...applied, label: "bug" }, view)).toBe(false);
  });

  it("keeps at most the cap, newest first, and removes by id", () => {
    let views: ReadonlyArray<IssueView> = [];
    for (let index = 0; index < ISSUE_VIEWS_MAX + 2; index += 1) {
      views = saveIssueView(views, { id: `v${index}`, name: `View ${index}`, search: {} });
    }
    expect(views).toHaveLength(ISSUE_VIEWS_MAX);
    expect(views[0]?.id).toBe(`v${ISSUE_VIEWS_MAX + 1}`);
    expect(removeIssueView(views, views[0]!.id)).toHaveLength(ISSUE_VIEWS_MAX - 1);
  });
});
