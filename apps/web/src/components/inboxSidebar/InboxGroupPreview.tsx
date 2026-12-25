import { Fragment } from "react";

import { formatRelativeTimeLabel } from "../../timestampFormat";
import { DeviceIcon } from "../DeviceIcon";
import { InboxPullRequestBadges } from "./InboxPullRequestBadges";
import { inboxGlyphLabel } from "./inboxRowPresentation";
import type { InboxSidebarRow } from "./inboxSidebarModel";
import type { InboxWorkGroup } from "./inboxWorkGroups";

/** What a work group's header hands the shared preview card. */
export interface InboxGroupPreviewPayload {
  readonly group: InboxWorkGroup;
  readonly host: InboxSidebarRow;
}

/** "1 needs approval · 2 working · 3 finished": every thread once, unfinished ones by state. */
function groupCounts(payload: InboxGroupPreviewPayload): ReadonlyArray<string> {
  const unfinished = new Set(payload.group.unfinishedKeys);
  const counts = new Map<string, number>();
  for (const row of [payload.host, ...payload.host.delegatedChildren]) {
    if (!unfinished.has(row.key)) continue;
    const label = inboxGlyphLabel(row, false).toLowerCase();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  const { finished } = payload.group;
  return [
    ...[...counts].map(([label, count]) => `${count} ${label}`),
    ...(finished > 0 ? [`${finished} finished`] : []),
  ];
}

export function InboxGroupPreview({ payload }: { readonly payload: InboxGroupPreviewPayload }) {
  const { group, host } = payload;
  const pullRequests = [
    ...new Map(
      [host, ...host.delegatedChildren].flatMap((row) =>
        row.pullRequest ? [[`${row.projectLabel}#${row.pullRequest.number}`, row.pullRequest]] : [],
      ) as Array<[string, NonNullable<InboxSidebarRow["pullRequest"]>]>,
    ).values(),
  ];
  return (
    <div className="w-[18.875rem] space-y-2 py-1.5 text-left" data-testid="inbox-group-preview">
      <p className="line-clamp-2 text-[13px] leading-[18px] font-semibold text-popover-foreground">
        {group.title}
      </p>
      <p className="text-[11.5px] leading-4 text-muted-foreground">
        {groupCounts(payload).map((count, index) => (
          // A count never breaks from what it counts.
          <Fragment key={count}>
            {index > 0 ? " · " : null}
            <span className="whitespace-nowrap">{count}</span>
          </Fragment>
        ))}
      </p>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1.5 border-t border-border/60 pt-2 text-[11px] leading-4 text-muted-foreground">
        <dt>Started</dt>
        <dd className="truncate text-popover-foreground/90">
          {`${host.origin ? formatRelativeTimeLabel(host.origin.startedAt) : ""} with ${host.title}`}
        </dd>
        <dt>{group.machines.length === 1 ? "Machine" : "Machines"}</dt>
        <dd className="space-y-1">
          {group.machines.map((machine) => (
            <span key={machine.environmentId} className="flex min-w-0 items-center gap-1.5">
              <DeviceIcon
                environmentId={machine.environmentId}
                label={machine.label}
                className="size-3 shrink-0"
              />
              <span className="truncate text-popover-foreground/90">{machine.label}</span>
              <span className="ml-auto shrink-0 tabular-nums">
                {`${machine.count} ${machine.count === 1 ? "thread" : "threads"}`}
              </span>
            </span>
          ))}
        </dd>
        <dt>{group.projects.length === 1 ? "Project" : "Projects"}</dt>
        <dd className="text-popover-foreground/90">{group.projects.join(", ")}</dd>
        {pullRequests.length > 0 ? (
          <>
            <dt>Pull requests</dt>
            <dd className="flex flex-wrap gap-1">
              <InboxPullRequestBadges
                variant="badges"
                requests={pullRequests}
                stack={null}
                shortName="PR"
              />
            </dd>
          </>
        ) : null}
      </dl>
    </div>
  );
}
