import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { ArrowLeftIcon } from "lucide-react";

import { openHubPage } from "../../../hostedHub/hubNavigation";
import { usePresentationTier } from "../../../hooks/usePresentationTier";
import { useTranslation } from "../../../i18n";
import { Button } from "../../ui/button";
import { HubPage } from "../shell/HubPage";
import { HubPageFrame } from "../shell/HubPageFrame";
import { HubApps } from "./HubApps";

/**
 * The Hub's Apps page: how to connect an assistant, the ones connected, and
 * where they can work (`docs/hub-apps.md`).
 */
export function HubAppsPage() {
  const t = useTranslation(hubAppsMessages);
  // The page works on a phone because an app's sign-in opens there, but the
  // frozen phone tier has no Hub bar: this is its way back.
  const isPhoneTier = usePresentationTier() === "phone";

  return (
    <HubPageFrame current="apps">
      {isPhoneTier ? (
        <Button
          variant="ghost"
          className="-ml-3 mb-4 min-h-11 self-start"
          onClick={() => openHubPage("home")}
        >
          <ArrowLeftIcon aria-hidden /> {t("page.home")}
        </Button>
      ) : null}
      <HubPage title={t("page.title")} description={t("page.description")}>
        <HubApps />
      </HubPage>
    </HubPageFrame>
  );
}
