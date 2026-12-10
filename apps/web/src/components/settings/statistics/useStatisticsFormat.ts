/**
 * Numbers, money, durations and dates for Settings → Usage & cost and its statistics panels, in
 * the interface language. The same shapes as `~/lib/statisticsFormat` (compact token counts,
 * estimated dollars, "2h 15m"), which the Statistics page still formats in English.
 */
import { settingsUsageMessages } from "@ryco/client-runtime/i18n/messages/settingsUsage";
import { useMemo } from "react";

import { useTranslation, type Translator } from "../../../i18n";
import { type LocaleFormatters, useLocaleFormatters } from "../../../i18n/formatters";
import { formatProviderLabel } from "~/lib/statisticsFormat";

export type UsageTranslator = Translator<typeof settingsUsageMessages.source>;

export interface StatisticsFormat {
  readonly t: UsageTranslator;
  readonly formatters: LocaleFormatters;
  /** Compact count, e.g. 12_400 → "12.4K". */
  readonly tokens: (value: number) => string;
  readonly integer: (value: number) => string;
  /** An estimate in US dollars: "<$0.01" for a fraction of a cent, whole dollars from $1,000. */
  readonly estimatedUsd: (amount: number) => string;
  /** "30s", "45m", "2h 15m". */
  readonly duration: (ms: number) => string;
  /** "YYYY-MM-DD" → "Jun 27", in the calendar day it names. */
  readonly dayLabel: (date: string) => string;
  readonly timestamp: (iso: string) => string;
  readonly provider: (provider: string | undefined) => string;
}

const USD = { style: "currency", currency: "USD" } as const;

export function statisticsFormat(
  t: UsageTranslator,
  formatters: LocaleFormatters,
): StatisticsFormat {
  const integer = (value: number) => formatters.number(Math.round(value));
  return {
    t,
    formatters,
    tokens: (value) => formatters.number(value, { notation: "compact", maximumFractionDigits: 1 }),
    integer,
    estimatedUsd: (amount) => {
      if (amount <= 0) return formatters.number(0, { ...USD, minimumFractionDigits: 2 });
      if (amount < 0.01) {
        return t("format.lessThan", { value: formatters.number(0.01, USD) });
      }
      if (amount < 1000) {
        return formatters.number(amount, {
          ...USD,
          minimumFractionDigits: 2,
          maximumFractionDigits: 2,
        });
      }
      return formatters.number(Math.round(amount), { ...USD, maximumFractionDigits: 0 });
    },
    duration: (ms) => {
      if (ms <= 0) return t("format.minutes", { minutes: integer(0) });
      const totalSeconds = Math.round(ms / 1000);
      if (totalSeconds < 60) return t("format.seconds", { seconds: integer(totalSeconds) });
      const totalMinutes = Math.round(ms / 60000);
      const hours = Math.floor(totalMinutes / 60);
      const minutes = totalMinutes % 60;
      return hours === 0
        ? t("format.minutes", { minutes: integer(minutes) })
        : t("format.hoursMinutes", { hours: integer(hours), minutes: integer(minutes) });
    },
    dayLabel: (date) => {
      const [year, month, day] = date.split("-").map((part) => Number(part));
      if (!year || !month || !day || month < 1 || month > 12) return date;
      return formatters.date(new Date(year, month - 1, day), "monthDay");
    },
    timestamp: (iso) => {
      const parsed = Date.parse(iso);
      return Number.isNaN(parsed) ? iso : formatters.date(parsed, "dateTime");
    },
    provider: (provider) =>
      provider ? formatProviderLabel(provider) : t("format.unknownProvider"),
  };
}

export function useStatisticsFormat(): StatisticsFormat {
  const t = useTranslation(settingsUsageMessages);
  const formatters = useLocaleFormatters();
  return useMemo(() => statisticsFormat(t, formatters), [t, formatters]);
}
