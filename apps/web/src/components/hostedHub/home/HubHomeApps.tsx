import type { HubAppsOverview } from "@ryco/contracts/hub-apps";
import { ArrowRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { navigateHub } from "../../../hostedHub/hubRoutes";
import { Button } from "../../ui/button";
import { HubAppConnectionIcon, HubAppIcon } from "../apps/HubAppIcon";
import { expiredLabel, lastUsedLabel } from "../apps/hubAppDisplay.logic";
import { HomeSectionHeading } from "./homeParts";

const APP_TILES = 4;

/** The connected apps in one row, or what they are for while there is none. */
export function HubHomeApps({
  overview,
  nowMs,
}: {
  readonly overview: HubAppsOverview;
  readonly nowMs: number;
}) {
  const openApps = () => navigateHub({ kind: "apps" });
  if (overview.connections.length === 0) {
    return (
      <section className="mt-10">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-4 rounded-2xl border border-border/70 border-dashed px-5 py-4.5">
          <div className="flex -space-x-1.5" aria-hidden>
            <HubAppIcon brand="claude" className="bg-background" />
            <HubAppIcon brand="chatgpt" className="bg-background" />
            <HubAppIcon brand="cursor" className="bg-background" />
          </div>
          <div className="min-w-56 flex-1">
            <h2 className="font-medium text-sm">Use Ryco from ChatGPT, Claude and others</h2>
            <p className="mt-0.5 text-muted-foreground text-xs leading-relaxed">
              Ask an assistant to start a thread on one of your devices, and how it is going.
            </p>
          </div>
          <Button size="sm" variant="outline" onClick={openApps}>
            Connect an app
          </Button>
        </div>
      </section>
    );
  }
  const shown = overview.connections
    .toSorted((left, right) => (right.lastUsedAt ?? 0) - (left.lastUsedAt ?? 0))
    .slice(0, APP_TILES);
  const more = overview.connections.length - shown.length;
  return (
    <section className="mt-10">
      <HomeSectionHeading
        title="Connected apps"
        actions={
          <Button size="xs" variant="ghost" onClick={openApps}>
            {more > 0 ? `Manage all ${String(overview.connections.length)}` : "Manage"}
            <ArrowRightIcon aria-hidden />
          </Button>
        }
      />
      <ul
        role="list"
        className={cn(
          "grid gap-2 @lg:grid-cols-2",
          shown.length === 3 && "@3xl:grid-cols-3",
          shown.length === 4 && "@3xl:grid-cols-4",
        )}
      >
        {shown.map((connection) => (
          <li key={connection.connectionId} className="min-w-0">
            <button
              type="button"
              onClick={openApps}
              className="flex w-full min-w-0 items-center gap-3 rounded-xl border border-border/70 px-3 py-2.5 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring"
            >
              <HubAppConnectionIcon connection={connection} size="sm" />
              <span className="min-w-0">
                <span className="block truncate font-medium text-sm">{connection.name}</span>
                <span className="block truncate text-muted-foreground text-xs">
                  {expiredLabel(connection, nowMs) ?? lastUsedLabel(connection, nowMs)}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
