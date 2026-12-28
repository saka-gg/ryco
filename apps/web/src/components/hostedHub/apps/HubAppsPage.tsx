import { ArrowLeftIcon } from "lucide-react";

import { openHubPage } from "../../../hostedHub/hubNavigation";
import { usePresentationTier } from "../../../hooks/usePresentationTier";
import { Button } from "../../ui/button";
import { HubPage } from "../shell/HubPage";
import { HubPageFrame } from "../shell/HubPageFrame";
import { HubApps } from "./HubApps";

/**
 * The Hub's Apps page: how to connect an assistant, the ones connected, and
 * where they can work (`docs/hub-apps.md`).
 */
export function HubAppsPage() {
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
          <ArrowLeftIcon aria-hidden /> Home
        </Button>
      ) : null}
      <HubPage
        title="Apps"
        description="Use Ryco from Claude, ChatGPT and other assistants. You decide what each one may do, and where."
      >
        <HubApps />
      </HubPage>
    </HubPageFrame>
  );
}
