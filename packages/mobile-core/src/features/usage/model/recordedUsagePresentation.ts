import {
  buildUsageBreakdown,
  buildUsageDaySeries,
  filterUsageBuckets,
  filterUsageImports,
  listUsageCostTypeShares,
  sumUsageCostBreakdown,
  sumUsageImports,
  sumUsageTotals,
  USAGE_COST_TYPE_COLORS,
  USAGE_PROVIDER_COLORS,
  USAGE_PROVIDER_LABELS,
  USAGE_PROVIDERS,
  usageCacheReadShare,
  type MergedUsageSummary,
  type UsageCostBreakdownTotals,
  type UsageDayPoint,
  type UsageTotals,
} from "@ryco/client-runtime/usage";
import type { UsageProviderKind } from "@ryco/contracts";

import { chartDomain, chartTicks } from "./chartGeometry.ts";
import { statisticsFormat } from "./statisticsFormat.ts";
import { englishUsage, type UsageText } from "../texts.ts";

export type UsageChartMetric = "cost" | "tokens";
export type UsageBreakdownDimension = "model" | "day";

/** What a person narrowed the Usage view to. */
export interface RecordedUsageChoices {
  readonly providers: ReadonlyArray<UsageProviderKind>;
  readonly metric: UsageChartMetric;
  readonly breakdown: UsageBreakdownDimension;
  readonly importPage: number;
}

export const DEFAULT_RECORDED_USAGE_CHOICES: RecordedUsageChoices = {
  providers: USAGE_PROVIDERS,
  metric: "cost",
  breakdown: "model",
  importPage: 0,
};

export const usageMetrics = ({ t }: UsageText) =>
  [
    { value: "cost", label: t("metric.cost") },
    { value: "tokens", label: t("metric.tokens") },
  ] as const satisfies ReadonlyArray<{ value: UsageChartMetric; label: string }>;

export const USAGE_METRIC_OPTIONS = usageMetrics(englishUsage);
export const usageBreakdowns = ({ t }: UsageText) =>
  [
    { value: "model", label: t("metric.model") },
    { value: "day", label: t("metric.day") },
  ] as const satisfies ReadonlyArray<{ value: UsageBreakdownDimension; label: string }>;

export const USAGE_BREAKDOWN_OPTIONS = usageBreakdowns(englishUsage);
const IMPORTS_PER_PAGE = 20;
const BREAKDOWN_ROWS = 20;

/** Adds or takes out a provider; the last one stays. */
export function toggleUsageProvider(
  shown: ReadonlyArray<UsageProviderKind>,
  provider: UsageProviderKind,
): ReadonlyArray<UsageProviderKind> {
  if (!shown.includes(provider)) return [...shown, provider];
  return shown.length > 1 ? shown.filter((item) => item !== provider) : shown;
}

export function prettyModel(model: string) {
  return (model.split("/").at(-1) ?? model)
    .replace(/(\d)-(\d)/g, "$1.$2")
    .split("-")
    .map((segment) =>
      segment.toLowerCase() === "gpt" ? "GPT" : segment.charAt(0).toUpperCase() + segment.slice(1),
    )
    .join(" ");
}

/** Estimated cost by token type; null when nothing is split. */
export function describeCostByType(
  totals: UsageCostBreakdownTotals,
  text: UsageText = englishUsage,
) {
  const { stats } = text;
  const { money, costShare } = statisticsFormat(text);
  const shares = listUsageCostTypeShares(totals);
  if (shares.length === 0) return null;
  return {
    title: stats("costType.title"),
    shares: shares.map(({ type, usd, share }) => ({
      id: type,
      label: stats(`costType.${type}`),
      color: USAGE_COST_TYPE_COLORS[type],
      share,
      cost: money(usd),
      percent: costShare(share),
    })),
    speedPremium:
      totals.speedPremiumUsd > 0
        ? { label: stats("costType.speedPremium"), value: money(totals.speedPremiumUsd) }
        : null,
    note: totals.otherUsd > 0 && totals.unsplitBucketCount > 0 ? stats("costType.unsplit") : null,
  };
}

const dayValue = (day: UsageDayPoint, provider: UsageProviderKind, metric: UsageChartMetric) =>
  day[`${provider}${metric === "cost" ? "Cost" : "Tokens"}`];

/** The daily chart, without its days: `usageChartDay` reads one. A gap stays a gap. */
export function describeUsageChart(
  points: ReadonlyArray<UsageDayPoint>,
  metric: UsageChartMetric,
  text: UsageText = englishUsage,
) {
  const { t } = text;
  const { money, compact, dayLabel } = statisticsFormat(text);
  const valueOf = (day: UsageDayPoint, provider: UsageProviderKind) =>
    dayValue(day, provider, metric);
  const maximum = chartDomain(
    0,
    points.reduce(
      (highest, day) =>
        USAGE_PROVIDERS.reduce(
          (value, provider) => Math.max(value, valueOf(day, provider) ?? 0),
          highest,
        ),
      0,
    ),
  ).max;
  const middle = Math.floor((points.length - 1) / 2);
  return {
    maximum,
    ticks: chartTicks({ min: 0, max: maximum }).map((value) => ({
      value,
      label: metric === "cost" ? money(value, 1) : compact(value),
    })),
    dates: [...new Set([0, middle, points.length - 1])]
      .filter((index) => index >= 0)
      .map((index) => ({ index, label: dayLabel(points[index]!.date) })),
    series: USAGE_PROVIDERS.filter((provider) =>
      points.some((day) => valueOf(day, provider) !== null),
    ).map((provider) => ({
      id: provider,
      label: USAGE_PROVIDER_LABELS[provider],
      color: USAGE_PROVIDER_COLORS[provider],
    })),
    prompt: t("chart.prompt"),
  };
}

