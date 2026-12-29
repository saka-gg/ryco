/**
 * The inbox's work groups: threads that work together, on one machine or several, as one block
 * (`groupWorkRows` decides which). The group's first thread is its host row and carries the
 * others in `delegatedChildren`, as a host of folded children does; `workGroup` marks it.
 */
import {
  compareWorkGroupSummaries,
  groupWorkRows,
  type SidebarThreadOrStub,
  type WorkGroupRowOrigin,
  type WorkGroupSummary,
} from "@ryco/client-runtime/state/threads";

import type {
  InboxSidebarEnvironment,
  InboxSidebarRow,
  InboxSidebarSection,
  InboxSidebarSectionKey,
} from "./inboxSidebarModel";

export type InboxRowOrigin = WorkGroupRowOrigin;
export type InboxWorkGroup = WorkGroupSummary;

/**
 * Splits rows into group hosts and the rows that stand on their own. Drafts, snoozed and hidden
 * rows are in no group: they are out of the way on purpose.
 */
export function groupInboxRows(input: {
  readonly rows: ReadonlyArray<InboxSidebarRow>;
  /** Every thread, so chains walk through archived ones and origins name filtered-out ones. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<InboxSidebarEnvironment>;
  readonly isFinished: (row: InboxSidebarRow) => boolean;
}): { readonly groups: InboxSidebarRow[]; readonly rest: InboxSidebarRow[] } {
  const plan = groupWorkRows({
    ...input,
    isEligible: (row) => row.draftId === undefined && !row.hidden && row.snoozedUntil === null,
  });
  const withOrigin = (row: InboxSidebarRow): InboxSidebarRow => {
    const origin = plan.originByKey.get(row.key);
    return origin ? { ...row, origin } : row;
  };
  return {
    groups: plan.groups.map(({ rows, summary }) => {
      const [host, ...others] = rows.map(withOrigin);
      return { ...host!, delegatedChildren: others, workGroup: summary };
    }),
    rest: input.rows.filter((row) => !plan.groupedKeys.has(row.key)).map(withOrigin),
  };
}

export function compareWorkGroups(left: InboxSidebarRow, right: InboxSidebarRow): number {
  return (
    compareWorkGroupSummaries(left.workGroup!, right.workGroup!) ||
    left.key.localeCompare(right.key)
  );
}

/** The threads waiting for the person, grouped or not; snoozed and hidden ones stay quiet. */
export function selectNeedsYouRows(
  sections: ReadonlyArray<InboxSidebarSection>,
): InboxSidebarRow[] {
  return sections.flatMap((section) =>
    section.key === "snoozed" || section.key === "hidden"
      ? []
      : section.rows
          .flatMap((row) => [row, ...row.delegatedChildren])
          .filter((row) => row.state === "needs-input" && !row.delegatedState),
  );
}

/**
 * Rows per section as the status filter would show them: a filter lists sections without groups
 * or the "Needs you" cards, where a host counts under what its threads are doing.
 */
export function countInboxSections(
  sections: ReadonlyArray<InboxSidebarSection>,
): Partial<Record<InboxSidebarSectionKey, number>> {
  const counts: Partial<Record<InboxSidebarSectionKey, number>> = {};
  for (const section of sections) {
    for (const row of section.rows) {
      const state = row.workGroup?.state ?? row.state;
      const key =
        section.key !== "groups" && section.key !== "active"
          ? section.key
          : state === "needs-input"
            ? "needs-input"
            : section.key === "groups" && (state === "idle" || state === "offline")
              ? "recent"
              : "active";
      counts[key] = (counts[key] ?? 0) + 1;
    }
  }
  return counts;
}
