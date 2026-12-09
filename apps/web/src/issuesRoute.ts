import type { ProjectId } from "@ryco/contracts";

import type { IssuesSearch } from "./components/issueTracker/issuesSearch";

export const ISSUES_ROUTE_PATH = "/issues" as const;

/** Router location for the Issues page, optionally on one project. */
export function buildIssuesPageLocation(input?: {
  readonly projectId?: ProjectId | null | undefined;
}): { readonly to: typeof ISSUES_ROUTE_PATH; readonly search: IssuesSearch } {
  return {
    to: ISSUES_ROUTE_PATH,
    search: input?.projectId ? { project: input.projectId } : {},
  };
}
