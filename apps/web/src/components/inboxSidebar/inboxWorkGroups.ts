/**
 * The inbox's work groups: threads that work together, on one machine or several, as one block
 * (`planWorkGroups` decides which). The group's first thread is its host row and carries the
 * others in `delegatedChildren`, as a host of folded children does; `workGroup` marks it.
 */
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  planWorkGroups,
  type SidebarThreadOrStub,
  type WorkGroupItem,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId } from "@ryco/contracts";

import type {
  InboxSidebarEnvironment,
  InboxSidebarRow,
  InboxSidebarSection,
  InboxSidebarSectionKey,
  InboxSidebarThreadState,
} from "./inboxSidebarModel";

/** Where a thread came from and who it talks to, for its hover card. */
export interface InboxRowOrigin {
  readonly startedAt: string;
  /** The thread that started it; null when a person did. */
  readonly startedBy: {
    /** Null while this client does not list that thread. */
    readonly title: string | null;
    readonly machineLabel: string;
    readonly otherMachine: boolean;
    /** Not in this row's group: the row names where it came from instead. */
    readonly outsideGroup: boolean;
  } | null;
  /** Titles of the threads it exchanged messages with. */
  readonly messagesWith: ReadonlyArray<string>;
}

export interface InboxWorkGroupMember {
  readonly depth: number;
  /** Exchanges messages with a thread that neither started it nor was started by it. */
  readonly linked: boolean;
}

export interface InboxWorkGroup {
  /** The user's title, the generated one, or the first thread's. */
  readonly title: string;
  /** Threads that keep a title of the user's; the first one's is shown. See `WorkGroup`. */
  readonly customTitleKeys: ReadonlyArray<string>;
  /** The most pressing state of its unfinished threads; "idle" when they only wait, or none is left. */
  readonly state: InboxSidebarThreadState;
  readonly finished: number;
  readonly total: number;
  /** By thread key, the host included. */
  readonly members: Readonly<Record<string, InboxWorkGroupMember>>;
  /** Keys of the threads that are not finished. */
  readonly unfinishedKeys: ReadonlyArray<string>;
  readonly machines: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
    readonly count: number;
  }>;
  readonly projects: ReadonlyArray<string>;
  /** The earliest start among its running turns. */
  readonly runningSince: string | null;
  /** Its newest activity. */
  readonly updatedAt: string;
}

const STATE_ORDER: ReadonlyArray<InboxSidebarThreadState> = [
  "needs-input",
  "delivery-unknown",
  "working",
  "error",
  "limited",
  "connecting",
  "reconnecting",
  "offline",
];

function earliest(values: ReadonlyArray<string | null>): string | null {
  return values.reduce(
    (first, value) =>
      value !== null && (first === null || Date.parse(value) < Date.parse(first)) ? value : first,
    null,
  );
}

