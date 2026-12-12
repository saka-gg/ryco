import { createFileRoute, lazyRouteComponent } from "@tanstack/react-router";

import { getPresentationTier } from "../lib/presentationTier";

export const Route = createFileRoute("/_chat/")({
  // Preload the one entry surface that can render immediately. A failure
  // loading the body is reported by the component's own import.
  loader: ({ context }) => {
    const phone = getPresentationTier() === "phone";
    const hostedStatic = context.authGateState.status === "hosted-static";
    if (!phone && !hostedStatic) return;
    return import("../components/routeViews/ChatIndexRouteView").then(
      (module) => module.preloadChatIndexSurface(hostedStatic, phone),
      () => undefined,
    );
  },
  component: lazyRouteComponent(
    () => import("../components/routeViews/ChatIndexRouteView"),
    "ChatIndexRoute",
  ),
});
