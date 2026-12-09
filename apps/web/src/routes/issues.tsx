import { createFileRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";

import { parseIssuesSearch } from "../components/issueTracker/issuesSearch";
import { ROUTE_PAGE_PENDING_MS, RoutePagePending } from "../components/routeViews/RoutePagePending";
import { getPresentationTier } from "../lib/presentationTier";
import { requireAppSession } from "../routeAuthGate";

export const Route = createFileRoute("/issues")({
  beforeLoad: ({ context }) => {
    // The web phone tier is frozen and has no Issues page.
    if (getPresentationTier() === "phone") {
      throw redirect({ to: "/", replace: true });
    }
    requireAppSession(context);
  },
  validateSearch: (search) => parseIssuesSearch(search),
  component: lazyRouteComponent(
    () => import("../components/routeViews/IssuesRouteView"),
    "IssuesRoute",
  ),
  pendingComponent: RoutePagePending,
  pendingMs: ROUTE_PAGE_PENDING_MS,
  pendingMinMs: 0,
});
