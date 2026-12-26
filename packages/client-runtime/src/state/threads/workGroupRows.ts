/**
 * Work groups as a client's thread list shows them: which of its rows form a group
 * (`planWorkGroups`), what the group's line says, and where each thread came from. Web and the
 * phone share it, each with its own row type.
 */
import type { EnvironmentId } from "@ryco/contracts";

import { scopedThreadKey, scopeThreadRef } from "../../scoped.ts";
import type { SidebarThreadOrStub } from "./types.ts";
import { planWorkGroups, type WorkGroupItem } from "./workGroups.ts";

/** The most pressing first; "idle" is a thread at rest. */
const STATE_ORDER = [
  "needs-input",
  "delivery-unknown",
  "working",
  "error",
  "limited",
  "connecting",
  "reconnecting",
  "offline",
  "idle",
] as const;

export type WorkGroupState = (typeof STATE_ORDER)[number];

/** What a list row must say to be summarized in a group. */
export interface WorkGroupRow {
  readonly key: string;
  readonly environmentId: EnvironmentId;
  readonly title: string;
  readonly state: string;
  readonly pinned: boolean;
  readonly projectLabel: string;
  /** Start of its running turn, if one runs. */
  readonly runningSince?: string | null;
  readonly updatedAt: string;
}

export interface WorkGroupRowMember {
  readonly depth: number;
  /** Exchanges messages with a thread that neither started it nor was started by it. */
  readonly linked: boolean;
}

export interface WorkGroupSummary {
  /** The user's title, the generated one, or the first thread's. */
  readonly title: string;
  /** Threads that keep a title of the user's; the first one's is shown. See `WorkGroup`. */
  readonly customTitleKeys: ReadonlyArray<string>;
  /** The most pressing state of its unfinished threads; "idle" when they only wait, or none is left. */
  readonly state: WorkGroupState;
  readonly finished: number;
  readonly total: number;
  /** By thread key, the first thread included. */
  readonly members: Readonly<Record<string, WorkGroupRowMember>>;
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

/** Where a thread came from and who it talks to. */
export interface WorkGroupRowOrigin {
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

export interface WorkGroupRowsPlan<Row> {
  readonly groups: ReadonlyArray<{
    /** In the order they started, parents before children; two or more. */
    readonly rows: ReadonlyArray<Row>;
    readonly summary: WorkGroupSummary;
  }>;
  readonly groupedKeys: ReadonlySet<string>;
  readonly originByKey: ReadonlyMap<string, WorkGroupRowOrigin>;
}

const UNKNOWN_MACHINE = "Unknown machine";

export function groupWorkRows<Row extends WorkGroupRow>(input: {
  readonly rows: ReadonlyArray<Row>;
  /** Every thread, so chains walk through archived ones and origins name filtered-out ones. */
  readonly threads: ReadonlyArray<SidebarThreadOrStub>;
  readonly environments: ReadonlyArray<{
    readonly environmentId: EnvironmentId;
    readonly label: string;
  }>;
  /** Snoozed, hidden and unsent threads stay out of groups: they are out of the way on purpose. */
  readonly isEligible: (row: Row) => boolean;
  readonly isFinished: (row: Row) => boolean;
}): WorkGroupRowsPlan<Row> {
  const threadByKey = new Map(
    input.threads.map((thread) => [
      scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id)),
      thread,
    ]),
  );
  const machineLabelById = new Map(
    input.environments.map((environment) => [environment.environmentId, environment.label]),
  );
  const machineLabel = (id: EnvironmentId) => machineLabelById.get(id) || UNKNOWN_MACHINE;

