import { useShowsHubAccount } from "../../../hostedHub/hubAccount";
import { NoActiveThreadState } from "../../NoActiveThreadState";
import { HubHome } from "./HubHome";
import { WorkspaceHomePage } from "./WorkspaceHomePage";

/** The desktop app's page at `/`: the Hub's home once there is an account, else the empty state. */
export function DesktopHome() {
  return useShowsHubAccount() ? (
    <WorkspaceHomePage>
      <HubHome frame="workspace" />
    </WorkspaceHomePage>
  ) : (
    <NoActiveThreadState />
  );
}
