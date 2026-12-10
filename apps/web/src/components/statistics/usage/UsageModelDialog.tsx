import { statisticsMessages } from "@ryco/client-runtime/i18n/messages/statistics";
import {
  USAGE_PROVIDER_COLORS,
  buildUsageModelDetail,
  type MergedUsageBucket,
  type MergedUsageSummary,
  type UsageModelDetail,
  type UsageModelKey,
} from "@ryco/client-runtime/usage";
import { useMemo } from "react";

import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { useTranslation } from "~/i18n";
import { formatModelLabel } from "~/lib/statisticsFormat";

import { useStatisticsPageFormat } from "../useStatisticsPageFormat";
import { CostByTypeBar } from "./CostByTypeBar";
import { UsageMetricChart, type UsageChartMetric } from "./UsageMetricChart";

/**
 * One model of the usage view's breakdown: its totals, effective rate, cache reads, cost by type
 * and daily trend over the selected buckets. The usage view loads it on the first open.
 */
export function UsageModelDialog({
  target,
  open,
  onOpenChange,
  onClosed,
  summary,
  buckets,
  metric,
}: {
  readonly target: UsageModelKey;
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  /** After the close animation: the owner can unmount the dialog. */
  readonly onClosed: () => void;
  readonly summary: MergedUsageSummary;
  readonly buckets: readonly MergedUsageBucket[];
  readonly metric: UsageChartMetric;
}) {
  const t = useTranslation(statisticsMessages);
  const format = useStatisticsPageFormat();
  const detail = useMemo(
    () => buildUsageModelDetail(summary, buckets, target),
    [summary, buckets, target],
  );
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => {
        if (!next) onClosed();
      }}
    >
      <DialogPopup className="max-w-2xl">
        <DialogHeader>
          <DialogTitle>{formatModelLabel(target.model)}</DialogTitle>
          <DialogDescription>
            {format.provider(target.provider)} ·{" "}
            <span className="font-mono text-xs">{target.model}</span>
          </DialogDescription>
        </DialogHeader>
        {detail === null ? (
          <DialogPanel>
            <p className="text-sm text-muted-foreground">{t("modelDialog.noMatch")}</p>
          </DialogPanel>
        ) : (
          <ModelDetail detail={detail} metric={metric} timeZone={summary.timeZone} />
        )}
      </DialogPopup>
    </Dialog>
  );
}

function ModelDetail({
  detail,
  metric,
  timeZone,
}: {
  readonly detail: UsageModelDetail;
  readonly metric: UsageChartMetric;
  readonly timeZone: string;
}) {
  const t = useTranslation(statisticsMessages);
  const format = useStatisticsPageFormat();
  // An unpriced model's cost is unknown, not zero, so its trend shows tokens.
  const chartMetric = detail.costUsd === null ? "tokens" : metric;
  const dates = useMemo(() => detail.days.map((day) => day.date), [detail]);
  const series = useMemo(
    () => [
      {
        key: detail.provider,
        label: chartMetric === "cost" ? t("modelDialog.estimatedCost") : t("modelDialog.tokens"),
        color: USAGE_PROVIDER_COLORS[detail.provider],
        values: detail.days.map((day) => (chartMetric === "cost" ? day.costUsd : day.tokens)),
      },
    ],
    [detail, chartMetric, t],
  );
  const stats = [
    {
      key: "cost",
      label: t("modelDialog.estimatedCost"),
      value: detail.costUsd === null ? t("modelDialog.unpriced") : format.usd(detail.costUsd),
      detail:
        detail.costShare === null
          ? t("modelDialog.tokenShare", { share: format.fractionShare(detail.tokenShare) })
          : t("modelDialog.costShare", { share: format.fractionShare(detail.costShare) }),
    },
    {
      key: "tokens",
      label: t("modelDialog.tokens"),
      value: format.tokens(detail.totalTokens),
      detail: t("modelDialog.responses", { count: detail.responseCount }),
    },
    {
      key: "rate",
      label: t("modelDialog.perMillion"),
      value:
        detail.costPerMillionPricedTokensUsd === null
          ? t("format.unavailable")
          : format.usd(detail.costPerMillionPricedTokensUsd),
      detail:
        detail.costPerMillionPricedTokensUsd === null
          ? t("modelDialog.noPricedTokens")
          : detail.unpricedTokenCount > 0
            ? t("modelDialog.pricedTokensOnly")
            : t("modelDialog.allTokenTypes"),
    },
    {
      key: "cacheRead",
      label: t("modelDialog.cacheRead"),
      value:
        detail.cacheReadShare === null
          ? t("format.unavailable")
          : format.fractionShare(detail.cacheReadShare),
      detail: t("modelDialog.ofInputTokens"),
    },
  ];
  return (
    <>
      <DialogPanel>
        <div className="space-y-6">
          <dl className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            {stats.map((stat) => (
              <div key={stat.key} className="min-w-0">
                <dt className="text-[10px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">
                  {stat.label}
                </dt>
                <dd className="mt-1.5 text-xl font-semibold tracking-tight tabular-nums">
                  {stat.value}
                </dd>
                <dd className="mt-0.5 text-[11px] text-muted-foreground">{stat.detail}</dd>
              </div>
            ))}
          </dl>
          <section>
            <div className="mb-2 flex items-baseline justify-between gap-3">
              <h3 className="text-sm font-semibold">
                {chartMetric === "cost" ? t("modelDialog.dailyCost") : t("modelDialog.dailyTokens")}
              </h3>
              <p className="text-xs text-muted-foreground">
                {t("modelDialog.timeZone", { timeZone })}
              </p>
            </div>
            <UsageMetricChart
              className="h-52"
              label={
                chartMetric === "cost" ? t("modelDialog.dailyCost") : t("modelDialog.dailyTokens")
              }
              dates={dates}
              series={series}
              metric={chartMetric}
            />
          </section>
          {detail.breakdown === null ? null : <CostByTypeBar totals={detail.breakdown} />}
        </div>
      </DialogPanel>
      {detail.unpricedTokenCount > 0 ? (
        <DialogFooter variant="bare" className="sm:justify-start">
          <p className="text-xs leading-relaxed text-muted-foreground">
            {detail.pricedTokenCount > 0
              ? t("modelDialog.someUnpriced", { tokens: format.tokens(detail.unpricedTokenCount) })
              : t("modelDialog.allUnpriced")}
          </p>
        </DialogFooter>
      ) : null}
    </>
  );
}
