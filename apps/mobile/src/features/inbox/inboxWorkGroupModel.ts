import {
  compareWorkGroupSummaries,
  groupWorkRows,
  type SidebarThreadOrStub,
} from "@ryco/client-runtime/state/threads";

import { buildChatsSections, chatsAttentionOf } from "../home/chatsListModel";
import type { InboxEnvironment, InboxSection, InboxThreadRow } from "./inboxModel";

// Work groups in Chats' All list: threads that work together, on one machine or several, stand
// as one line (`groupWorkRows` decides which, for web too). Needs you still lists every thread
// that waits for the person, grouped or not, so none is missed inside a group.

export interface InboxWorkGroupSource {
  /** Every thread, archived and filtered-out ones included. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<Pick<InboxEnvironment, "environmentId" | "label">>;
}

/**
 * All's sections with the work groups in place of their threads. A group rests in Done once all
 * its threads are settled and stays in Pinned when its first thread is pinned; every other one
 * is in Work groups, the ones with work left first.
 */
export function buildGroupedChatsSections(
  sections: ReadonlyArray<InboxSection>,
  source: InboxWorkGroupSource,
): ReadonlyArray<InboxSection> {
  const { groups, groupedKeys } = groupWorkRows({
    ...source,
    rows: sections.flatMap((section) => section.rows),
    // Snoozed and hidden threads are out of the way on purpose.
    isEligible: (row: InboxThreadRow) =>
      row.attentionState !== "snoozed" && row.attentionState !== "hidden",
    isFinished: (row) => row.finished === true,
  });
  if (groups.length === 0) return buildChatsSections(sections, "all");

  const listed: InboxThreadRow[] = [];
  const hostByKey = new Map<string, InboxThreadRow>();
  for (const { rows, summary } of groups) {
    const host: InboxThreadRow = { ...rows[0]!, workGroup: { ...summary, rows } };
    if (host.pinned || rows.every((row) => row.attentionState === "settled")) {
      for (const row of rows) hostByKey.set(row.key, host);
    } else {
      listed.push(host);
    }
  }
  const placed = new Set<string>();
  const ungrouped = sections.map((section) => ({
    ...section,
    rows: section.rows.flatMap((row) => {
      if (!groupedKeys.has(row.key)) return [row];
      const host = hostByKey.get(row.key);
      // A resting group stands where its first listed thread would.
      if (host === undefined || placed.has(host.key)) return [];
      placed.add(host.key);
      return [host];
    }),
  }));
  const waiting = sections.flatMap((section) =>
    section.rows.filter(
      (row) =>
        chatsAttentionOf(row) === "needs-you" &&
        (section.key === "active" || (section.key === "pinned" && groupedKeys.has(row.key))),
    ),
  );
  const others = buildChatsSections(
    ungrouped.filter((section) => section.rows.length > 0),
    "all",
  ).filter((section) => section.key !== "needs-you");
  const leading = others.filter((section) => section.key === "pinned");
  return [
    ...leading,
    ...(waiting.length > 0
      ? [{ key: "needs-you" as const, title: "Needs you" as const, rows: waiting }]
      : []),
    ...(listed.length > 0
      ? [
          {
            key: "groups" as const,
            title: "Work groups" as const,
            rows: listed.toSorted(
              (left, right) =>
                compareWorkGroupSummaries(left.workGroup!, right.workGroup!) ||
                left.key.localeCompare(right.key),
            ),
          },
        ]
      : []),
    ...others.filter((section) => section.key !== "pinned"),
  ];
}

/** Every thread a section stands for, once, in list order: a group's threads for its line. */
export function inboxSectionThreads(
  sections: ReadonlyArray<InboxSection>,
): ReadonlyArray<InboxThreadRow> {
  const rows = new Map<string, InboxThreadRow>();
  for (const section of sections) {
    for (const row of section.rows) {
      for (const thread of row.workGroup?.rows ?? [row]) {
        if (!rows.has(thread.key)) rows.set(thread.key, thread);
      }
    }
  }
  return [...rows.values()];
}
