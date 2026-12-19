import type { GitHubProjectBoardSnapshot } from "@ryco/contracts";

/** Synthetic data, including an empty column, an undated card and a card without status. */
export function boardFixture(): GitHubProjectBoardSnapshot {
  const names = [
    "Improve release notes",
    "Measure cache hit rate",
    "Check the offline workflow",
    "Document agent setup",
    "Update the desktop theme",
  ];
  return {
    title: "Workspace planning",
    viewTitle: "Engineering",
    viewer: "octo-demo",
    syncedAt: "2026-03-10T12:00:00Z",
    url: "https://github.com/orgs/example/projects/3/views/2",
    columns: ["In review", "Ready", "Done"],
    priorities: ["Next", "Later"],
    singleSelectFields: ["Status", "Priority", "Impact"],
    dateFields: ["Due date", "Target"],
    notices: ["Card order follows the source response."],
    cards: Array.from({ length: 42 }, (_, i) => ({
      id: `card-${i}`,
      kind: i % 4 === 1 ? "pr" : "issue",
      repository: "example/sample",
      number: i + 1,
      title: `${names[i % names.length]} (${i + 1})`,
      url: `https://github.com/example/sample/${i % 4 === 1 ? "pull" : "issues"}/${i + 1}`,
      status: i === 41 ? null : i % 6 < 3 ? "In review" : "Ready",
      priority: i % 3 === 0 ? "Later" : i % 3 === 1 ? "Next" : null,
      dueDate: i === 0 ? "2026-03-31" : null,
      labels: i % 5 === 0 ? ["quality"] : [],
      assignees: i % 7 === 0 ? ["octo-demo"] : [],
      linkedPullRequests:
        i === 0 ? [{ number: 88, url: "https://github.com/example/sample/pull/88" }] : [],
    })),
  };
}
