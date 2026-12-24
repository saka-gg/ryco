import { createFileRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";

import { ROUTE_PAGE_PENDING_MS, RoutePagePending } from "../components/routeViews/RoutePagePending";
import { parseKanbanSearch } from "../kanbanRoute";
import { getPresentationTier } from "../lib/presentationTier";
import { requireAppSession } from "../routeAuthGate";

export const Route = createFileRoute("/kanban")({
  beforeLoad: ({ context }) => {
    // The web phone tier is frozen and has no Kanban page.
    if (getPresentationTier() === "phone") {
      throw redirect({ to: "/", replace: true });
    }
    requireAppSession(context);
  },
  validateSearch: (search) => parseKanbanSearch(search),
  // Route-level splitting: the router awaits the page chunk before it commits,
  // so the page renders without a Suspense fallback.
  component: lazyRouteComponent(
    () => import("../components/routeViews/KanbanRouteView"),
    "KanbanRoute",
  ),
  pendingComponent: RoutePagePending,
  pendingMs: ROUTE_PAGE_PENDING_MS,
  pendingMinMs: 0,
});
