import { getRouteApi, Navigate } from "@tanstack/react-router";

import { useShowsHubAccount } from "../../hostedHub/hubAccount";
import { openHubPage } from "../../hostedHub/hubNavigation";
import { NoActiveThreadState } from "../NoActiveThreadState";
import { HubAppsPage } from "./apps/HubAppsPage";
import { ConnectionsPage } from "./connections/ConnectionsPage";
import { DesktopHubAccountPage } from "./DesktopHubAccountPage";
import { HubHome } from "./home/HubHome";
import { WorkspaceHomePage } from "./home/WorkspaceHomePage";
import { HostedNodeEnrollmentFlow } from "./HostedNodeEnrollment";
import { HubPageFrame } from "./shell/HubPageFrame";

/**
 * The Hub's pages in the desktop app, as one chunk: it comes from this
 * computer, and one entry keeps what the pages share with the app's shell in
 * the shell's own chunks.
 */

/** The page at `/`: the Hub's home once there is an account, else the empty state. */
export function DesktopHome() {
  return useShowsHubAccount() ? (
    <WorkspaceHomePage>
      <HubHome frame="workspace" />
    </WorkspaceHomePage>
  ) : (
    <NoActiveThreadState />
  );
}

const hubRouteApi = getRouteApi("/hub/$page");

/** The `/hub/$page` route body (`hostedHub/hubNavigation.standard.ts` opens them). */
export function HubRoute() {
  const { page } = hubRouteApi.useParams();
  // The website has these pages at its own addresses; signing out here leaves nothing to show.
  if (!useShowsHubAccount()) return <Navigate to="/" replace />;
  switch (page) {
    case "apps":
      return <HubAppsPage />;
    case "connections":
      return <ConnectionsPage />;
    case "account":
      return <DesktopHubAccountPage />;
    case "add-device":
      return (
        <HubPageFrame current={null}>
          <div className="w-full max-w-3xl">
            <HostedNodeEnrollmentFlow onClose={() => openHubPage("home")} />
          </div>
        </HubPageFrame>
      );
    default:
      return <Navigate to="/" replace />;
  }
}
