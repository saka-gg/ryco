import { ExternalLinkIcon, LogOutIcon, SettingsIcon, ShieldCheckIcon } from "lucide-react";
import { useState } from "react";

import { useHubOrigin } from "../../hostedHub/hubAccount";
import { openAppAddress } from "../../hostedHub/hubNavigation";
import { openExternalLink } from "../../lib/openExternalLink";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import { SETTINGS_ROUTE_PATH } from "../../settingsRoute";
import { ProfileSection, SessionsSection } from "../settings/AccountProfileSections";
import { SettingsRow, SettingsSection } from "../settings/settingsLayout";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { HubPage } from "./shell/HubPage";
import { HubPageFrame } from "./shell/HubPageFrame";

/**
 * The Hub account in the desktop app: who it is, where it is signed in, and
 * signing this app out. What asks for a proof again (passkeys, password,
 * two-factor, email, recovery codes) stays on the website, one press away.
 */
export function DesktopHubAccountPage() {
  const origin = useHubOrigin();
  const openSettings = useSettingsDialogStore((state) => state.openSettings);
  return (
    <HubPageFrame current="account">
      <HubPage title="Account" description="One account for all your devices and connected apps.">
        <div className="max-w-3xl space-y-6">
          <ProfileSection />
          <SessionsSection />
          <SettingsSection
            id="account-more"
            title="Security and this app"
            icon={<ShieldCheckIcon aria-hidden className="size-3.5" />}
          >
            <SettingsRow
              title="Sign-in and security"
              description="Passkeys, password, two-factor, email and recovery codes are managed on the website."
              control={
                <Button
                  size="xs"
                  variant="outline"
                  disabled={origin === ""}
                  onClick={() =>
                    openExternalLink(`${origin}/account/security`, "Unable to open the Hub")
                  }
                >
                  Open website <ExternalLinkIcon aria-hidden />
                </Button>
              }
            />
            <SettingsRow
              title="This computer on the Hub"
              description="Its name, how other devices reach it, and the Hub it belongs to."
              control={
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    openSettings("devices");
                    openAppAddress(SETTINGS_ROUTE_PATH);
                  }}
                >
                  <SettingsIcon aria-hidden /> Settings
                </Button>
              }
            />
            <SignOutRow />
          </SettingsSection>
        </div>
      </HubPage>
    </HubPageFrame>
  );
}

function SignOutRow() {
  const [confirming, setConfirming] = useState(false);
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);

  const signOut = async () => {
    setPending(true);
    setFailed(false);
    try {
      // The route leaves for home once main says the account is gone.
      await window.desktopBridge?.disconnectHostedIdentity?.();
    } catch {
      setFailed(true);
    }
    setPending(false);
    setConfirming(false);
  };

  return (
    <>
      <SettingsRow
        title="Sign out"
        description="Your other devices disappear from this app. What runs on this computer keeps running."
        status={failed ? "This app could not sign out. Try again." : null}
        control={
          <Button size="xs" variant="outline" onClick={() => setConfirming(true)}>
            <LogOutIcon aria-hidden /> Sign out
          </Button>
        }
      />
      <AlertDialog
        open={confirming}
        onOpenChange={(open) => {
          if (!pending) setConfirming(open);
        }}
      >
        <AlertDialogPopup>
          <AlertDialogHeader>
            <AlertDialogTitle>Sign out of the Hub?</AlertDialogTitle>
            <AlertDialogDescription>
              This app stops showing your other devices and their threads until you sign in again.
              Nothing is deleted on them.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>Cancel</AlertDialogClose>
            <Button disabled={pending} onClick={() => void signOut()}>
              {pending ? <Spinner className="size-3.5" /> : null}
              Sign out
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