function summarizeGroup(input: {
  readonly rows: ReadonlyArray<InboxSidebarRow>;
  readonly title: string | null;
  readonly customTitleKeys: ReadonlyArray<string>;
  readonly members: InboxWorkGroup["members"];
  readonly isFinished: (row: InboxSidebarRow) => boolean;
}): InboxWorkGroup {
  const { rows } = input;
  const unfinished = rows.filter((row) => !input.isFinished(row));
  const machines = new Map<EnvironmentId, { label: string; count: number }>();
  for (const row of rows) {
    const machine = machines.get(row.environmentId);
    if (machine) machine.count += 1;
    else machines.set(row.environmentId, { label: row.machineLabel, count: 1 });
  }
  return {
    title: input.title ?? rows[0]!.title,
    customTitleKeys: input.customTitleKeys,
    state: STATE_ORDER.find((state) => unfinished.some((row) => row.state === state)) ?? "idle",
    finished: rows.length - unfinished.length,
    total: rows.length,
    members: input.members,
    unfinishedKeys: unfinished.map((row) => row.key),
    machines: [...machines].map(([environmentId, machine]) => ({ environmentId, ...machine })),
    projects: [...new Set(rows.map((row) => row.projectLabel))],
    runningSince: earliest(rows.map((row) => row.runningSince)),
    updatedAt: rows.reduce(
      (latest, row) => (Date.parse(row.updatedAt) > Date.parse(latest) ? row.updatedAt : latest),
      rows[0]!.updatedAt,
    ),
  };
}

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
  const threadByKey = new Map(
    input.threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const environmentById = new Map(
    input.environments.map((environment) => [environment.environmentId, environment]),
  );

  const items = input.rows.flatMap((row): WorkGroupItem[] => {
    const thread = threadByKey.get(row.key);
    if (!thread || row.draftId !== undefined || row.hidden || row.snoozedUntil !== null) return [];
    return [
      {
        key: row.key,
        environmentId: row.environmentId,
        createdAt: thread.createdAt,
        pinned: row.pinned,
        lineage: thread.lineage,
        workGroup: thread.workGroup,
      },
    ];
  });
  const plan = planWorkGroups(items, { recordsByKey: threadByKey });
  const groupByKey = new Map(
    plan.groups.flatMap((group) => group.members.map((member) => [member.key, group] as const)),
  );

  const withOrigin = (row: InboxSidebarRow): InboxSidebarRow => {
    const thread = threadByKey.get(row.key);
    if (!thread) return row;
    const parentKey = plan.startedByKey.get(row.key);
    const parent = parentKey === undefined ? undefined : threadByKey.get(parentKey);
    const remote = thread.workGroup?.startedBy;
    const parentEnvironmentId = parent?.environmentId ?? remote?.environmentId ?? row.environmentId;
    const group = groupByKey.get(row.key);
    return {
      ...row,
      origin: {
        startedAt: thread.createdAt,
        startedBy:
          parentKey === undefined
            ? null
            : {
                title: parent?.title ?? null,
                machineLabel:
                  environmentById.get(parentEnvironmentId)?.label ??
                  remote?.nodeLabel ??
                  row.machineLabel,
                otherMachine: parentEnvironmentId !== row.environmentId,
                outsideGroup: group === undefined || groupByKey.get(parentKey) !== group,
              },
        messagesWith: [...(plan.messagesByKey.get(row.key) ?? [])].flatMap((key) => {
          const title = threadByKey.get(key)?.title;
          return title ? [title] : [];
        }),
      },
    };
  };
  const isLinked = (key: string) =>
    [...(plan.messagesByKey.get(key) ?? [])].some(
      (peer) =>
        threadByKey.has(peer) &&
        plan.startedByKey.get(key) !== peer &&
        plan.startedByKey.get(peer) !== key,
    );

  const rowByKey = new Map(input.rows.map((row) => [row.key, withOrigin(row)]));
  const groups = plan.groups.map((group): InboxSidebarRow => {
    const rows = group.members.map((member) => rowByKey.get(member.key)!);
    const [host, ...others] = rows;
    return {
      ...host!,
      delegatedChildren: others,
      workGroup: summarizeGroup({
        rows,
        title: group.title,
        customTitleKeys: group.customTitleKeys,
        members: Object.fromEntries(
          group.members.map((member) => [
            member.key,
            { depth: member.depth, linked: isLinked(member.key) },
          ]),
        ),
        isFinished: input.isFinished,
      }),
    };
  });
  return {
    groups,
    rest: input.rows.flatMap((row) => (groupByKey.has(row.key) ? [] : [rowByKey.get(row.key)!])),
  };
}

/** A group with work left before a finished one, the most recently active first. */
export function compareWorkGroups(left: InboxSidebarRow, right: InboxSidebarRow): number {
  const a = left.workGroup!;
  const b = right.workGroup!;
  const done = Number(a.finished === a.total) - Number(b.finished === b.total);
  return (
    done || Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || left.key.localeCompare(right.key)
  );
}

/** Rows a group lists before "Show more". */
export const WORK_GROUP_ROW_LIMIT = 10;

/**
 * The rows an open group shows, in its order: every unfinished thread, its first thread and the
 * open one, then finished ones up to the limit.
 */
export function visibleWorkGroupRows(
  host: InboxSidebarRow,
  input: { readonly showAll: boolean; readonly activeThreadKey: string | null },
): ReadonlyArray<InboxSidebarRow> {
  const rows = [host, ...host.delegatedChildren];
  // One row more costs what the "Show 1 more" line would.
  if (input.showAll || rows.length <= WORK_GROUP_ROW_LIMIT + 1) return rows;
  const kept = new Set([host.key, ...(host.workGroup?.unfinishedKeys ?? [])]);
  if (input.activeThreadKey !== null) kept.add(input.activeThreadKey);
  let room = WORK_GROUP_ROW_LIMIT - rows.filter((row) => kept.has(row.key)).length;
  return rows.filter((row) => kept.has(row.key) || room-- > 0);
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
