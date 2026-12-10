import { useMemo, useState } from "react";
import {
  ActivityIcon,
  BarChart3Icon,
  ClockIcon,
  CpuIcon,
  DollarSignIcon,
  FileDiffIcon,
  GitBranchIcon,
  LayersIcon,
  MessagesSquareIcon,
  PieChartIcon,
  RefreshCwIcon,
  TriangleAlertIcon,
} from "lucide-react";

import { Button } from "../ui/button";
import { chartColor } from "../ui/chart";
import { formatModelLabel } from "~/lib/statisticsFormat";
import { SettingsPageContainer } from "./settingsLayout";
import { ActivityHeatmap } from "./statistics/ActivityHeatmap";
import {
  CodeChangesChart,
  ProjectBars,
  ProviderDonut,
  TokensOverTimeChart,
} from "./statistics/charts";
import { ModelLeaderboard } from "./statistics/ModelLeaderboard";
import { Panel, StaleSnapshotNotice, StatCard, StatePanel, StatSkeleton } from "./statistics/parts";
import { StatFilters } from "./statistics/StatFilters";
import {
  aggregateByModel,
  aggregateByProject,
  aggregateByProvider,
  aggregateCost,
  buildProjectTitleMap,
  buildTimeSeries,
  filterBuckets,
  percentChange,
  previousTotals,
  type StatFilter,
  sumTotals,
} from "./statistics/selectors";
import { useStatistics } from "./statistics/useStatistics";
import { useStatisticsFormat } from "./statistics/useStatisticsFormat";