  const items = input.rows.flatMap((row): WorkGroupItem[] => {
    const thread = threadByKey.get(row.key);
    if (!thread || !input.isEligible(row)) return [];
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

  const originByKey = new Map<string, WorkGroupRowOrigin>();
  for (const row of input.rows) {
    const thread = threadByKey.get(row.key);
    if (!thread) continue;
    const parentKey = plan.startedByKey.get(row.key);
    const parent = parentKey === undefined ? undefined : threadByKey.get(parentKey);
    const remote = thread.workGroup?.startedBy;
    const parentEnvironmentId = parent?.environmentId ?? remote?.environmentId ?? row.environmentId;
    const group = groupByKey.get(row.key);
    originByKey.set(row.key, {
      startedAt: thread.createdAt,
      startedBy:
        parentKey === undefined
          ? null
          : {
              title: parent?.title ?? null,
              machineLabel:
                machineLabelById.get(parentEnvironmentId) ??
                remote?.nodeLabel ??
                machineLabel(row.environmentId),
              otherMachine: parentEnvironmentId !== row.environmentId,
              outsideGroup: group === undefined || groupByKey.get(parentKey) !== group,
            },
      messagesWith: [...(plan.messagesByKey.get(row.key) ?? [])].flatMap((key) => {
        const title = threadByKey.get(key)?.title;
        return title ? [title] : [];
      }),
    });
  }
  const isLinked = (key: string) =>
    [...(plan.messagesByKey.get(key) ?? [])].some(
      (peer) =>
        threadByKey.has(peer) &&
        plan.startedByKey.get(key) !== peer &&
        plan.startedByKey.get(peer) !== key,
    );

  const rowByKey = new Map(input.rows.map((row) => [row.key, row]));
  return {
    groups: plan.groups.map((group) => {
      const rows = group.members.map((member) => rowByKey.get(member.key)!);
      return {
        rows,
        summary: summarizeWorkGroup({
          rows,
          title: group.title,
          customTitleKeys: group.customTitleKeys,
          members: Object.fromEntries(
            group.members.map((member) => [
              member.key,
              { depth: member.depth, linked: isLinked(member.key) },
            ]),
          ),
          machineLabel,
          isFinished: input.isFinished,
        }),
      };
    }),
    groupedKeys: new Set(groupByKey.keys()),
    originByKey,
  };
}

function earliest(values: ReadonlyArray<string | null>): string | null {
  return values.reduce(
    (first, value) =>
      value !== null && (first === null || Date.parse(value) < Date.parse(first)) ? value : first,
    null,
  );
}

function summarizeWorkGroup<Row extends WorkGroupRow>(input: {
  readonly rows: ReadonlyArray<Row>;
  readonly title: string | null;
  readonly customTitleKeys: ReadonlyArray<string>;
  readonly members: WorkGroupSummary["members"];
  readonly machineLabel: (environmentId: EnvironmentId) => string;
  readonly isFinished: (row: Row) => boolean;
}): WorkGroupSummary {
  const { rows } = input;
  const unfinished = rows.filter((row) => !input.isFinished(row));
  const machineCounts = new Map<EnvironmentId, number>();
  for (const row of rows) {
    machineCounts.set(row.environmentId, (machineCounts.get(row.environmentId) ?? 0) + 1);
  }
  return {
    title: input.title ?? rows[0]!.title,
    customTitleKeys: input.customTitleKeys,
    state: STATE_ORDER.find((state) => unfinished.some((row) => row.state === state)) ?? "idle",
    finished: rows.length - unfinished.length,
    total: rows.length,
    members: input.members,
    unfinishedKeys: unfinished.map((row) => row.key),
    machines: [...machineCounts].map(([environmentId, count]) => ({
      environmentId,
      label: input.machineLabel(environmentId),
      count,
    })),
    projects: [...new Set(rows.map((row) => row.projectLabel))],
    runningSince: earliest(rows.map((row) => row.runningSince ?? null)),
    updatedAt: rows.reduce(
      (latest, row) => (Date.parse(row.updatedAt) > Date.parse(latest) ? row.updatedAt : latest),
      rows[0]!.updatedAt,
    ),
  };
}

/** Nothing in it has work left, so it starts closed. */
export function isWorkGroupDone(group: WorkGroupSummary): boolean {
  return group.finished === group.total;
}

/** A group with work left before a finished one, the most recently active first. */
export function compareWorkGroupSummaries(left: WorkGroupSummary, right: WorkGroupSummary): number {
  return (
    Number(isWorkGroupDone(left)) - Number(isWorkGroupDone(right)) ||
    Date.parse(right.updatedAt) - Date.parse(left.updatedAt)
  );
}

/** Rows a group lists before "Show more". */
export const WORK_GROUP_ROW_LIMIT = 10;

/**
 * The rows an open group shows, in its order: every unfinished thread, its first thread and the
 * open one, then finished ones up to the limit.
 */
export function visibleWorkGroupRows<Row extends { readonly key: string }>(
  rows: ReadonlyArray<Row>,
  input: {
    readonly unfinishedKeys: ReadonlyArray<string>;
    readonly showAll: boolean;
    readonly activeThreadKey: string | null;
  },
): ReadonlyArray<Row> {
  // One row more costs what the "Show 1 more" line would.
  if (input.showAll || rows.length <= WORK_GROUP_ROW_LIMIT + 1) return rows;
  const kept = new Set([rows[0]!.key, ...input.unfinishedKeys]);
  if (input.activeThreadKey !== null) kept.add(input.activeThreadKey);
  let room = WORK_GROUP_ROW_LIMIT - rows.filter((row) => kept.has(row.key)).length;
  return rows.filter((row) => kept.has(row.key) || room-- > 0);
}

const STATE_LABEL: Readonly<Record<WorkGroupState, string>> = {
  "needs-input": "Needs input",
  "delivery-unknown": "Check delivery",
  working: "Working",
  connecting: "Connecting",
  limited: "Limited",
  error: "Error",
  reconnecting: "Reconnecting",
  offline: "Offline",
  idle: "Finished",
};

export function workGroupStatusLabel(group: WorkGroupSummary): string {
  return group.state === "idle" && !isWorkGroupDone(group) ? "Waiting" : STATE_LABEL[group.state];
}

/** "2 projects · 3 machines"; one of either is named, the machine only where it says something. */
export function workGroupPlacesLabel(
  group: WorkGroupSummary,
  options: { readonly nameMachine: boolean },
): string {
  const { machines, projects } = group;
  return [
    projects.length > 1 ? `${projects.length} projects` : projects[0],
    machines.length > 1
      ? `${machines.length} machines`
      : options.nameMachine
        ? machines[0]?.label
        : undefined,
  ]
    .filter(Boolean)
    .join(" · ");
}

/** "1 needs approval", "2 working", "3 finished": every thread once, unfinished ones by state. */
export function workGroupCounts<Row extends { readonly key: string }>(
  rows: ReadonlyArray<Row>,
  group: WorkGroupSummary,
  stateLabel: (row: Row) => string,
): ReadonlyArray<string> {
  const unfinished = new Set(group.unfinishedKeys);
  const counts = new Map<string, number>();
  for (const row of rows) {
    if (!unfinished.has(row.key)) continue;
    const label = stateLabel(row).toLowerCase();
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [
    ...[...counts].map(([label, count]) => `${count} ${label}`),
    ...(group.finished > 0 ? [`${group.finished} finished`] : []),
  ];
}
