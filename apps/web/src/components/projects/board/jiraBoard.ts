import type { WorkItemSummary } from "@ryco/contracts";
import * as Schema from "effect/Schema";
import type { BoardSource, Card } from "./boardModel";

export const jiraPageSize = 100;
export const jiraFileSize = 5 * 1024 * 1024;
type JiraItem = Pick<
  WorkItemSummary,
  "key" | "title" | "url" | "assignee" | "stateName" | "priority" | "dueDate" | "labels"
>;

export function jiraBoard(items: readonly JiraItem[]): BoardSource {
  if (!items.length) throw new Error("No Jira issues found.");
  if (items.length > 1000) throw new Error("Choose a smaller file with at most 1,000 issues.");
  const seen = new Set<string>();
  const projects = new Set<string>();
  const columns = new Set<string>();
  const priorities = new Set<string>();
  const cards = items.map((item): Card => {
    const key = item.key.trim().toUpperCase();
    const parts = /^([A-Z][A-Z0-9_]*)-([1-9]\d*)$/u.exec(key);
    if (!parts || !Number.isSafeInteger(Number(parts[2])) || !item.title.trim())
      throw new Error("Each issue needs a key such as PROJ-1 and a summary.");
    if (seen.has(key)) throw new Error("Each Jira issue key must be unique.");
    seen.add(key);
    const repository = parts[1]!;
    projects.add(repository);
    const status = item.stateName?.trim() || null;
    const priority = item.priority?.trim() || null;
    if (status) columns.add(status);
    if (priority) priorities.add(priority);
    const dueDate = item.dueDate?.trim() || null;
    if (
      dueDate &&
      (!/^\d{4}-\d{2}-\d{2}$/u.test(dueDate) ||
        !Number.isFinite(Date.parse(dueDate)) ||
        new Date(dueDate).toISOString().slice(0, 10) !== dueDate)
    )
      throw new Error("Jira due dates must use YYYY-MM-DD.");
    return {
      id: key,
      repository,
      number: Number(parts[2]),
      kind: "issue",
      title: key + " " + item.title.trim(),
      url: item.url,
      status,
      priority,
      dueDate,
      labels: [...new Set(item.labels?.map((value) => value.trim()).filter(Boolean))],
      assignees: item.assignee?.trim() ? [item.assignee.trim()] : [],
      linkedPullRequests: [],
    };
  });
  return {
    viewTitle: projects.size === 1 ? "Jira · " + cards[0]!.repository : "Jira",
    columns: [...columns],
    priorities: [...priorities],
    cards,
  };
}

const optionalName = Schema.optional(Schema.NullOr(Schema.Struct({ name: Schema.String })));
const fileIssue = Schema.Struct({
  key: Schema.String,
  self: Schema.optional(Schema.String),
  fields: Schema.Struct({
    summary: Schema.String,
    status: optionalName,
    priority: optionalName,
    duedate: Schema.optional(Schema.NullOr(Schema.String)),
    labels: Schema.optional(Schema.Array(Schema.String)),
    assignee: Schema.optional(Schema.NullOr(Schema.Struct({ displayName: Schema.String }))),
  }),
});
const issues = Schema.Array(fileIssue);
const decodeFile = Schema.decodeUnknownSync(Schema.Union([issues, Schema.Struct({ issues })]));

// Never retain the REST URL, credentials or query from an exported record.
function fileLink(issue: typeof fileIssue.Type): string {
  const site = issue.self && URL.canParse(issue.self) ? new URL(issue.self) : null;
  if (
    !site ||
    site.protocol !== "https:" ||
    site.username ||
    site.password ||
    !site.hostname.endsWith(".atlassian.net")
  )
    return "";
  return site.origin + "/browse/" + encodeURIComponent(issue.key.trim().toUpperCase());
}

export function parseJiraFile(text: string): BoardSource {
  let parsed;
  try {
    parsed = decodeFile(JSON.parse(text.replace(/^\uFEFF/u, "")));
  } catch {
    throw new Error(
      "Choose a Jira search JSON file with an issues array. Each issue needs key and fields.summary.",
    );
  }
  const rows = "issues" in parsed ? parsed.issues : parsed;
  return jiraBoard(
    rows.map((issue) => ({
      key: issue.key,
      title: issue.fields.summary,
      url: fileLink(issue),
      stateName: issue.fields.status?.name,
      priority: issue.fields.priority?.name,
      labels: issue.fields.labels,
      assignee: issue.fields.assignee?.displayName ?? null,
      dueDate: issue.fields.duedate,
    })),
  );
}
