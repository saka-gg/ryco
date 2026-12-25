import {
  buildUsageBreakdown,
  buildUsageDaySeries,
  filterUsageBuckets,
  filterUsageImports,
  formatUsageCostShare,
  listUsageCostTypeShares,
  sumUsageCostBreakdown,
  sumUsageImports,
  sumUsageTotals,
  USAGE_COST_TYPE_COLORS,
  USAGE_COST_TYPE_LABELS,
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
import { compact, dayLabel, integer, money } from "./statisticsFormat.ts";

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

export const USAGE_METRIC_OPTIONS = [
  { value: "cost", label: "Cost" },
  { value: "tokens", label: "Tokens" },
] as const satisfies ReadonlyArray<{ value: UsageChartMetric; label: string }>;

export const USAGE_BREAKDOWN_OPTIONS = [
  { value: "model", label: "Model" },
  { value: "day", label: "Day" },
] as const satisfies ReadonlyArray<{ value: UsageBreakdownDimension; label: string }>;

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
export function describeCostByType(totals: UsageCostBreakdownTotals) {
  const shares = listUsageCostTypeShares(totals);
  if (shares.length === 0) return null;
  return {
    title: "Cost by type",
    shares: shares.map(({ type, usd, share }) => ({
      id: type,
      label: USAGE_COST_TYPE_LABELS[type],
      color: USAGE_COST_TYPE_COLORS[type],
      share,
      cost: money(usd),
      percent: formatUsageCostShare(share),
    })),
    speedPremium:
      totals.speedPremiumUsd > 0
        ? { label: "Fast-mode premium (included)", value: money(totals.speedPremiumUsd) }
        : null,
    note:
      totals.otherUsd > 0 && totals.unsplitBucketCount > 0
        ? "Some cost could not be split: provider-reported costs without published rates, or nodes that need an update."
        : null,
  };
}

const dayValue = (day: UsageDayPoint, provider: UsageProviderKind, metric: UsageChartMetric) =>
  day[`${provider}${metric === "cost" ? "Cost" : "Tokens"}`];

/** The daily chart, without its days: `usageChartDay` reads one. A gap stays a gap. */
export function describeUsageChart(points: ReadonlyArray<UsageDayPoint>, metric: UsageChartMetric) {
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
      label: metric === "cost" ? `$${value.toFixed(1)}` : compact(value),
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
    prompt: "Daily usage chart. Touch to inspect values.",
  };
}

/** What each of the chart's providers recorded on one day. */
export function usageChartDay(
  day: UsageDayPoint,
  metric: UsageChartMetric,
  series: ReadonlyArray<{ readonly id: UsageProviderKind; readonly label: string }>,
) {
  const label = dayLabel(day.date);
  const values = series.map(({ id }) => dayValue(day, id, metric));
  const texts = values.map((value) =>
    metric === "cost" ? money(value) : value === null ? "Unavailable" : integer(value),
  );
  return {
    label,
    values,
    texts,
    spoken: `${label}, ${series.map((provider, index) => `${provider.label} ${texts[index]}`).join(", ")}`,
  };
}

function describeImports(summary: MergedUsageSummary, choices: RecordedUsageChoices) {
  const imports = filterUsageImports(summary, choices.providers);
  if (imports.length === 0) return null;
  const totals = sumUsageImports(imports);
  const pages = Math.ceil(imports.length / IMPORTS_PER_PAGE);
  const page = Math.min(choices.importPage, pages - 1);
  return {
    title: "Cursor exported events and billed cost",
    note: "Saved Cursor Admin API exports. Billed costs include Cursor fees and remain separate from model costs. Events missing token fields do not contribute tokens.",
    totals: [
      totals.requests === null
        ? "Requests unavailable"
        : `${integer(totals.requests)} exported events`,
      ...totals.costs.map((cost) => `${cost.value.toLocaleString()} ${cost.currency} billed cost`),
    ],
    rows: imports
      .toSorted((left, right) => right.date.localeCompare(left.date))
      .slice(page * IMPORTS_PER_PAGE, (page + 1) * IMPORTS_PER_PAGE)
      .map((row) => ({
        id: row.recordId,
        label: `${dayLabel(row.date)}${row.model ? ` · ${prettyModel(row.model)}` : ""}`,
        value:
          row.metric === "requests"
            ? `${integer(row.value)} events`
            : `${row.value.toLocaleString()} ${row.currency}`,
      })),
    paging:
      pages > 1
        ? {
            label: `${page + 1} / ${pages}`,
            previousLabel: "Previous",
            previous: page > 0 ? page - 1 : null,
            nextLabel: "Next",
            next: page < pages - 1 ? page + 1 : null,
          }
        : null,
  };
}

function pricingLabel(summary: MergedUsageSummary) {
  const states = summary.environments.flatMap((environment) =>
    environment.summary ? [environment.summary.pricing.state] : [],
  );
  const all = (wanted: (typeof states)[number]) => states.every((state) => state === wanted);
  if (states.length === 0 || all("unavailable")) return "Unavailable";
  if (all("live")) return "Live";
  return all("cached") ? "Cached" : "Mixed";
}

