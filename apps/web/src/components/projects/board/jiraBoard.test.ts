import { describe, expect, it } from "vite-plus/test";
import { jiraBoard, parseJiraFile } from "./jiraBoard";
import { copyBoard } from "./kanbanModel";

const issue = {
  key: "OPS-12",
  self: "https://example.atlassian.net/rest/api/3/issue/123?expand=names",
  fields: {
    summary: "Repair workflow",
    status: { name: "In review" },
    priority: { name: "Highest" },
    assignee: { displayName: "Ada Chan" },
    labels: ["build", "ci", "build"],
    duedate: "2026-03-29",
  },
};

describe("Jira import", () => {
  it("uses the same editable metadata from Jira JSON and the linked issue list", () => {
    const source = parseJiraFile(JSON.stringify({ issues: [issue] }));
    const url = "https://example.atlassian.net/browse/OPS-12";
    expect(
      jiraBoard([
        {
          key: "OPS-12",
          title: "Repair workflow",
          url,
          stateName: "In review",
          assignee: "Ada Chan",
          labels: ["build", "ci"],
          priority: "Highest",
          dueDate: "2026-03-29",
        },
      ]),
    ).toEqual(source);
    expect(copyBoard(source)).toMatchObject({
      members: ["Ada Chan"],
      columns: [
        {
          title: "In review",
          cards: [
            {
              title: "OPS-12 Repair workflow",
              links: [url],
              priority: "Highest",
              due: "2026-03-29",
              assignees: ["Ada Chan"],
              tags: ["build", "ci"],
            },
          ],
        },
      ],
    });
  });
  it("keeps unassigned issues while ignoring unsafe links and unrelated fields", () => {
    const source = parseJiraFile(
      JSON.stringify([
        {
          key: "BUG-1",
          self: "https://x.atlassian.net.example.invalid/path",
          fields: { summary: "Unassigned", assignee: null, description: "Private detail" },
        },
      ]),
    );
    expect(source.cards[0]).toMatchObject({ url: "", status: null, assignees: [], priority: null });
    expect(JSON.stringify(source)).not.toContain("Private detail");
  });
  it("rejects malformed or duplicate issues instead of silently importing a partial board", () => {
    for (const input of [
      "{}",
      "[]",
      JSON.stringify([issue, issue]),
      JSON.stringify([issue, { key: "KEY-2" }]),
      JSON.stringify([{ ...issue, fields: { ...issue.fields, duedate: "2026-02-31" } }]),
    ]) {
      expect(() => parseJiraFile(input)).toThrow();
    }
  });
});
