import { createFileRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";

import { parseProjectsSearch } from "../components/projects/projectsSearch";
import { ROUTE_PAGE_PENDING_MS, RoutePagePending } from "../components/routeViews/RoutePagePending";
import { getPresentationTier } from "../lib/presentationTier";
import { requireAppSession } from "../routeAuthGate";

export const Route = createFileRoute("/projects")({
  validateSearch: parseProjectsSearch,
  beforeLoad: ({ context, search }) => {
    // The web phone tier is frozen; it keeps the project dialogs instead.
    if (getPresentationTier() === "phone") {
      throw redirect({ to: "/", replace: true });
    }
    requireAppSession(context);
    if (search.view === "board") {
      throw redirect({
        to: "/kanban",
        search: {
          ...(search.env ? { env: search.env } : {}),
          ...(search.project ? { project: search.project } : {}),
        },
        replace: true,
      });
    }
  },
  // Route-level splitting: the router awaits the page chunk before it commits,
  // so the page renders without a Suspense fallback.
  component: lazyRouteComponent(
    () => import("../components/routeViews/ProjectsRouteView"),
    "ProjectsRoute",
  ),
  pendingComponent: RoutePagePending,
  pendingMs: ROUTE_PAGE_PENDING_MS,
  pendingMinMs: 0,
});
