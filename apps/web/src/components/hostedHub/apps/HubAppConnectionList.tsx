import type { HubAppConnection, HubAppNode } from "@ryco/contracts/hub-apps";
import { ChevronRightIcon } from "lucide-react";

import { useRelativeTimeTick } from "../../../hooks/useRelativeTimeTick";
import { runtimeModeConfig } from "../../chat/sessionPolicyPresentation";
import { Badge } from "../../ui/badge";
import { HubAppConnectionIcon } from "./HubAppIcon";
import { hubAppAccessSummary } from "./hubAppAccess.logic";
import { connectionOrigin, expiryLabel, lastUsedLabel } from "./hubAppDisplay.logic";

/** The account's connected apps, newest use first. A row opens the app. */
export function HubAppConnectionList({
  connections,
  nodes,
  onOpen,
}: {
  readonly connections: ReadonlyArray<HubAppConnection>;
  readonly nodes: ReadonlyArray<HubAppNode>;
  readonly onOpen: (connection: HubAppConnection) => void;
}) {
  const nowMs = useRelativeTimeTick(60_000);
  return (
    <ul
      role="list"
      className="app-surface @container divide-y divide-border/60 overflow-hidden rounded-2xl border shadow-lg/5"
    >
      {connections.map((connection) => {
        const expiry = expiryLabel(connection, nowMs);
        const summary = hubAppAccessSummary(
          connection.access,
          nodes,
          (mode) => runtimeModeConfig[mode].label,
        );
        return (
          <li key={connection.connectionId}>
            <button
              type="button"
              onClick={() => onOpen(connection)}
              // Inset: the list clips its corners, so an outset ring would lose its sides.
              className="group flex w-full min-w-0 items-center gap-3.5 px-4 py-3.5 text-left outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <HubAppConnectionIcon connection={connection} />
              <span className="flex min-w-0 flex-1 flex-col gap-1.5 @lg:flex-row @lg:items-center @lg:justify-between @lg:gap-3.5">
                <span className="min-w-0">
                  <span className="flex min-w-0 items-baseline gap-2">
                    <span className="truncate font-medium text-sm">{connection.name}</span>
                    <span className="truncate text-muted-foreground text-xs">
                      {connectionOrigin(connection)}
                    </span>
                  </span>
                  <span className="mt-0.5 block truncate text-muted-foreground text-xs">
                    {summary.join(" · ")}
                  </span>
                </span>
                <span className="flex shrink-0 flex-wrap items-center gap-x-2 gap-y-1 text-muted-foreground text-xs @lg:flex-col @lg:items-end">
                  <span className="whitespace-nowrap">{lastUsedLabel(connection, nowMs)}</span>
                  {expiry ? (
                    <Badge variant={expiry.soon ? "warning" : "secondary"} size="sm">
                      {expiry.text}
                    </Badge>
                  ) : null}
                </span>
              </span>
              <ChevronRightIcon
                aria-hidden
                className="size-4 shrink-0 text-muted-foreground/60 transition-transform duration-(--app-motion-duration-chip) group-hover:translate-x-0.5"
              />
            </button>
          </li>
        );
      })}
    </ul>
  );
}
