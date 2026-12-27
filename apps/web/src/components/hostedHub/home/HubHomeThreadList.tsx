import { Link } from "@tanstack/react-router";

import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { InboxStatusGlyph } from "../../inboxSidebar/InboxStatusGlyph";
import { inboxGlyphLabel, resolveInboxGlyph } from "../../inboxSidebar/inboxRowPresentation";
import { shortAge } from "../HostedNodeDisplay.logic";
import type { HomeThreadRow } from "./hubHome.logic";

/**
 * Threads as one line each: state, title, where it lives, and when it last
 * moved. The state's word is said where it asks something of the reader; a
 * thread at rest shows only its age.
 */
export function HubHomeThreadList({
  rows,
  nowMs,
  showDevice = true,
}: {
  readonly rows: ReadonlyArray<HomeThreadRow>;
  readonly nowMs: number;
  /** Off where every row is on the same device. */
  readonly showDevice?: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <ul
      role="list"
      className="app-surface divide-y divide-border/50 overflow-hidden rounded-2xl border border-border/80 not-dark:bg-clip-padding"
    >
      {rows.map((row) => {
        const kind = row.offline ? "offline" : resolveInboxGlyph(row.status, false);
        const label = row.offline ? "Offline" : inboxGlyphLabel(row.status, false);
        const atRest = !row.offline && row.status.state === "idle";
        const asks = !row.offline && row.status.state === "needs-input";
        return (
          <li key={row.key}>
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({
                environmentId: row.environmentId,
                threadId: row.threadId,
              })}
              className="flex min-w-0 items-center gap-3 px-4 py-2.5 text-sm outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              <InboxStatusGlyph key={kind} kind={kind} label={atRest ? label : undefined} />
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              <span className="hidden max-w-[45%] min-w-0 truncate text-muted-foreground text-xs @xl:block">
                {showDevice ? `${row.projectLabel} · ${row.deviceLabel}` : row.projectLabel}
              </span>
              <span
                className={cn(
                  "min-w-20 shrink-0 whitespace-nowrap text-right text-xs tabular-nums",
                  asks ? "text-warning-foreground" : "text-muted-foreground",
                )}
              >
                {atRest ? shortAge(Date.parse(row.at), nowMs) : label}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
