import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import type { HubAppConnection, HubAppConnectionId, HubAppNode } from "@ryco/contracts/hub-apps";
import { ChevronRightIcon } from "lucide-react";
import { useId } from "react";

import { cn } from "~/lib/utils";
import { useRelativeTimeTick } from "../../../hooks/useRelativeTimeTick";
import { useTranslation } from "../../../i18n";
import { useLocaleFormatters } from "../../../i18n/formatters";
import { HUB_ITEM_ATTRIBUTE, useHubListMotion } from "../shell/HubMotion";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import { HubAppAccountIdentity } from "./HubAppAccount";
import { HubAppConnectionIcon } from "./HubAppIcon";
import { hubAppAccessSummary } from "./hubAppAccess.logic";
import { connectionOrigin, expiryLabel, lastUsedLabel } from "./hubAppDisplay.logic";

/**
 * The account's connected apps, newest use first. A row opens the app: its
 * button is the name, stretched over the row, so the account beside it can have
 * a button of its own.
 */
export function HubAppConnectionList({
  connections,
  nodes,
  openId,
  onOpen,
}: {
  readonly connections: ReadonlyArray<HubAppConnection>;
  readonly nodes: ReadonlyArray<HubAppNode>;
  /** The app whose sheet is open: its row stays marked behind it. */
  readonly openId: HubAppConnectionId | null;
  /** With the row, for the sheet to open from. */
  readonly onOpen: (connection: HubAppConnection, row: HTMLElement | null) => void;
}) {
  const t = useTranslation(hubAppsMessages);
  const formatters = useLocaleFormatters();
  const nowMs = useRelativeTimeTick(60_000);
  const idPrefix = useId();
  const listRef = useHubListMotion<HTMLUListElement>(
    connections.map((connection) => connection.connectionId).join(" "),
  );
  return (
    <ul
      ref={listRef}
      role="list"
      className={cn(
        HUB_SURFACE_CLASS_NAME,
        "@container relative divide-y divide-border/50 overflow-hidden",
      )}
    >
      {connections.map((connection) => {
        const expiry = expiryLabel(t, connection, nowMs);
        const factsId = `${idPrefix}-${connection.connectionId}`;
        const facts = [
          connectionOrigin(t, connection),
          ...hubAppAccessSummary(t, connection.access, nodes),
        ];
        return (
          <li
            key={connection.connectionId}
            {...{ [HUB_ITEM_ATTRIBUTE]: connection.connectionId }}
            className={cn(
              "group relative flex min-w-0 items-center gap-3 px-4 py-3 transition-colors",
              openId === connection.connectionId ? "bg-accent/50" : "hover:bg-accent/40",
            )}
          >
            <HubAppConnectionIcon connection={connection} />
            <div
              id={factsId}
              className="flex min-w-0 flex-1 flex-col gap-1 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-4"
            >
              <div className="min-w-0">
                <div className="flex min-w-0 items-center gap-2">
                  <button
                    type="button"
                    aria-describedby={factsId}
                    onClick={(event) => onOpen(connection, event.currentTarget.closest("li"))}
                    // Inset: the list clips its corners, so an outset ring would lose its sides.
                    className="min-w-0 max-w-full shrink-0 truncate text-left font-medium text-sm outline-none after:absolute after:inset-0 focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
                  >
                    {connection.name}
                  </button>
                  <HubAppAccountIdentity connection={connection} />
                </div>
                <p className="mt-0.5 truncate text-muted-foreground text-xs">{facts.join(" · ")}</p>
              </div>
              {/* Its two lines are as tall as the two beside them, so they share their baselines. */}
              <p className="flex shrink-0 flex-wrap gap-x-2 text-muted-foreground text-xs tabular-nums @lg:flex-col @lg:gap-0.5 @lg:text-right">
                <span className="whitespace-nowrap @lg:leading-5">
                  {lastUsedLabel(t, formatters, connection, nowMs)}
                </span>
                {expiry ? (
                  <span
                    className={cn("whitespace-nowrap", expiry.soon && "text-warning-foreground")}
                  >
                    {expiry.text}
                  </span>
                ) : null}
              </p>
            </div>
            <ChevronRightIcon
              aria-hidden
              className={cn(
                "size-4 shrink-0 text-muted-foreground/60 transition-transform duration-(--app-motion-duration-chip) group-hover:translate-x-0.5",
                openId === connection.connectionId && "translate-x-0.5",
              )}
            />
          </li>
        );
      })}
    </ul>
  );
}
