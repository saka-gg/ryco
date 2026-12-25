import {
  aggregateByProject,
  buildProjectTitleMap,
  buildTimeSeries,
  filterBuckets,
  sumTotals,
  type StatRange,
} from "@ryco/client-runtime/usage";
import type { StatisticsSnapshot } from "@ryco/contracts";

import { chartDateIndices, chartDomain, chartTicks } from "./chartGeometry.ts";
import { compact, dayLabel, duration, integer } from "./statisticsFormat.ts";

export type WorkActivityMetric = "turns" | "activeMs" | "files";

/** Every project, or every model. */
export const ALL_WORK = "all";

/** What a person narrowed the Activity view to. */
export interface WorkActivityChoices {
  readonly projectId: string;
  readonly modelKey: string;
  readonly metric: WorkActivityMetric;
}

export const DEFAULT_WORK_ACTIVITY_CHOICES: WorkActivityChoices = {
  projectId: ALL_WORK,
  modelKey: ALL_WORK,
  metric: "turns",
};

export const WORK_ACTIVITY_METRIC_OPTIONS = [
  { value: "turns", label: "Turns" },
  { value: "activeMs", label: "Time" },
  { value: "files", label: "Files" },
] as const satisfies ReadonlyArray<{ value: WorkActivityMetric; label: string }>;

/** How strongly a day is drawn, from none to the busiest. */
export const HEATMAP_OPACITIES = [0, 0.28, 0.5, 0.74, 1] as const;

const PROJECT_COLORS = ["#497ef7", "#00b5b5", "#e99b2a", "#f4455d", "#4ac06c", "#9b61ea"];
const PULL_REQUEST_ROWS = 6;

export type WorkActivityFact = "time" | "turns" | "chats" | "tools" | "files";

/** The weekday a heatmap's first column starts at, from Sunday. */
export function heatmapLeadingDays(firstDate: string | undefined): number {
  return firstDate === undefined ? 0 : new Date(`${firstDate}T00:00:00Z`).getUTCDay();
}

function modelsOf(snapshot: StatisticsSnapshot) {
  return new Map(
    snapshot.dailyBuckets.map((bucket) => [
      JSON.stringify([bucket.model, bucket.provider ?? null]),
      { model: bucket.model, provider: bucket.provider },
    ]),
  );
}