/** What each of the chart's providers recorded on one day. */
export function usageChartDay(
  day: UsageDayPoint,
  metric: UsageChartMetric,
  series: ReadonlyArray<{ readonly id: UsageProviderKind; readonly label: string }>,
  text: UsageText = englishUsage,
) {
  const { stats, t } = text;
  const { money, integer, dayLabel } = statisticsFormat(text);
  const label = dayLabel(day.date);
  const values = series.map(({ id }) => dayValue(day, id, metric));
  const texts = values.map((value) =>
    metric === "cost"
      ? money(value)
      : value === null
        ? stats("format.unavailable")
        : integer(value),
  );
  return {
    label,
    values,
    texts,
    spoken: t("chart.spoken", {
      day: label,
      values: series
        .map((provider, index) =>
          t("chart.value", { provider: provider.label, value: texts[index]! }),
        )
        .join(", "),
    }),
  };
}

function describeImports(
  summary: MergedUsageSummary,
  choices: RecordedUsageChoices,
  text: UsageText,
) {
  const { stats, t } = text;
  const { dayLabel, billed } = statisticsFormat(text);
  const imports = filterUsageImports(summary, choices.providers);
  if (imports.length === 0) return null;
  const totals = sumUsageImports(imports);
  const pages = Math.ceil(imports.length / IMPORTS_PER_PAGE);
  const page = Math.min(choices.importPage, pages - 1);
  return {
    title: stats("usage.cursor.title"),
    note: t("imports.note"),
    totals: [
      totals.requests === null
        ? stats("usage.cursor.requestsUnavailable")
        : stats("usage.cursor.exportedEvents", { count: totals.requests }),
      ...totals.costs.map((cost) =>
        stats("usage.cursor.billedCost", {
          amount: billed(cost.value),
          currency: cost.currency,
        }),
      ),
    ],
    rows: imports
      .toSorted((left, right) => right.date.localeCompare(left.date))
      .slice(page * IMPORTS_PER_PAGE, (page + 1) * IMPORTS_PER_PAGE)
      .map((row) => ({
        id: row.recordId,
        label: `${dayLabel(row.date)}${row.model ? ` · ${prettyModel(row.model)}` : ""}`,
        value:
          row.metric === "requests"
            ? stats("usage.cursor.events", { count: row.value })
            : `${billed(row.value)} ${row.currency}`,
      })),
    paging:
      pages > 1
        ? {
            label: t("imports.page", { page: page + 1, total: pages }),
            previousLabel: stats("usage.cursor.previous"),
            previous: page > 0 ? page - 1 : null,
            nextLabel: stats("usage.cursor.next"),
            next: page < pages - 1 ? page + 1 : null,
          }
        : null,
  };
}

function pricingLabel(summary: MergedUsageSummary, { stats }: UsageText) {
  const states = summary.environments.flatMap((environment) =>
    environment.summary ? [environment.summary.pricing.state] : [],
  );
  const all = (wanted: (typeof states)[number]) => states.every((state) => state === wanted);
  if (states.length === 0 || all("unavailable")) return stats("format.unavailable");
  if (all("live")) return stats("usage.pricing.live");
  return all("cached") ? stats("usage.pricing.cached") : stats("usage.pricing.mixed");
}

function pricedCoverage({ pricedTokenCount, unpricedTokenCount }: UsageTotals) {
  const known = pricedTokenCount + unpricedTokenCount;
  return known ? Math.round((pricedTokenCount / known) * 100) : 0;
}

export type UsageCoverageFact = "sources" | "scan" | "pricing" | "state";

