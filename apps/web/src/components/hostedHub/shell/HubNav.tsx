import { cn } from "~/lib/utils";
import { openHubPage } from "../../../hostedHub/hubNavigation";

export type HubDestination = "home" | "apps" | "account";

const DESTINATIONS: readonly {
  readonly id: HubDestination;
  readonly label: string;
  readonly open: () => void;
}[] = [
  { id: "home", label: "Home", open: () => openHubPage("home") },
  { id: "apps", label: "Apps", open: () => openHubPage("apps") },
  { id: "account", label: "Account", open: () => openHubPage("account") },
];

/**
 * The Hub's destinations, as links in the top bar.
 *
 * Every signed-in Hub page shows the same three in the same place, so moving
 * between the devices, the apps and the account never depends on which page
 * happens to carry a back button. `null` marks none of them.
 */
export function HubNavLinks({ current }: { readonly current: HubDestination | null }) {
  return (
    <ul className="ml-3 flex items-center gap-1">
      {DESTINATIONS.map((destination) => {
        const active = destination.id === current;
        return (
          <li key={destination.id}>
            <button
              type="button"
              aria-current={active ? "page" : undefined}
              onClick={destination.open}
              className={cn(
                "rounded-lg px-3 py-1.5 font-medium text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring",
                active
                  ? "bg-accent text-foreground"
                  : "text-muted-foreground hover:bg-accent/50 hover:text-foreground",
              )}
            >
              {destination.label}
            </button>
          </li>
        );
      })}
    </ul>
  );
}
