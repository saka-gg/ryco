import { createFileRoute, lazyRouteComponent, redirect } from "@tanstack/react-router";

import { parseAutomationsSearch } from "../components/automations/automationsSearch";
import { ROUTE_PAGE_PENDING_MS, RoutePagePending } from "../components/routeViews/RoutePagePending";
import { getPresentationTier } from "../lib/presentationTier";
import { requireAppSession } from "../routeAuthGate";

export const Route = createFileRoute("/automations")({
  validateSearch: parseAutomationsSearch,
  beforeLoad: ({ context }) => {
    // The frozen web phone tier has no Automations page.
    if (getPresentationTier() === "phone") {
      throw redirect({ to: "/", replace: true });
    }
    requireAppSession(context);
  },
  component: lazyRouteComponent(
    () => import("../components/routeViews/AutomationsRouteView"),
    "AutomationsRoute",
  ),
  pendingComponent: RoutePagePending,
  pendingMs: ROUTE_PAGE_PENDING_MS,
  pendingMinMs: 0,
});
