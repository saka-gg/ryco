/**
 * Locale-aware dates, numbers, relative times and lists: the one place the interface formats
 * them, so converted surfaces stop building "3m ago" by hand.
 *
 * Dates and numbers use the system's tag when it speaks the interface's language (`en-GB` keeps
 * day-first dates, `de-CH` its own digit grouping), else the interface language, so a German
 * interface on an `en-US` system writes "14. März" and `1.234,5`, never English inside German.
 * The clock keeps the system's hour cycle either way, so an English interface on an Italian
 * system still shows 24 hours; the `timestampFormat` setting overrides it.
 *
 * `Intl` objects are costly to build, so each is cached by locale and options. Hermes (the
 * mobile engine) lacks some `Intl` constructors on older releases; each use falls back to a
 * plain rendering instead of throwing.
 */
import type { TimestampFormat } from "@ryco/contracts/settings";

import {
  cachedIntl as cached,
  formatLocaleOf,
  hasIntl,
  numberFormatFor,
  pluralCategoryFor,
} from "./intl.ts";
import type { LocaleSelection } from "./locales.ts";
import type { PluralCategory } from "./messages.ts";

export type DateStyle = "date" | "dateTime" | "time" | "timeWithSeconds" | "monthDay" | "weekday";

const DATE_STYLE_OPTIONS: Readonly<Record<DateStyle, Intl.DateTimeFormatOptions>> = {
  date: { dateStyle: "medium" },
  dateTime: { year: "numeric", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  time: { hour: "numeric", minute: "2-digit" },
  timeWithSeconds: { hour: "numeric", minute: "2-digit", second: "2-digit" },
  monthDay: { month: "short", day: "numeric" },
  weekday: { weekday: "long" },
};

export type RelativeTimeStyle = "narrow" | "short" | "long";

export interface LocaleFormatters {
  readonly locale: string;
  readonly regionalLocale: string;
  readonly number: (value: number, options?: Intl.NumberFormatOptions) => string;
  readonly percent: (fraction: number, options?: Intl.NumberFormatOptions) => string;
  readonly date: (value: Date | number | string, style?: DateStyle) => string;
  /**
   * How long ago, or how long until, an instant: "3m ago", "in 2 days", "now". Narrow by
   * default, as compact labels need.
   */
  readonly relativeTime: (
    value: Date | number | string,
    nowMs: number,
    style?: RelativeTimeStyle,
  ) => string;
  readonly list: (items: ReadonlyArray<string>, type?: "conjunction" | "disjunction") => string;
  readonly pluralCategory: (count: number) => PluralCategory;
}

function toDate(value: Date | number | string): Date {
  return value instanceof Date ? value : new Date(value);
}

/** The system's hour cycle, so a translated interface keeps the clock the system uses. */
function regionalHourCycle(regionalLocale: string): Intl.DateTimeFormatOptions["hourCycle"] {
  return cached("hourCycle", regionalLocale, undefined, () => {
    try {
      return new Intl.DateTimeFormat(regionalLocale, { hour: "numeric" }).resolvedOptions()
        .hourCycle;
    } catch {
      return undefined;
    }
  });
}

const RELATIVE_UNITS: ReadonlyArray<readonly [Intl.RelativeTimeFormatUnit, number]> = [
  ["year", 365 * 86_400_000],
  ["month", 30 * 86_400_000],
  ["week", 7 * 86_400_000],
  ["day", 86_400_000],
  ["hour", 3_600_000],
  ["minute", 60_000],
];

const FALLBACK_UNIT_LABELS: Readonly<Record<string, string>> = {
  year: "y",
  month: "mo",
  week: "w",
  day: "d",
  hour: "h",
  minute: "m",
};

/** Formatters for one selection and clock preference. Cheap to call again: the work is cached. */
export function localeFormatters(
  selection: Pick<LocaleSelection, "locale" | "regionalLocale">,
  timestampFormat: TimestampFormat = "locale",
): LocaleFormatters {
  return cached(
    "formatters",
    `${selection.locale}|${selection.regionalLocale}`,
    { timestampFormat },
    () => makeFormatters(selection, timestampFormat),
  );
}

function makeFormatters(
  selection: Pick<LocaleSelection, "locale" | "regionalLocale">,
  timestampFormat: TimestampFormat,
): LocaleFormatters {
  const { locale, regionalLocale } = selection;
  const formatLocale = formatLocaleOf(selection);
  // The system's clock holds in either language (Synara's 12-hour lesson).
  const hourCycleOptions: Intl.DateTimeFormatOptions =
    timestampFormat === "12-hour"
      ? { hour12: true }
      : timestampFormat === "24-hour"
        ? { hourCycle: "h23" }
        : formatLocale === regionalLocale
          ? {}
          : { hourCycle: regionalHourCycle(regionalLocale) };

  const numberFormat = (options?: Intl.NumberFormatOptions) => numberFormatFor(selection, options);
  const pluralCategory = pluralCategoryFor(locale);

  const relativeTime = (
    value: Date | number | string,
    nowMs: number,
    style: RelativeTimeStyle = "narrow",
  ): string => {
    const diffMs = toDate(value).getTime() - nowMs;
    if (!Number.isFinite(diffMs)) return "";
    const magnitude = Math.abs(diffMs);
    const [unit, size] = RELATIVE_UNITS.find(([, unitMs]) => magnitude >= unitMs) ?? [
      "second",
      1000,
    ];
    // Under a minute reads as "now": seconds would tick a compact label every second.
    const amount = unit === "second" ? 0 : Math.trunc(diffMs / size);
    if (!hasIntl("RelativeTimeFormat")) {
      if (amount === 0) return "now";
      const label = `${Math.abs(amount)}${FALLBACK_UNIT_LABELS[unit] ?? ""}`;
      return amount < 0 ? `${label} ago` : `in ${label}`;
    }
    const options = { style, numeric: "auto" } as const;
    return cached(
      "relative",
      formatLocale,
      options,
      () => new Intl.RelativeTimeFormat(formatLocale, options),
    ).format(amount === 0 ? 0 : amount, unit === "second" ? "second" : unit);
  };

  return {
    locale,
    regionalLocale,
    number: (value, options) => numberFormat(options).format(value),
    percent: (fraction, options) =>
      numberFormat({ style: "percent", maximumFractionDigits: 0, ...options }).format(fraction),
    date: (value, style = "dateTime") => {
      const date = toDate(value);
      if (!Number.isFinite(date.getTime())) return "";
      const base = DATE_STYLE_OPTIONS[style];
      const withHour = base.hour !== undefined;
      const options = withHour ? { ...base, ...hourCycleOptions } : base;
      return cached(
        "date",
        formatLocale,
        options,
        () => new Intl.DateTimeFormat(formatLocale, options),
      ).format(date);
    },
    relativeTime,
    list: (items, type = "conjunction") =>
      hasIntl("ListFormat")
        ? cached(
            "list",
            locale,
            { type },
            () => new Intl.ListFormat(locale, { type, style: "long" }),
          ).format(items)
        : items.join(", "),
    pluralCategory,
  };
}
