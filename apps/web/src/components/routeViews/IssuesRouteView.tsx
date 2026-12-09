import { getRouteApi } from "@tanstack/react-router";
import type { ReactElement } from "react";

import { IssuesPage } from "../issueTracker/IssuesPage";
import { compactIssuesSearch, type IssuesSearch } from "../issueTracker/issuesSearch";

const issuesRouteApi = getRouteApi("/issues");

/** The `/issues` route body, loaded by the route file through `lazyRouteComponent`. */
export function IssuesRoute(): ReactElement {
  // The generated file-route registration validates this shape at runtime.
  const search = issuesRouteApi.useSearch() as IssuesSearch;
  const navigate = issuesRouteApi.useNavigate();
  return (
    <IssuesPage
      search={search}
      onSearchChange={(next) => void navigate({ search: compactIssuesSearch(next), replace: true })}
    />
  );
}