/** Work one device's Ryco observed, as the Activity view reads it. */
export function describeWorkActivity(
  snapshot: StatisticsSnapshot,
  range: StatRange,
  choices: WorkActivityChoices,
) {
  const { projectId, modelKey, metric } = choices;
  const models = modelsOf(snapshot);
  const model = models.get(modelKey);
  const buckets = filterBuckets(snapshot, {
    range,
    projectId: projectId === ALL_WORK ? null : projectId,
    model: model?.model ?? null,
    provider: model?.provider ?? null,
  });
  const totals = sumTotals(buckets);
  const series = buildTimeSeries(snapshot, buckets, range);
  const amountOf = (item: {
    readonly turns: number;
    readonly filesChanged: number;
    readonly activeMs: number;
  }) => (metric === "turns" ? item.turns : metric === "files" ? item.filesChanged : item.activeMs);
  const format = metric === "activeMs" ? duration : integer;

  const activeDays = series.filter((day) => amountOf(day) > 0).length;
  const streak = series.toReversed().findIndex((day) => amountOf(day) <= 0);
  const busiest = series.toSorted((a, b) => amountOf(b) - amountOf(a))[0];
  const busiestAmount = busiest === undefined ? 0 : amountOf(busiest);
  const highest = Math.max(1, ...series.map(amountOf));
  const changes = chartDomain(
    -Math.max(0, ...series.map((day) => day.deletions)),
    Math.max(0, ...series.map((day) => day.additions)),
  );
  const projects = aggregateByProject(buckets, buildProjectTitleMap(snapshot))
    .toSorted((a, b) => b.activeMs - a.activeMs)
    .toSorted((a, b) => amountOf(b) - amountOf(a))
    .slice(0, PROJECT_COLORS.length);
  const largest = Math.max(1, ...projects.map(amountOf));

  return {
    projectChoices: [
      { value: ALL_WORK, label: "All projects" },
      ...snapshot.projects.map((project) => ({
        value: project.id as string,
        label: project.title as string,
      })),
    ],
    modelChoices: [
      { value: ALL_WORK, label: "All models" },
      ...[...models].map(([value, entry]) => ({
        value,
        label: `${entry.model}${entry.provider ? ` · ${entry.provider}` : ""}`,
      })),
    ],
    intro:
      "Work observed by Ryco on this device. Activity uses UTC days; external CLI sessions appear in Usage.",
    facts: [
      {
        id: "time" as const,
        label: "Active time",
        value: duration(totals.activeMs),
        detail: `${compact(totals.totalTokens)} observed tokens`,
      },
      {
        id: "turns" as const,
        label: "Turns",
        value: integer(totals.turns),
        detail: "Completed agent turns",
      },
      {
        id: "chats" as const,
        label: "Chats",
        value: integer(totals.threadsCreated),
        detail: "Conversations started",
      },
      {
        id: "tools" as const,
        label: "Tool uses",
        value: integer(totals.toolUses),
        detail: "Observed invocations",
      },
      {
        id: "files" as const,
        label: "Files changed",
        value: integer(totals.filesChanged),
        detail: `+${integer(totals.additions)} / −${integer(totals.deletions)} lines`,
      },
    ] satisfies ReadonlyArray<{
      id: WorkActivityFact;
      label: string;
      value: string;
      detail: string;
    }>,
    rhythm: {
      leadingDays: heatmapLeadingDays(series[0]?.date),
      prompt: "Tap a day to inspect activity · UTC",
      facts: [
        { label: "Active days", value: integer(activeDays) },
        { label: "Current streak", value: `${streak === -1 ? series.length : streak}d` },
        {
          label: "Busiest UTC day",
          value:
            busiest !== undefined && busiestAmount > 0
              ? `${busiest.date.slice(5)} · ${format(busiestAmount)}`
              : "—",
        },
      ],
    },
    projects: projects.map((project, index) => ({
      id: project.projectId,
      title: project.title,
      label: project.title.length > 14 ? `${project.title.slice(0, 13)}…` : project.title,
      value: format(amountOf(project)),
      share: amountOf(project) / largest,
      color: PROJECT_COLORS[index]!,
    })),
    noProjects: "No project activity yet.",
    changes: {
      facts: [
        { label: "Files", value: integer(totals.filesChanged) },
        { label: "Added", value: `+${integer(totals.additions)}` },
        { label: "Removed", value: `−${integer(totals.deletions)}` },
      ],
      minimum: changes.min,
      maximum: changes.max,
      ticks: chartTicks(changes).map((value) => ({ value, label: compact(Math.abs(value)) })),
      dates: chartDateIndices(series.length, 4).map((index) => ({
        index,
        label: dayLabel(series[index]!.date),
      })),
      prompt: "Daily chart. Touch or drag to inspect values.",
    },
    days: series.map((day) => {
      const amount = amountOf(day);
      return {
        date: day.date,
        label: dayLabel(day.date),
        /** An index into `HEATMAP_OPACITIES`. */
        level: amount > 0 ? Math.min(4, Math.ceil((amount / highest) * 4)) : 0,
        amount: format(amount),
        additions: day.additions,
        deletions: day.deletions,
        added: integer(day.additions),
        removed: integer(day.deletions),
      };
    }),
    sourceControl: {
      facts: [
        { label: "Active", value: integer(snapshot.worktrees.active) },
        { label: "Created", value: integer(snapshot.worktrees.created) },
        { label: "Archived", value: integer(snapshot.worktrees.archived) },
        { label: "Open PRs", value: integer(snapshot.worktrees.openPrs) },
      ],
      pullRequests: snapshot.recentPullRequests.slice(0, PULL_REQUEST_ROWS).map((pr) => ({
        id: `${pr.worktreeId}:${pr.prNumber}`,
        title: pr.prTitle || pr.worktreeTitle || pr.branch,
        detail: `${pr.projectTitle} · #${pr.prNumber} · ${new Date(pr.updatedAt).toLocaleDateString()}`,
        state: pr.prIsDraft ? "Draft" : (pr.prState ?? (pr.active ? "Open" : "Archived")),
        isMerged: pr.prState === "merged",
      })),
      empty: "No projected pull requests yet.",
    },
  };
}
