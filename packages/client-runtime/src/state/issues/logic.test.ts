import { ProjectId, type IssueSummary, type LocalTaskLink } from "@ryco/contracts";
import { LocalTaskLink as LocalTaskLinkSchema } from "@ryco/contracts/local-tasks";
import { Option } from "effect";
import * as Schema from "effect/Schema";
import { describe, expect, it } from "vite-plus/test";

import {
  filterIssueRows,
  issueFacets,
  issueRefKey,
  issueTaskLink,
  issueTaskMatch,
  issueTaskNotes,
  issueTaskTitle,
  parseIssueRefKey,
  tasksLinkingIssue,
} from "./logic.ts";

const encodes = Schema.is(LocalTaskLinkSchema);
const projectId = ProjectId.make("project-1");
const otherProjectId = ProjectId.make("project-2");

function issue(overrides: Partial<IssueSummary>): IssueSummary {
  return {
    tracker: "github",
    key: "12",
    displayKey: "#12",
    title: "Fix the carry",
    url: "https://github.com/acme/engine/issues/12",
    state: "open",
    assignees: [],
    labels: [],
    updatedAt: Option.none(),
    ...overrides,
  };
}

const linear = issue({
  tracker: "linear",
  key: "ENG-7",
  displayKey: "ENG-7",
  url: "https://linear.app/acme/issue/ENG-7",
  scope: "ENG",
  assignees: ["Ada"],
  labels: [{ name: "Bug" }],
});

describe("issueTaskLink", () => {
  it("links a repository issue by number and a Jira or Linear issue by key", () => {
    const github = issueTaskLink(issue({}));
    expect(github).toEqual({
      kind: "issue",
      number: 12,
      url: "https://github.com/acme/engine/issues/12",
      title: "Fix the carry",
    });
    expect(encodes(github)).toBe(true);
    const linearLink = issueTaskLink(linear);
    expect(linearLink).toEqual({
      kind: "workItem",
      provider: "linear",
      key: "ENG-7",
      url: "https://linear.app/acme/issue/ENG-7",
      title: "Fix the carry",
    });
    expect(encodes(linearLink)).toBe(true);
  });

  it("refuses a key no task link can hold", () => {
    expect(issueTaskLink(issue({ key: "not-a-number" }))).toBeNull();
    expect(issueTaskLink(issue({ tracker: "jira", key: "lowercase key" }))).toBeNull();
  });
});

describe("tasksLinkingIssue", () => {
  const links = (link: LocalTaskLink | null) => (link ? [link] : []);
  const tasks = [
    { id: "a", projectId, links: links(issueTaskLink(issue({}))) },
    { id: "b", projectId: otherProjectId, links: links(issueTaskLink(issue({}))) },
    { id: "c", projectId: null, links: links(issueTaskLink(linear)) },
    { id: "d", projectId, links: [] },
    {
      id: "external",
      projectId,
      links: links(issueTaskLink(issue({ url: "https://github.com/acme/other/issues/12" }))),
    },
  ];

  it("matches a repository issue only within its project", () => {
    const match = issueTaskMatch(issue({}), projectId);
    expect(match).not.toBeNull();
    expect(tasksLinkingIssue(tasks, match!).map((task) => task.id)).toEqual(["a"]);
  });

  it("keeps ticket keys separate across sites and context paths, and ignores title slugs", () => {
    const jira = (url: string) => ({ ...linear, tracker: "jira" as const, url });
    const rows = [
      {
        id: "a",
        projectId,
        links: links(issueTaskLink(jira("https://a.example/one/browse/ENG-7"))),
      },
      {
        id: "bare",
        projectId,
        links: [{ kind: "workItem" as const, provider: "jira" as const, key: "ENG-7" }],
      },
      ...tasks,
    ];
    const matches = (item: IssueSummary) =>
      tasksLinkingIssue(rows, issueTaskMatch(item, otherProjectId)!).map((t) => t.id);
    expect(matches(jira("https://b.example/one/browse/ENG-7"))).toEqual([]);
    expect(matches(jira("https://a.example/two/browse/ENG-7"))).toEqual([]);
    expect(matches(jira("https://A.example:443/one/browse/ENG-7?ref=web"))).toEqual(["a"]);
    expect(matches({ ...linear, url: "https://linear.app/other/issue/ENG-7" })).toEqual([]);
    expect(matches({ ...linear, url: linear.url + "/renamed" })).toEqual(["c"]);
    expect(issueTaskMatch(jira("invalid"), projectId)).toBeNull();
    expect(issueTaskMatch(jira("https://a.example/browse/ENG-8"), projectId)).toBeNull();
  });

  it("matches a Linear issue in any project", () => {
    const match = issueTaskMatch(linear, projectId);
    expect(tasksLinkingIssue(tasks, match!).map((task) => task.id)).toEqual(["c"]);
  });
});

describe("issue refs", () => {
  it("round-trips through its key", () => {
    expect(issueRefKey({ tracker: "linear", key: "ENG-7" })).toBe("linear:ENG-7");
    expect(parseIssueRefKey("linear:ENG-7")).toEqual({ tracker: "linear", key: "ENG-7" });
    expect(parseIssueRefKey("azure-devops:44")).toEqual({ tracker: "azure-devops", key: "44" });
    expect(parseIssueRefKey("nope:1")).toBeNull();
    expect(parseIssueRefKey("github:")).toBeNull();
  });
});

describe("task text from an issue", () => {
  it("titles the task with the issue's key", () => {
    expect(issueTaskTitle(linear)).toBe("ENG-7 Fix the carry");
  });

  it("carries a Jira or Linear description, not a repository issue's", () => {
    expect(issueTaskNotes({ ...linear, body: "  Steps\n" })).toBe("Steps");
    expect(issueTaskNotes({ ...issue({}), body: "Attached as context" })).toBe("");
    const long = issueTaskNotes({ ...linear, body: "x".repeat(10_000) });
    expect(long.endsWith("(continued at https://linear.app/acme/issue/ENG-7)")).toBe(true);
    expect(long.length).toBeLessThan(7_000);
  });
});

describe("row filters and facets", () => {
  const rows = [
    linear,
    issue({ key: "1", assignees: ["ada"], labels: [{ name: "bug" }], scope: "acme/engine" }),
    issue({ key: "2", labels: [{ name: "docs" }], scope: "acme/engine" }),
  ];

  it("narrows by assignee, label and scope, ignoring case", () => {
    expect(filterIssueRows(rows, {})).toBe(rows);
    expect(filterIssueRows(rows, { assignee: "ADA" }).map((row) => row.key)).toEqual([
      "ENG-7",
      "1",
    ]);
    expect(
      filterIssueRows(rows, { label: "bug", scope: "acme/engine" }).map((row) => row.key),
    ).toEqual(["1"]);
    expect(filterIssueRows(rows, { unassigned: true }).map((row) => row.key)).toEqual(["2"]);
  });

  it("offers the most common values first", () => {
    const facets = issueFacets(rows);
    expect(facets.assignees).toEqual([{ value: "Ada", count: 2 }]);
    expect(facets.labels).toEqual([
      { value: "Bug", count: 2 },
      { value: "docs", count: 1 },
    ]);
    expect(facets.scopes).toEqual([
      { value: "acme/engine", count: 2 },
      { value: "ENG", count: 1 },
    ]);
  });
});
