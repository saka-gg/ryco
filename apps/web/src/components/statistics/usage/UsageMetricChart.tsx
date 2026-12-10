import { SeriesAreaChart, type AreaSeries } from "../charts";
import { useStatisticsPageFormat } from "../useStatisticsPageFormat";

export type UsageChartMetric = "cost" | "tokens";

/** Daily usage in USD or tokens, with the axis and tooltip formats of the usage view. */
export function UsageMetricChart({
  dates,
  series,
  metric,
  label,
  className,
}: {
  readonly dates: readonly string[];
  readonly series: readonly AreaSeries[];
  readonly metric: UsageChartMetric;
  readonly label: string;
  readonly className: string;
}) {
  const format = useStatisticsPageFormat();
  return (
    <SeriesAreaChart
      className={className}
      label={label}
      dates={dates}
      series={series}
      yAxisWidth={44}
      dashedGrid
      formatYTick={(value, ticks) =>
        metric === "cost" ? format.usdAxisTick(value, ticks) : format.tokens(value)
      }
      formatValue={(value) => (metric === "cost" ? format.usd(value) : format.integer(value))}
    />
  );
}
