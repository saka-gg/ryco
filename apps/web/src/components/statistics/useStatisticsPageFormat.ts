/**
 * The Statistics page's numbers, money and shares in the interface language: Settings → Usage &
 * cost's formats (`useStatisticsFormat`) plus the few shapes only this page shows.
 */
import { statisticsMessages } from "@ryco/client-runtime/i18n/messages/statistics";
import { useMemo } from "react";

import { useTranslation, type Translator } from "~/i18n";
import { formatUsdAxisTick } from "~/lib/statisticsFormat";

import {
  type StatisticsFormat,
  useStatisticsFormat,
} from "../settings/statistics/useStatisticsFormat";

export type StatisticsTranslator = Translator<typeof statisticsMessages.source>;

export interface StatisticsPageFormat extends StatisticsFormat {
  /** US dollars with cents, e.g. "$12.40". */
  readonly usd: (value: number) => string;
  /** An estimated cost, or "Unavailable" when nothing had a price. */
  readonly cost: (value: number | null) => string;
  /** A share of a whole, e.g. "42%", "<1%" for a sliver. */
  readonly share: (part: number, whole: number) => string;
  /** A fraction as a share, e.g. 0.42 → "42%", "<1%" under half a percent. */
  readonly fractionShare: (fraction: number) => string;
  /** A dollar axis tick with the decimals its axis's ticks need, the same on every tick. */
  readonly usdAxisTick: (value: number, ticks: readonly number[]) => string;
}

const USD = {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
} as const;

export function statisticsPageFormat(
  format: StatisticsFormat,
  t: StatisticsTranslator,
): StatisticsPageFormat {
  const usd = (value: number) => format.formatters.number(value, USD);
  const lessThanOnePercent = () =>
    format.t("format.lessThan", { value: format.formatters.percent(0.01) });
  return {
    ...format,
    usd,
    cost: (value) => (value === null ? t("format.unavailable") : usd(value)),
    share: (part, whole) => {
      if (whole <= 0 || part <= 0) return format.formatters.percent(0);
      const share = (part / whole) * 100;
      return share < 1 ? lessThanOnePercent() : format.formatters.percent(Math.round(share) / 100);
    },
    fractionShare: (fraction) =>
      fraction > 0 && fraction < 0.005
        ? lessThanOnePercent()
        : format.formatters.percent(Math.round(fraction * 100) / 100),
    usdAxisTick: (value, ticks) => {
      // The English tick ("$0.25") carries the decimals the axis needs.
      const decimals = formatUsdAxisTick(value, ticks).split(".")[1]?.length ?? 0;
      return format.formatters.number(value, {
        style: "currency",
        currency: "USD",
        minimumFractionDigits: decimals,
        maximumFractionDigits: decimals,
      });
    },
  };
}

export function useStatisticsPageFormat(): StatisticsPageFormat {
  const format = useStatisticsFormat();
  const t = useTranslation(statisticsMessages);
  return useMemo(() => statisticsPageFormat(format, t), [format, t]);
}
