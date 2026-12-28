import { Link } from "@tanstack/react-router";

import { cn } from "~/lib/utils";
import { buildThreadRouteParams } from "../../../threadRoutes";
import { InboxStatusGlyph } from "../../inboxSidebar/InboxStatusGlyph";
import { inboxGlyphLabel, resolveInboxGlyph } from "../../inboxSidebar/inboxRowPresentation";
import { shortAge } from "../HostedNodeDisplay.logic";
import { HUB_ITEM_ATTRIBUTE, HubChangingText, useHubListMotion } from "../shell/HubMotion";
import { HUB_SURFACE_CLASS_NAME } from "../shell/HubSection";
import type { HomeThreadRow } from "./hubHome.logic";

/** The two columns the home's lists share: what a row belongs to, and its value at the end. */
export const HOME_ROW_DETAIL_CLASS_NAME =
  "hidden min-w-0 max-w-[45%] truncate text-muted-foreground text-xs @xl:block @3xl:grid @3xl:w-80 @3xl:max-w-none @3xl:shrink-0 @3xl:grid-cols-2 @3xl:gap-x-4";
export const HOME_ROW_VALUE_CLASS_NAME =
  "min-w-24 shrink-0 whitespace-nowrap text-right text-xs tabular-nums";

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
  // The list and what moves it mount together.
  return rows.length === 0 ? null : (
    <ThreadRows rows={rows} nowMs={nowMs} showDevice={showDevice} />
  );
}

function ThreadRows({
  rows,
  nowMs,
  showDevice,
}: {
  readonly rows: ReadonlyArray<HomeThreadRow>;
  readonly nowMs: number;
  readonly showDevice: boolean;
}) {
  const listRef = useHubListMotion<HTMLUListElement>(rows.map((row) => row.key).join(" "));
  return (
    <ul
      ref={listRef}
      role="list"
      className={cn(HUB_SURFACE_CLASS_NAME, "relative divide-y divide-border/50 overflow-hidden")}
    >
      {rows.map((row) => {
        const kind = row.offline ? "offline" : resolveInboxGlyph(row.status, false);
        const label = row.offline ? "Offline" : inboxGlyphLabel(row.status, false);
        const atRest = !row.offline && row.status.state === "idle";
        const asks = !row.offline && row.status.state === "needs-input";
        return (
          <li key={row.key} {...{ [HUB_ITEM_ATTRIBUTE]: row.key }} className="relative">
            <Link
              to="/$environmentId/$threadId"
              params={buildThreadRouteParams({
                environmentId: row.environmentId,
                threadId: row.threadId,
              })}
              className="flex min-h-11 min-w-0 items-center gap-3 px-4 py-2 text-sm outline-none transition-colors hover:bg-accent/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
            >
              {/* As wide as an app's icon in the list below, so the names share one edge. */}
              <span className="flex w-7 shrink-0 justify-center">
                <InboxStatusGlyph key={kind} kind={kind} label={atRest ? label : undefined} />
              </span>
              <span className="min-w-0 flex-1 truncate">{row.title}</span>
              <span className={HOME_ROW_DETAIL_CLASS_NAME}>
                <span className="@3xl:truncate">{row.projectLabel}</span>
                {showDevice ? (
                  <>
                    <span className="@3xl:hidden"> · </span>
                    <span className="@3xl:truncate">{row.deviceLabel}</span>
                  </>
                ) : null}
              </span>
              <span
                className={cn(
                  HOME_ROW_VALUE_CLASS_NAME,
                  asks ? "text-warning-foreground" : "text-muted-foreground",
                )}
              >
                {atRest ? shortAge(Date.parse(row.at), nowMs) : <HubChangingText text={label} />}
              </span>
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
