import { isWorkGroupDone, visibleWorkGroupRows } from "@ryco/client-runtime/state/threads";

import { summarizeDelegatedGroup } from "./inboxDelegationModel";
import type { InboxSection, InboxThreadRow, InboxWorkGroup } from "./inboxModel";

/** How a thread's row reads inside its open work group. */
export interface InboxGroupMember {
  /** Started by another thread of the group: one step in, however deep. */
  readonly nested: boolean;
  /** Exchanges messages with a thread other than its parent and children. */
  readonly linked: boolean;
  /** The group spans several of these, so the row names its own. */
  readonly namesProject: boolean;
  readonly namesMachine: boolean;
}

/** The person's choice to open or close a group; it lapses once the group finishes or resumes. */
export interface InboxGroupChoice {
  readonly open: boolean;
  readonly done: boolean;
}

export type InboxListItem =
  | {
      readonly kind: "section";
      readonly key: string;
      readonly sectionKey: InboxSection["key"];
      readonly title: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "thread";
      readonly key: string;
      readonly row: InboxThreadRow;
      /** A delegated child shown inside its open parent's group. */
      readonly nested?: boolean;
      /** Set on a row of an open work group. */
      readonly member?: InboxGroupMember;
      /** Its approval can be answered right under the row. */
      readonly answersHere?: boolean;
    }
  | {
      /** A work group's line; its threads follow while it is open. */
      readonly kind: "work-group";
      readonly key: string;
      readonly hostKey: string;
      readonly group: InboxWorkGroup;
      readonly expanded: boolean;
    }
  | {
      readonly kind: "work-group-more";
      readonly key: string;
      readonly hostKey: string;
      /** Finished threads left out; 0 when all show and the row folds them again. */
      readonly remaining: number;
    }
  | {
      /** The folded line under a parent: "3 delegated · 2 working · 1 done". */
      readonly kind: "delegated-group";
      readonly key: string;
      readonly hostKey: string;
      readonly hostTitle: string;
      readonly summary: string;
      readonly count: number;
      readonly expanded: boolean;
    }
  | { readonly kind: "show-more"; readonly key: string; readonly remaining: number };

export const MOBILE_SETTLED_PAGE_SIZE = 20;

export function flattenInboxSections(input: {
  readonly sections: ReadonlyArray<InboxSection>;
  readonly settledOpen: boolean;
  readonly snoozedOpen?: boolean;
  /** The Hidden shelf starts collapsed, like Snoozed. */
  readonly hiddenOpen?: boolean;
  readonly settledVisibleCount: number;
  /** Parents whose delegated group is open; every group starts folded. */
  readonly openDelegatedHostKeys?: ReadonlySet<string>;
  /** By the key of the group's first thread. */
  readonly groupChoices?: ReadonlyMap<string, InboxGroupChoice>;
  /** Groups that list all their threads, past the usual limit. */
  readonly uncappedGroupKeys?: ReadonlySet<string>;
}): ReadonlyArray<InboxListItem> {
  const groupItems = (hostKey: string, group: InboxWorkGroup): ReadonlyArray<InboxListItem> => {
    const done = isWorkGroupDone(group);
    const choice = input.groupChoices?.get(hostKey);
    // Open while there is work left in it, closed once it is finished.
    const expanded = choice?.done === done ? choice.open : !done;
    const header = {
      kind: "work-group" as const,
      key: `group:${hostKey}`,
      hostKey,
      group,
      expanded,
    };
    if (!expanded) return [header];
    const showAll = input.uncappedGroupKeys?.has(hostKey) === true;
    const rows = visibleWorkGroupRows(group.rows, {
      unfinishedKeys: group.unfinishedKeys,
      showAll,
      activeThreadKey: null,
    });
    const remaining = group.rows.length - rows.length;
    return [
      header,
      ...rows.map((row) => ({
        kind: "thread" as const,
        // A thread that waits for the person stands in Needs you as well.
        key: `member:${row.key}`,
        row,
        member: {
          nested: (group.members[row.key]?.depth ?? 0) > 0,
          linked: group.members[row.key]?.linked === true,
          namesProject: group.projects.length > 1,
          namesMachine: group.machines.length > 1,
        },
      })),
      ...(remaining > 0 || showAll
        ? [{ kind: "work-group-more" as const, key: `group-more:${hostKey}`, hostKey, remaining }]
        : []),
    ];
  };
  const threadItems = (row: InboxThreadRow): ReadonlyArray<InboxListItem> => {
    if (row.workGroup) return groupItems(row.key, row.workGroup);
    const children = row.delegatedChildren ?? [];
    if (children.length === 0) return [{ kind: "thread", key: row.key, row }];
    const open = input.openDelegatedHostKeys?.has(row.key) === true;
    return [
      { kind: "thread", key: row.key, row },
      {
        kind: "delegated-group",
        key: `delegated:${row.key}`,
        hostKey: row.key,
        hostTitle: row.title,
        summary: summarizeDelegatedGroup(children).text,
        count: children.length,
        expanded: open,
      },
      ...(open
        ? children.map((child) => ({
            kind: "thread" as const,
            key: child.key,
            row: child,
            nested: true,
          }))
        : []),
    ];
  };
  return input.sections.flatMap((section): ReadonlyArray<InboxListItem> => {
    const expanded =
      section.key === "snoozed"
        ? input.snoozedOpen === true
        : section.key === "hidden"
          ? input.hiddenOpen === true
          : section.key !== "settled" || input.settledOpen;
    const visibleRows =
      section.key === "settled" ? section.rows.slice(0, input.settledVisibleCount) : section.rows;
    return [
      {
        kind: "section",
        key: `section:${section.key}`,
        sectionKey: section.key,
        title: section.title,
        count: section.rows.length,
        expanded,
      },
      ...(!expanded
        ? []
        : section.key === "needs-you"
          ? visibleRows
              .flatMap(threadItems)
              .map((item) =>
                item.kind === "thread" && item.row.needsApproval === true
                  ? { ...item, answersHere: true }
                  : item,
              )
          : visibleRows.flatMap(threadItems)),
      ...(section.key === "settled" && expanded && visibleRows.length < section.rows.length
        ? [
            {
              kind: "show-more" as const,
              key: "settled:show-more",
              remaining: section.rows.length - visibleRows.length,
            },
          ]
        : []),
    ];
  });
}

/**
 * The thread row at a zero-based position among the rows the list shows, or
 * null. Command-1 through Command-9 open these, so they follow what the user
 * sees: the current search and machine filter, section order, collapsed
 * sections (skipped) and the settled rows loaded so far.
 */
export function inboxThreadAtPosition(
  items: ReadonlyArray<InboxListItem>,
  position: number,
): InboxThreadRow | null {
  if (position < 0) return null;
  let remaining = position;
  for (const item of items) {
    if (item.kind !== "thread") continue;
    if (remaining === 0) return item.row;
    remaining -= 1;
  }
  return null;
}