/** Provider-recorded usage as the Usage view reads it: totals, chart, breakdown and coverage. */
export function describeRecordedUsage(
  summary: MergedUsageSummary,
  choices: RecordedUsageChoices,
  text: UsageText = englishUsage,
) {
  const { stats, t, format } = text;
  const { compact, dayLabel, integer, money, instant, scanned } = statisticsFormat(text);
  const { providers, metric, breakdown } = choices;
  const buckets = filterUsageBuckets(summary, providers);
  const totals = sumUsageTotals(summary, buckets);
  const costTotals = sumUsageCostBreakdown(buckets);
  const points = buildUsageDaySeries(summary, buckets);
  const included = summary.sources.filter(
    (source) => source.included && providers.includes(source.provider),
  );
  const issues = included.filter((source) => source.status !== "complete");
  const latest = (times: ReadonlyArray<string>) => times.toSorted().at(-1);
  const latestScan = latest(included.map((source) => source.scanFinishedAt));
  const pricingFetch = latest(
    summary.environments.flatMap((environment) =>
      environment.summary?.pricing.fetchedAt ? [environment.summary.pricing.fetchedAt] : [],
    ),
  );
  const sum = (count: (source: (typeof included)[number]) => number) =>
    included.reduce((total, source) => total + count(source), 0);

  return {
    intro: stats("usage.intro"),
    providers: USAGE_PROVIDERS.map((provider) => ({
      id: provider,
      label: USAGE_PROVIDER_LABELS[provider],
      color: USAGE_PROVIDER_COLORS[provider],
      isShown: providers.includes(provider),
    })),
    issues: issues.map((source) => ({
      id: `${source.environmentId}:${source.sourceId}`,
      text: stats("usage.coverage.issue", {
        provider: USAGE_PROVIDER_LABELS[source.provider],
        environment: source.environmentLabel,
        message: source.message ?? source.diagnosticCode ?? source.status,
      }),
    })),
    imports: describeImports(summary, choices, text),
    /** In place of everything below, when nothing matched. */
    empty:
      buckets.length === 0
        ? {
            title: stats("usage.emptyRange"),
            detail: t("usage.empty"),
          }
        : null,
    cost: {
      title: t("usage.cost"),
      value:
        totals.estimatedCostUsd === null
          ? stats("format.unavailable")
          : money(totals.estimatedCostUsd),
      note: stats("usage.rawCostNote"),
      facts: [
        {
          label: stats("usage.pricedCoverage"),
          value: t("usage.priced", { percent: format.percent(pricedCoverage(totals) / 100) }),
        },
        { label: stats("usage.cacheSavings"), value: money(totals.estimatedCacheSavingsUsd) },
        { label: stats("usage.providerTokens"), value: integer(totals.totalTokens) },
      ],
      byType: costTotals ? describeCostByType(costTotals, text) : null,
    },
    points,
    chart: {
      title: stats("usage.overTime"),
      detail: stats("usage.dailyValuesIn", { timeZone: summary.timeZone }),
      ...describeUsageChart(points, metric, text),
    },
    metrics: [
      { label: stats("usage.totalTokens"), value: compact(totals.totalTokens), detail: null },
      { label: stats("usage.sessions"), value: integer(totals.distinctSessionCount), detail: null },
      { label: stats("usage.responses"), value: integer(totals.responseCount), detail: null },
      {
        label: stats("usage.cacheRead"),
        value: format.percent(usageCacheReadShare(totals) ?? 0),
        detail: null,
      },
      {
        label: stats("usage.reasoning"),
        value:
          totals.reasoningTokens === null
            ? stats("format.unavailable")
            : compact(totals.reasoningTokens),
        detail: stats("usage.reasoningDetail"),
      },
    ],
    breakdown: buildUsageBreakdown(buckets, breakdown)
      .slice(0, BREAKDOWN_ROWS)
      .map((row) => ({
        id: row.key,
        title: breakdown === "day" ? dayLabel(row.label) : prettyModel(row.label),
        detail: row.provider
          ? USAGE_PROVIDER_LABELS[row.provider]
          : stats("usage.row.responses", { count: row.responses }),
        tokens: compact(row.tokens),
        tokensDetail: stats("tokenCost.row.tokens"),
        cost: money(row.costUsd),
        costDetail: row.unpricedTokens
          ? stats("tokenCost.row.unpriced", { tokens: compact(row.unpricedTokens) })
          : stats("tokenCost.row.estimated"),
      })),
    coverage: [
      {
        id: "sources" as const,
        label: stats("usage.coverage.sources"),
        value: stats("usage.coverage.included", { count: included.length }),
        detail: summary.duplicateSourceCount
          ? stats("usage.coverage.duplicates", { count: summary.duplicateSourceCount })
          : stats("usage.coverage.noDuplicates"),
      },
      {
        id: "scan" as const,
        label: stats("usage.coverage.lastScan"),
        value: latestScan ? scanned(latestScan) : stats("usage.coverage.notScanned"),
        detail: stats("usage.coverage.reusedFiles", {
          count: sum((source) => source.reusedCacheFileCount),
        }),
      },
      {
        id: "pricing" as const,
        label: stats("usage.pricing.title"),
        value: pricingLabel(summary, text),
        detail: pricingFetch
          ? stats("usage.pricing.fetched", {
              time: instant(pricingFetch),
            })
          : stats("usage.pricing.withoutRates"),
      },
      {
        id: "state" as const,
        label: stats("usage.coverage.state"),
        value: issues.length
          ? stats("usage.coverage.notices", { count: issues.length })
          : stats("usage.coverage.complete"),
        detail: summary.environmentOnlyDeduplicationWarning
          ? stats("usage.coverage.perEnvironment")
          : stats("usage.coverage.malformedLines", {
              count: sum((source) => source.malformedLineCount),
            }),
      },
    ] satisfies ReadonlyArray<{
      id: UsageCoverageFact;
      label: string;
      value: string;
      detail: string;
    }>,
  };
}