function pricedCoverage({ pricedTokenCount, unpricedTokenCount }: UsageTotals) {
  const known = pricedTokenCount + unpricedTokenCount;
  return known ? Math.round((pricedTokenCount / known) * 100) : 0;
}

export type UsageCoverageFact = "sources" | "scan" | "pricing" | "state";

/** Provider-recorded usage as the Usage view reads it: totals, chart, breakdown and coverage. */
export function describeRecordedUsage(summary: MergedUsageSummary, choices: RecordedUsageChoices) {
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
    intro:
      "Provider-recorded usage from supported local histories on the selected machines. This includes sessions run outside Ryco and is intentionally not attributed to projects.",
    providers: USAGE_PROVIDERS.map((provider) => ({
      id: provider,
      label: USAGE_PROVIDER_LABELS[provider],
      color: USAGE_PROVIDER_COLORS[provider],
      isShown: providers.includes(provider),
    })),
    issues: issues.map((source) => ({
      id: `${source.environmentId}:${source.sourceId}`,
      text: `${USAGE_PROVIDER_LABELS[source.provider]} · ${source.environmentLabel}: ${source.message ?? source.diagnosticCode ?? source.status}`,
    })),
    imports: describeImports(summary, choices),
    /** In place of everything below, when nothing matched. */
    empty:
      buckets.length === 0
        ? {
            title: "No usage in this range",
            detail:
              "No provider-recorded usage matched these filters. See source coverage below for unavailable history.",
          }
        : null,
    cost: {
      title: "RAW API-EQUIVALENT COST",
      value: totals.estimatedCostUsd === null ? "Unavailable" : money(totals.estimatedCostUsd),
      note: "Estimate based on published API rates and recorded billing speed. Subscription, credits, batch, negotiated, and provider billing may differ.",
      facts: [
        { label: "Priced coverage", value: `${pricedCoverage(totals)}% of tokens` },
        { label: "Estimated cache savings", value: money(totals.estimatedCacheSavingsUsd) },
        { label: "Provider-recorded tokens", value: integer(totals.totalTokens) },
      ],
      byType: costTotals ? describeCostByType(costTotals) : null,
    },
    points,
    chart: {
      title: "Usage over time",
      detail: `Daily values in ${summary.timeZone}`,
      ...describeUsageChart(points, metric),
    },
    metrics: [
      { label: "Total tokens", value: compact(totals.totalTokens), detail: null },
      { label: "Sessions", value: integer(totals.distinctSessionCount), detail: null },
      { label: "Responses", value: integer(totals.responseCount), detail: null },
      {
        label: "Cache read",
        value: `${Math.round((usageCacheReadShare(totals) ?? 0) * 100)}%`,
        detail: null,
      },
      {
        label: "Reasoning",
        value: totals.reasoningTokens === null ? "Unavailable" : compact(totals.reasoningTokens),
        detail: "included in output",
      },
    ],
    breakdown: buildUsageBreakdown(buckets, breakdown)
      .slice(0, BREAKDOWN_ROWS)
      .map((row) => ({
        id: row.key,
        title: breakdown === "day" ? dayLabel(row.label) : prettyModel(row.label),
        detail: row.provider ? USAGE_PROVIDER_LABELS[row.provider] : `${row.responses} responses`,
        tokens: compact(row.tokens),
        tokensDetail: "tokens",
        cost: money(row.costUsd),
        costDetail: row.unpricedTokens ? `${compact(row.unpricedTokens)} unpriced` : "estimated",
      })),
    coverage: [
      {
        id: "sources" as const,
        label: "Transcript sources",
        value: `${included.length} included`,
        detail: summary.duplicateSourceCount
          ? `${summary.duplicateSourceCount} duplicate source excluded`
          : "No physical duplicates detected",
      },
      {
        id: "scan" as const,
        label: "Last scan",
        value: latestScan
          ? new Date(latestScan).toLocaleString(undefined, {
              month: "short",
              day: "numeric",
              hour: "numeric",
              minute: "2-digit",
            })
          : "Not scanned",
        detail: `${sum((source) => source.reusedCacheFileCount)} cached files reused`,
      },
      {
        id: "pricing" as const,
        label: "Pricing",
        value: pricingLabel(summary),
        detail: pricingFetch
          ? `Rates fetched ${new Date(pricingFetch).toLocaleString()}`
          : "Token totals remain available without rates",
      },
      {
        id: "state" as const,
        label: "Coverage state",
        value: issues.length ? `${issues.length} source notices` : "Complete",
        detail: summary.environmentOnlyDeduplicationWarning
          ? "Some sources could only be scoped per environment"
          : `${sum((source) => source.malformedLineCount)} malformed lines skipped`,
      },
    ] satisfies ReadonlyArray<{
      id: UsageCoverageFact;
      label: string;
      value: string;
      detail: string;
    }>,
  };
}
