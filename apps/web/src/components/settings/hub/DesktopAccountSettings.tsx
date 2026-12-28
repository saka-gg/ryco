import { useShowsHubAccount } from "../../../hostedHub/hubAccount";
import { ProfileSection, SessionsSection } from "../AccountProfileSections";
import { HubSection } from "../HubSection";

/**
 * Settings → Account in the desktop app: who the person is on their Hub and
 * where they are signed in, or the ways to get there (`docs/desktop-hub.md`).
 */
export function DesktopAccountSettings() {
  const signedIn = useShowsHubAccount();
  return (
    <>
      {signedIn ? <ProfileSection /> : null}
      <HubSection desktopBridge={window.desktopBridge} part="account" />
      {signedIn ? <SessionsSection /> : null}
    </>
  );
}
