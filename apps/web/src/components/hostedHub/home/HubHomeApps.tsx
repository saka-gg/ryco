import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import type { HubAppsOverview } from "@ryco/contracts/hub-apps";
import { ArrowRightIcon } from "lucide-react";

import { cn } from "~/lib/utils";
import { openHubPage } from "../../../hostedHub/hubNavigation";
import { useTranslation } from "../../../i18n";
import { useLocaleFormatters } from "../../../i18n/formatters";
import { Button } from "../../ui/button";
import { HubAppAccountIdentity } from "../apps/HubAppAccount";
import { HubAppConnectionIcon, HubAppIcon } from "../apps/HubAppIcon";
import { expiredLabel, lastUsedLabel } from "../apps/hubAppDisplay.logic";
import { HUB_ITEM_ATTRIBUTE, useHubListMotion } from "../shell/HubMotion";
import { HUB_SURFACE_CLASS_NAME, HubSectionHeading } from "../shell/HubSection";
import { HOME_ROW_DETAIL_CLASS_NAME, HOME_ROW_VALUE_CLASS_NAME } from "./HubHomeThreadList";

const APP_ROWS = 4;

const openApps = () => openHubPage("apps");

/** The connected apps, latest use first, or what they are for while there is none. */
export function HubHomeApps({
  overview,
  nowMs,
}: {
  readonly overview: HubAppsOverview;
  readonly nowMs: number;
}) {
  if (overview.connections.length === 0) {
    return (
      <section className="mt-10">
        <div
          className={cn(
            HUB_SURFACE_CLASS_NAME,
            "flex flex-wrap items-center gap-x-4 gap-y-4 px-4 py-4",
          )}
        >
          <div className="flex gap-1.5" aria-hidden>
            <HubAppIcon brand="claude" />
            <HubAppIcon brand="chatgpt" />
            <HubAppIcon brand="cursor" />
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
  const more = overview.connections.length > APP_ROWS;
  return (
    <section className="mt-10">
      <HubSectionHeading
        title="Connected apps"
        actions={
          <Button size="xs" variant="ghost" className="-mr-2" onClick={openApps}>
            {more ? `Manage all ${String(overview.connections.length)}` : "Manage"}
            <ArrowRightIcon aria-hidden />
          </Button>
        }
      />
      <AppRows overview={overview} nowMs={nowMs} />
    </section>
  );
}

function AppRows({
  overview,
  nowMs,
}: {
  readonly overview: HubAppsOverview;
  readonly nowMs: number;
}) {
  const t = useTranslation(hubAppsMessages);
  const formatters = useLocaleFormatters();
  const shown = overview.connections
    .toSorted((left, right) => (right.lastUsedAt ?? 0) - (left.lastUsedAt ?? 0))
    .slice(0, APP_ROWS);
  const listRef = useHubListMotion<HTMLUListElement>(
    shown.map((connection) => connection.connectionId).join(" "),
  );
  return (
    <ul
      ref={listRef}
      role="list"
      className={cn(HUB_SURFACE_CLASS_NAME, "relative divide-y divide-border/50 overflow-hidden")}
    >
      {shown.map((connection) => {
        const expired = expiredLabel(t, connection, nowMs);
        return (
          <li
            key={connection.connectionId}
            {...{ [HUB_ITEM_ATTRIBUTE]: connection.connectionId }}
            className="relative flex min-h-13 min-w-0 items-center gap-3 px-4 py-2 transition-colors hover:bg-accent/40"
          >
            <HubAppConnectionIcon connection={connection} size="sm" />
            {/* The whole row opens the apps; the account beside the name has its own button. */}
            <button
              type="button"
              onClick={openApps}
              className="min-w-0 flex-1 truncate text-left font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
            >
              {connection.name}
            </button>
            {/* Room inside for the blur, which this column would otherwise cut at its edge. */}
            <span className={cn(HOME_ROW_DETAIL_CLASS_NAME, "-mx-1 px-1 @3xl:w-82")}>
              <HubAppAccountIdentity connection={connection} className="@3xl:col-span-2" />
            </span>
            <span
              className={cn(
                HOME_ROW_VALUE_CLASS_NAME,
                expired === null ? "text-muted-foreground" : "text-warning-foreground",
              )}
            >
              {expired ?? lastUsedLabel(t, formatters, connection, nowMs)}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
