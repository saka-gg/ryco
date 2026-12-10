import type { IssueTrackerKind } from "@ryco/contracts";

/**
 * Each tracker's name. Apart from the Issues rules (`logic.ts`) so the `/issues` route's search
 * parser, which boot carries, does not bring them and the Tasks link rules along.
 */
export const ISSUE_TRACKER_LABELS: Record<IssueTrackerKind, string> = {
  github: "GitHub",
  gitlab: "GitLab",
  forgejo: "Forgejo",
  "azure-devops": "Azure DevOps",
  bitbucket: "Bitbucket",
  jira: "Jira",
  linear: "Linear",
};
