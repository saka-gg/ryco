import * as Schema from "effect/Schema";

import { PositiveInt, ProjectId, rejectExcessProperties } from "./baseSchemas.ts";
import { IssueTrackerKind } from "./issueTracker.ts";
import { WorkItemStateFilter } from "./workItems.ts";

/**
 * Private-session tools with which an agent reads the issues of a project, as the Issues page
 * shows them (its repository host, its Jira project, the node's Linear workspace). Read-only:
 * like the queue tools they are not part of `AGENT_CONTROL_MCP_TOOLS` and never reach the
 * external endpoint.
 */
export const AGENT_CONTROL_ISSUE_MCP_TOOLS = {
  list: "ryco_list_issues",
  read: "ryco_read_issue",
} as const;

export const AGENT_CONTROL_ISSUE_LIST_DEFAULT = 25;

export const AgentControlListIssuesInput = Schema.Struct({
  /** The caller's own project when absent. */
  projectId: Schema.optional(ProjectId),
  trackers: Schema.optional(Schema.Array(IssueTrackerKind).check(Schema.isMaxLength(8))),
  state: Schema.optional(WorkItemStateFilter),
  query: Schema.optional(Schema.String.check(Schema.isMaxLength(200))),
  limit: Schema.optional(PositiveInt),
}).pipe(rejectExcessProperties);
export type AgentControlListIssuesInput = typeof AgentControlListIssuesInput.Type;

export const AgentControlReadIssueInput = Schema.Struct({
  projectId: Schema.optional(ProjectId),
  tracker: IssueTrackerKind,
  key: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(64)),
}).pipe(rejectExcessProperties);
export type AgentControlReadIssueInput = typeof AgentControlReadIssueInput.Type;