export function StatisticsPanel() {
  const format = useStatisticsFormat();
  const { t } = format;
  const { snapshot, loading, error, refresh, refreshing } = useStatistics();
  const [filter, setFilter] = useState<StatFilter>({
    range: "30d",
    projectId: null,
    model: null,
    provider: null,
  });

  const derived = useMemo(() => {
    if (!snapshot) {
      return null;
    }
    const filtered = filterBuckets(snapshot, filter);
    const projectTitle = buildProjectTitleMap(snapshot);
    const models = aggregateByModel(filtered);
    const totalsAllModels = models.reduce((acc, entry) => acc + entry.totalTokens, 0);
    return {
      totals: sumTotals(filtered),
      previous: previousTotals(snapshot, filter),
      models,
      totalsAllModels,
      providers: aggregateByProvider(filtered),
      projects: aggregateByProject(filtered, projectTitle),
      series: buildTimeSeries(snapshot, filtered, filter.range),
      cost: aggregateCost(filtered),
      pricing: snapshot.pricing,
    };
  }, [snapshot, filter]);

  if (loading && !snapshot) {
    return (
      <SettingsPageContainer>
        <StatSkeleton />
      </SettingsPageContainer>
    );
  }

  if (error && !snapshot) {
    return (
      <SettingsPageContainer>
        <StatePanel
          icon={TriangleAlertIcon}
          title={t("panel.loadFailed")}
          description={error}
          action={
            <Button size="sm" variant="outline" onClick={refresh}>
              <RefreshCwIcon /> {t("panel.tryAgain")}
            </Button>
          }
        />
      </SettingsPageContainer>
    );
  }

  if (!snapshot || !derived) {
    return null;
  }

  const hasAnyData = snapshot.dailyBuckets.length > 0;
  const { totals, previous, models, totalsAllModels, providers, projects, series, cost, pricing } =
    derived;
  const topModel = models[0];
  const topModelShare =
    topModel && totalsAllModels > 0
      ? Math.round((topModel.totalTokens / totalsAllModels) * 100)
      : 0;
  const tokenSpark = series.map((point) => point.totalTokens);
  const activeSpark = series.map((point) => point.activeMs);
  const uncategorizedTokens = Math.max(
    0,
    totals.totalTokens - totals.inputTokens - totals.outputTokens,
  );
  const tokenSubtitle =
    uncategorizedTokens > 0
      ? t("panel.tokensSplitOther", {
          input: format.tokens(totals.inputTokens),
          output: format.tokens(totals.outputTokens),
          other: format.tokens(uncategorizedTokens),
        })
      : t("panel.tokensSplit", {
          input: format.tokens(totals.inputTokens),
          output: format.tokens(totals.outputTokens),
        });
  const hasUncategorizedSeries = series.some((point) => point.uncategorizedTokens > 0);
  const attributionNote =
    snapshot.tokenAttribution === "thread-cumulative"
      ? t("panel.attribution.cumulative")
      : snapshot.tokenAttribution === "mixed"
        ? t("panel.attribution.mixed")
        : t("panel.attribution.exact");

  return (
    <SettingsPageContainer>
      <div className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h1 className="font-semibold text-foreground text-lg">{t("panel.title")}</h1>
            <p className="text-muted-foreground text-xs">
              {t("panel.subtitle", { time: format.timestamp(snapshot.generatedAt) })}
            </p>
          </div>
          <Button
            size="xs"
            variant="outline"
            onClick={refresh}
            disabled={refreshing}
            aria-label={t("panel.refreshLabel")}
          >
            <RefreshCwIcon className={refreshing ? "animate-spin" : undefined} />
            {t("panel.refresh")}
          </Button>
        </div>
        <StatFilters
          filter={filter}
          onChange={setFilter}
          projects={snapshot.projects}
          models={snapshot.models}
        />
        {error ? <StaleSnapshotNotice generatedAt={snapshot.generatedAt} error={error} /> : null}
      </div>

      {!hasAnyData ? (
        <StatePanel
          icon={BarChart3Icon}
          title={t("panel.emptyTitle")}
          description={t("panel.emptyDescription")}
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <StatCard
              label={t("card.totalTokens")}
              icon={CpuIcon}
              value={format.tokens(totals.totalTokens)}
              sub={tokenSubtitle}
              delta={percentChange(totals.totalTokens, previous?.totalTokens)}
              sparkline={tokenSpark}
            />
            <StatCard
              label={t("card.cost")}
              icon={DollarSignIcon}
              value={
                cost.priced
                  ? t("format.approximate", { value: format.estimatedUsd(cost.usd) })
                  : "—"
              }
              sub={
                pricing === undefined
                  ? t("card.costUpdateNode")
                  : !cost.priced && cost.hasUnpriced
                    ? pricing === "unavailable"
                      ? t("card.costNoPriceList")
                      : t("card.costNoPrices")
                    : cost.hasUnpriced
                      ? t("card.costExcludesUnpriced")
                      : t("card.costEstimated")
              }
            />
            <StatCard
              label={t("card.topModel")}
              icon={LayersIcon}
              value={
                <span
                  className="block max-w-full truncate text-lg"
                  title={topModel ? formatModelLabel(topModel.model) : undefined}
                >
                  {topModel ? formatModelLabel(topModel.model) : "—"}
                </span>
              }
              sub={
                topModel
                  ? t("card.topModelShare", {
                      provider: format.provider(topModel.provider),
                      share: format.formatters.percent(topModelShare / 100),
                    })
                  : t("card.topModelNone")
              }
            />
            <StatCard
              label={t("card.chats")}
              icon={MessagesSquareIcon}
              value={format.integer(totals.threadsCreated)}
              sub={t("card.chatsSub")}
              delta={percentChange(totals.threadsCreated, previous?.threadsCreated)}
            />
            <StatCard
              label={t("card.activeTime")}
              icon={ClockIcon}
              value={format.duration(totals.activeMs)}
              sub={t("card.turns", { count: totals.turns, value: format.integer(totals.turns) })}
              delta={percentChange(totals.activeMs, previous?.activeMs)}
              sparkline={activeSpark}
            />
          </div>

          <Panel title={t("panel.tokensOverTime")} icon={BarChart3Icon} bodyClassName="p-4">
            <TokensOverTimeChart data={series} />
            <div className="mt-2 flex items-center gap-4 px-1 text-[11px] text-muted-foreground">
              <LegendDot colorIndex={0} label={t("series.input")} />
              <LegendDot colorIndex={1} label={t("series.output")} />
              {hasUncategorizedSeries ? (
                <LegendDot colorIndex={2} label={t("series.other")} />
              ) : null}
            </div>
          </Panel>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel
              title={t("panel.models")}
              icon={LayersIcon}
              bodyClassName="overflow-hidden"
              action={
                <span className="text-[11px] text-muted-foreground">
                  {t("panel.modelsTotal", { count: models.length })}
                </span>
              }
            >
              <ModelLeaderboard models={models} />
            </Panel>
            <Panel title={t("panel.byProvider")} icon={PieChartIcon} bodyClassName="p-4">
              <ProviderDonut data={providers} />
            </Panel>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={t("panel.byProject")} icon={BarChart3Icon} bodyClassName="p-4">
              <ProjectBars data={projects} />
            </Panel>
            <Panel title={t("panel.activity")} icon={ActivityIcon} bodyClassName="p-4">
              <ActivityHeatmap points={series} metric="turns" />
              <p className="mt-3 text-[11px] text-muted-foreground">{t("panel.turnsPerDay")}</p>
            </Panel>
          </div>

          <div className="grid gap-4 lg:grid-cols-2">
            <Panel title={t("panel.codeChanges")} icon={FileDiffIcon} bodyClassName="p-4">
              <div className="mb-3 flex items-center gap-4 text-sm">
                <Metric label={t("metric.files")} value={format.integer(totals.filesChanged)} />
                <Metric
                  label={t("metric.added")}
                  value={`+${format.integer(totals.additions)}`}
                  tone="success"
                />
                <Metric
                  label={t("metric.removed")}
                  value={`−${format.integer(totals.deletions)}`}
                  tone="destructive"
                />
              </div>
              <CodeChangesChart data={series} />
            </Panel>
            <Panel title={t("panel.sourceControl")} icon={GitBranchIcon} bodyClassName="p-4">
              <div className="grid grid-cols-2 gap-3">
                <Metric
                  label={t("metric.worktrees")}
                  value={format.integer(snapshot.worktrees.created)}
                />
                <Metric
                  label={t("metric.active")}
                  value={format.integer(snapshot.worktrees.active)}
                />
                <Metric
                  label={t("metric.openPrs")}
                  value={format.integer(snapshot.worktrees.openPrs)}
                />
                <Metric label={t("metric.toolUses")} value={format.integer(totals.toolUses)} />
              </div>
              {totals.commits + totals.pushes > 0 ? (
                <div className="mt-3 grid grid-cols-2 gap-3 border-border/60 border-t pt-3">
                  <Metric label={t("metric.commits")} value={format.integer(totals.commits)} />
                  <Metric label={t("metric.pushes")} value={format.integer(totals.pushes)} />
                </div>
              ) : (
                <p className="mt-3 border-border/60 border-t pt-3 text-[11px] text-muted-foreground">
                  {t("metric.notRecorded")}
                </p>
              )}
            </Panel>
          </div>

          <p className="px-1 text-[11px] text-muted-foreground/80">
            {attributionNote} {t("panel.costNote")}
          </p>
        </>
      )}
    </SettingsPageContainer>
  );
}

function LegendDot({ colorIndex, label }: { colorIndex: number; label: string }) {
  return (
    <span className="inline-flex items-center gap-1.5">
      <span
        className="size-2.5 rounded-[3px]"
        style={{ backgroundColor: chartColor(colorIndex) }}
      />
      {label}
    </span>
  );
}

function Metric({
  label,
  value,
  tone,
}: {
  label: string;
  value: string;
  tone?: "success" | "destructive";
}) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="text-[11px] text-muted-foreground uppercase tracking-[0.06em]">{label}</span>
      <span
        className={
          tone === "success"
            ? "font-semibold text-base text-success-foreground tabular-nums"
            : tone === "destructive"
              ? "font-semibold text-base text-destructive tabular-nums"
              : "font-semibold text-base text-foreground tabular-nums"
        }
      >
        {value}
      </span>
    </div>
  );
}
