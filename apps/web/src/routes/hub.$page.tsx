import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

import { ROUTE_PAGE_PENDING_MS, RoutePagePending } from "../components/routeViews/RoutePagePending";
import { requireAppSession } from "../routeAuthGate";

/**
 * The Hub account's pages in the desktop app. The website has the same ones at
 * addresses of its own (`hostedHub/hubRoutes.ts`), never here.
 */
export const Route = createFileRoute("/hub/$page")({
  beforeLoad: ({ context }) => requireAppSession(context),
  component: lazyRouteComponent(
    () => import("../components/hostedHub/desktopHubPages"),
    "HubRoute",
  ),
  pendingComponent: RoutePagePending,
  pendingMs: ROUTE_PAGE_PENDING_MS,
  pendingMinMs: 0,
});
