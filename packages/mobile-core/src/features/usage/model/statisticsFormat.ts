import { formatUsageCostShare } from "@ryco/client-runtime/usage";

import { derived } from "../../../bridge/source.ts";
import { englishUsage, type UsageText } from "../texts.ts";

/** One set of helpers per language, shared by every row in the chart. */
export const statisticsFormat = derived((text: UsageText) => {
  const { t, format } = text;
  // The shared Expo models keep their original system time, currency and date conventions.
  const expo = text === englishUsage;
  const instant = (time: string | Date) =>
    expo ? new Date(time).toLocaleString() : format.date(time);
  const calendar = (time: string) =>
    expo ? new Date(time).toLocaleDateString() : format.date(time, "date");
  const scanned = (time: string) =>
    expo
      ? new Date(time).toLocaleString(undefined, {
          month: "short",
          day: "numeric",
          hour: "numeric",
          minute: "2-digit",
        })
      : format.date(time);
  const billed = (amount: number) => (expo ? amount.toLocaleString() : format.number(amount));
  const costShare = (share: number) => {
    const label = formatUsageCostShare(share);
    if (expo) return label;
    return label.startsWith("<")
      ? t("usage.smallShare", { percent: format.percent(0.01) })
      : format.percent(share);
  };

  // Hermes does not consistently implement Intl compact notation across iOS runtimes.
  const compact = (value: number) => {
    const magnitude = Math.abs(value);
    const tier =
      magnitude >= 1e9
        ? ([1e9, "format.billions"] as const)
        : magnitude >= 1e6
          ? ([1e6, "format.millions"] as const)
          : magnitude >= 1e3
            ? ([1e3, "format.thousands"] as const)
            : null;
    const amount = format.number(value / (tier?.[0] ?? 1), {
      maximumFractionDigits: 1,
      useGrouping: false,
    });
    return tier ? t(tier[1], { amount }) : amount;
  };
  const money = (value: number | null, digits = 2) =>
    value === null
      ? "—"
      : format.number(value, {
          style: "currency",
          currency: "USD",
          minimumFractionDigits: digits,
          maximumFractionDigits: digits,
        });
  const integer = (value: number) => format.number(Math.round(value));
  const duration = (ms: number) => {
    if (ms <= 0) return t("format.minutes", { minutes: 0 });
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return t("format.seconds", { seconds });
    const minutes = Math.round(ms / 60000);
    return minutes < 60
      ? t("format.minutes", { minutes })
      : t("format.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
  };
  // A bucket names a calendar day. Read local noon so UTC offsets never shift that day.
  const dayLabel = (date: string) => format.date(`${date}T12:00:00`, "monthDay");
  const busiestDay = (date: string) => (expo ? date.slice(5) : dayLabel(date));
  return {
    compact,
    money,
    integer,
    duration,
    dayLabel,
    instant,
    calendar,
    scanned,
    billed,
    costShare,
    busiestDay,
  };
});

export const { compact, money, integer, duration, dayLabel } = statisticsFormat(englishUsage);
