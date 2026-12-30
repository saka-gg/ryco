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
import { statisticsFormat } from "./statisticsFormat.ts";
import { englishUsage, type UsageText } from "../texts.ts";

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

export const workMetrics = ({ stats }: UsageText) =>
  [
    { value: "turns", label: stats("activity.metric.turns") },
    { value: "activeMs", label: stats("activity.metric.activeMs") },
    { value: "files", label: stats("activity.metric.files") },
  ] as const;
export const WORK_ACTIVITY_METRIC_OPTIONS = workMetrics(englishUsage);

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
  text: UsageText = englishUsage,
) {
  const { t, stats } = text;
  const { compact, dayLabel, duration, integer, busiestDay, calendar } = statisticsFormat(text);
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

  const metricLabel = stats(`activity.metric.${metric}`);
  return {
    projectChoices: [
      { value: ALL_WORK, label: t("work.allProjects") },
      ...snapshot.projects.map((project) => ({
        value: project.id as string,
        label: project.title as string,
      })),
    ],
    modelChoices: [
      { value: ALL_WORK, label: t("work.allModels") },
      ...[...models].map(([value, entry]) => ({
        value,
        label: `${entry.model}${entry.provider ? ` · ${entry.provider}` : ""}`,
      })),
    ],
    intro: t("work.intro"),
    facts: [
      {
        id: "time" as const,
        label: stats("activity.card.activeTime"),
        value: duration(totals.activeMs),
        detail: stats("activity.card.activeTimeSub", { tokens: compact(totals.totalTokens) }),
      },
      {
        id: "turns" as const,
        label: stats("activity.card.turns"),
        value: integer(totals.turns),
        detail: stats("activity.card.turnsSub"),
      },
      {
        id: "chats" as const,
        label: stats("activity.card.chats"),
        value: integer(totals.threadsCreated),
        detail: stats("activity.card.chatsSub"),
      },
      {
        id: "tools" as const,
        label: stats("activity.card.toolUses"),
        value: integer(totals.toolUses),
        detail: stats("activity.card.toolUsesSub"),
      },
      {
        id: "files" as const,
        label: stats("activity.card.filesChanged"),
        value: integer(totals.filesChanged),
        detail: stats("activity.card.filesChangedSub", {
          added: integer(totals.additions),
          removed: integer(totals.deletions),
        }),
      },
    ] satisfies ReadonlyArray<{
      id: WorkActivityFact;
      label: string;
      value: string;
      detail: string;
    }>,
    rhythm: {
      leadingDays: heatmapLeadingDays(series[0]?.date),
      prompt: t("work.rhythm"),
      facts: [
        { label: stats("activity.activeDays"), value: integer(activeDays) },
        {
          label: stats("activity.currentStreak"),
          value: stats("activity.streakDays", { days: streak === -1 ? series.length : streak }),
        },
        {
          label: stats("activity.busiestDay"),
          value:
            busiest !== undefined && busiestAmount > 0
              ? `${busiestDay(busiest.date)} · ${format(busiestAmount)}`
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
    noProjects: stats("charts.noProjectActivity"),
    changes: {
      facts: [
        { label: stats("activity.files"), value: integer(totals.filesChanged) },
        { label: stats("activity.added"), value: `+${integer(totals.additions)}` },
        { label: stats("activity.removed"), value: `−${integer(totals.deletions)}` },
      ],
      minimum: changes.min,
      maximum: changes.max,
      ticks: chartTicks(changes).map((value) => ({ value, label: compact(Math.abs(value)) })),
      dates: chartDateIndices(series.length, 4).map((index) => ({
        index,
        label: dayLabel(series[index]!.date),
      })),
      prompt: t("work.prompt"),
    },
    days: series.map((day) => {
      const amount = amountOf(day);
      const label = dayLabel(day.date);
      const added = integer(day.additions);
      const removed = integer(day.deletions);
      const value = format(amount);
      return {
        date: day.date,
        label,
        /** An index into `HEATMAP_OPACITIES`. */
        level: amount > 0 ? Math.min(4, Math.ceil((amount / highest) * 4)) : 0,
        amount: value,
        additions: day.additions,
        deletions: day.deletions,
        added,
        removed,
        changesLabel: t("work.changes", { day: label, added, removed }),
        activityLabel: t("work.amount", {
          day: label,
          metric: metricLabel,
          value,
        }),
      };
    }),
    sourceControl: {
      facts: [
        { label: stats("activity.worktrees.active"), value: integer(snapshot.worktrees.active) },
        { label: stats("activity.worktrees.created"), value: integer(snapshot.worktrees.created) },
        {
          label: stats("activity.worktrees.archived"),
          value: integer(snapshot.worktrees.archived),
        },
        { label: stats("activity.worktrees.openPrs"), value: integer(snapshot.worktrees.openPrs) },
      ],
      pullRequests: snapshot.recentPullRequests.slice(0, PULL_REQUEST_ROWS).map((pr) => ({
        id: `${pr.worktreeId}:${pr.prNumber}`,
        title: pr.prTitle || pr.worktreeTitle || pr.branch,
        detail: stats("activity.pullRequestMeta", {
          project: pr.projectTitle,
          number: String(pr.prNumber),
          time: calendar(pr.updatedAt),
        }),
        state: stats(
          `activity.pullRequestState.${pr.prIsDraft ? "draft" : (pr.prState ?? (pr.active ? "active" : "archived"))}`,
        ),
        isMerged: pr.prState === "merged",
      })),
      empty: stats("activity.noPullRequests"),
    },
  };
}
