import { settingsHubMessages } from "@ryco/client-runtime/i18n/messages/settingsHub";
import { useState } from "react";

import { useTranslation } from "../../../i18n";
import { openExternalLink } from "../../../lib/openExternalLink";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../../ui/alert-dialog";
import { Button } from "../../ui/button";
import { Spinner } from "../../ui/spinner";
import { SettingsRow } from "../settingsLayout";

/**
 * The account this computer is signed in to. What asks for a proof again
 * (passkeys, password, two-factor, email, recovery codes) stays on the website.
 */
export function SignedInAccountRows({
  joined,
  securityUrl,
  pending,
  failed,
  onSignOut,
}: {
  /** Main says this computer is in the account. */
  readonly joined: boolean;
  readonly securityUrl: string | null;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly onSignOut: (() => Promise<void>) | null;
}) {
  const t = useTranslation(settingsHubMessages);
  const [confirming, setConfirming] = useState(false);
  return (
    <>
      {joined ? (
        <SettingsRow
          title={t("devices.thisComputer")}
          description={t("join.joined")}
          status={
            <span className="flex items-center gap-1.5">
              <span className="inline-block size-2 shrink-0 rounded-full bg-success" aria-hidden />
              {t("join.status.inAccount")}
            </span>
          }
        />
      ) : null}
      <SettingsRow
        title={t("account.security")}
        description={t("account.securityDescription")}
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={securityUrl === null}
            onClick={() => {
              if (securityUrl !== null)
                openExternalLink(securityUrl, t("account.openWebsiteFailed"));
            }}
          >
            {t("account.openWebsite")}
          </Button>
        }
      />
      <SettingsRow
        title={t("account.signOut")}
        description={t("account.signOutDescription")}
        status={
          failed ? <span className="text-destructive">{t("account.signOutFailed")}</span> : null
        }
        control={
          <Button
            size="xs"
            variant="outline"
            disabled={pending || onSignOut === null}
            onClick={() => setConfirming(true)}
          >
            {t("account.signOut")}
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
            <AlertDialogTitle>{t("account.signOutTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("account.signOutBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogClose render={<Button variant="outline" />}>
              {t("account.cancel")}
            </AlertDialogClose>
            <Button
              disabled={pending}
              onClick={() => void onSignOut?.().finally(() => setConfirming(false))}
            >
              {pending ? <Spinner className="size-3.5" /> : null}
              {t("account.signOut")}
            </Button>
          </AlertDialogFooter>
        </AlertDialogPopup>
      </AlertDialog>
    </>
  );
}
