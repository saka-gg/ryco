import type { ReactNode } from "react";

/**
 * What the Hub's own pages are made of. One outline per object: a list or a
 * panel is one surface, and everything inside it is told apart by hairlines and
 * a quiet fill, never by a second box. Its content starts 16px in.
 */
export const HUB_SURFACE_CLASS_NAME =
  "app-surface rounded-2xl border border-border/80 not-dark:bg-clip-padding";

/** A group inside a surface: rows on a fill, divided by hairlines. */
export const HUB_GROUP_CLASS_NAME = "overflow-hidden rounded-xl bg-muted/70";

/** For `DisclosureRegion`: on the motion tokens, so the app's own Motion setting stops it too. */
export const HUB_DISCLOSURE_CLASS_NAME = "duration-(--app-motion-duration-pop)";

/** A section of a Hub page: its name, and what can be done with all of it. */
export function HubSectionHeading({
  title,
  detail,
  actions,
}: {
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="mb-2.5 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 className="flex min-w-0 items-center gap-2 font-medium text-sm">{title}</h2>
      {detail || actions ? (
        <div className="flex items-center gap-2 text-muted-foreground text-xs">
          {detail}
          {actions}
        </div>
      ) : null}
    </div>
  );
}
