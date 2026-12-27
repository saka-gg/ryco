import { cn } from "~/lib/utils";
import { HUB_NAVIGATION, openHubPage, type HubPageName } from "../../../hostedHub/hubNavigation";

export type HubDestination = HubPageName;

const LABELS: Readonly<Record<HubPageName, string>> = {
  home: "Home",
  apps: "Apps",
  connections: "Connections",
  account: "Account",
  "add-device": "Add device",
};

/**
 * The Hub's destinations, as links in the top bar.
 *
 * Every signed-in Hub page shows the same ones in the same place, so moving
 * between the devices, the apps and the account never depends on which page
 * happens to carry a back button. `null` marks none of them.
 */
export function HubNavLinks({ current }: { readonly current: HubDestination | null }) {
  return (
    <ul className="ml-3 flex items-center gap-1">
      {HUB_NAVIGATION.map((destination) => {
        const active = destination === current;
        return (
          <li key={destination}>
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={() => openHubPage(destination)}
              className={cn(
                "rounded-lg px-3 py-1.5 font-medium text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              {LABELS[destination]}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
