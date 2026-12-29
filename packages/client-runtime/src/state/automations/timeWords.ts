/**
 * The automations surface's dates, durations and relative times in the interface language: the
 * same shapes as `@ryco/shared/automationSchedule`'s English helpers (`formatDate`,
 * `durationWords`, `rel`, `when` …), with month and weekday names from `Intl` and the words from
 * the `automations` catalog. Clock times stay `formatTime`'s 24-hour "09:00".
 */
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
  WEEK_MS,
  type TimeInput,
  calendarDayDiff,
  formatTime,
  toMs,
} from "@ryco/shared/automationSchedule";

import type { LocaleFormatters } from "../../i18n/format.ts";
import type { AutomationsTranslator } from "../agentControl/index.ts";

/**
 * The tag dates follow: the system's while it speaks the interface's language, else the
 * interface's (`formatLocaleOf` in client-runtime), so month and weekday names match the text.
 */
export function dateLocale(f: Pick<LocaleFormatters, "locale" | "regionalLocale">): string {
  const language = (tag: string) => tag.split("-")[0]?.toLowerCase();
  return language(f.regionalLocale) === language(f.locale) ? f.regionalLocale : f.locale;
}

const dateFormats = new Map<string, Intl.DateTimeFormat>();

/** A cached `Intl.DateTimeFormat` for `locale`. */
export function dateFormat(
  locale: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  const key = `${locale}|${JSON.stringify(options)}`;
  let format = dateFormats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat(locale, options);
    dateFormats.set(key, format);
  }
  return format;
}

export interface ScheduleWords {
  /** "Oct 7" — with the year when `nowMs` is given and the year differs. */
  readonly date: (ms: TimeInput, nowMs?: number) => string;
  /** "Wed, Oct 7" — with the year when `nowMs` is given and the year differs. */
  readonly day: (ms: TimeInput, nowMs?: number) => string;
  /** "Wed" */
  readonly weekday: (ms: TimeInput) => string;
  /** "Wed, Oct 7 · 09:00" */
  readonly dateTime: (ms: TimeInput, nowMs?: number) => string;
  /** "Oct 7, 09:00" */
  readonly shortDateTime: (ms: TimeInput, nowMs?: number) => string;
  /** "1 day" · "3 h" · "15 min" */
  readonly duration: (ms: number) => string;
  /** "Every hour" · "Every 2 days" · "Every 45 minutes" */
  readonly interval: (ms: number) => string;
  /** "now" · "in 7m" · "3h 20m ago" · "tomorrow" · "in 4 days" */
  readonly rel: (ms: TimeInput, nowMs: number) => string;
  /** "today 16:00" · "tomorrow 09:00" · "yesterday 22:40", else `dateTime`. */
  readonly when: (ms: TimeInput, nowMs: number) => string;
}

const monthDay = (locale: string, withWeekday: boolean, withYear: boolean) =>
  dateFormat(locale, {
    ...(withWeekday ? { weekday: "short" } : {}),
    month: "short",
    day: "numeric",
    ...(withYear ? { year: "numeric" } : {}),
  });

const otherYear = (ms: number, nowMs: number | undefined) =>
  nowMs != null && new Date(ms).getFullYear() !== new Date(nowMs).getFullYear();

export function scheduleWords(f: LocaleFormatters, t: AutomationsTranslator): ScheduleWords {
  const locale = dateLocale(f);
  const date = (ms: TimeInput, nowMs?: number) => {
    const at = toMs(ms);
    return monthDay(locale, false, otherYear(at, nowMs)).format(at);
  };
  const day = (ms: TimeInput, nowMs?: number) => {
    const at = toMs(ms);
    return monthDay(locale, true, otherYear(at, nowMs)).format(at);
  };
  const weekday = (ms: TimeInput) => dateFormat(locale, { weekday: "short" }).format(toMs(ms));
  const dateTime = (ms: TimeInput, nowMs?: number) =>
    t("words.dateTime", { day: day(ms, nowMs), time: formatTime(ms) });
  const shortDateTime = (ms: TimeInput, nowMs?: number) =>
    t("words.shortDateTime", { date: date(ms, nowMs), time: formatTime(ms) });

  const duration = (ms: number) => {
    if (ms >= DAY_MS - MINUTE_MS)
      return t("words.duration.days", { count: Math.round(ms / DAY_MS) });
    if (ms >= HOUR_MS) return t("words.duration.hours", { count: Math.round(ms / HOUR_MS) });
    return t("words.duration.minutes", { count: Math.round(ms / MINUTE_MS) });
  };

  const interval = (ms: number) => {
    if (!(ms > 0)) return "—";
    if (ms % WEEK_MS === 0) return t("words.interval.weeks", { count: ms / WEEK_MS });
    if (ms % DAY_MS === 0) return t("words.interval.days", { count: ms / DAY_MS });
    if (ms % HOUR_MS === 0) return t("words.interval.hours", { count: ms / HOUR_MS });
    const m = Math.round(ms / MINUTE_MS);
    if (m < 180) return t("words.interval.minutes", { count: m });
    return t("words.interval.hoursMinutes", { hours: Math.floor(m / 60), minutes: m % 60 });
  };

  const rel = (ms: TimeInput, nowMs: number) => {
    const at = toMs(ms);
    const diff = at - nowMs;
    const a = Math.abs(diff);
    const future = diff > 0;
    const words = (span: string) =>
      future ? t("words.rel.future", { span }) : t("words.rel.past", { span });
    if (a < 45_000) return t("words.rel.now");
    if (a < 12 * HOUR_MS) {
      const hours = Math.floor(a / HOUR_MS);
      const minutes = Math.max(hours ? 0 : 1, Math.floor((a % HOUR_MS) / MINUTE_MS));
      return words(
        hours
          ? minutes
            ? t("words.rel.hoursMinutes", { hours, minutes })
            : t("words.rel.hours", { hours })
          : t("words.rel.minutes", { minutes }),
      );
    }
    const days = Math.abs(calendarDayDiff(nowMs, at));
    if (days === 0 || a < 36 * HOUR_MS)
      return words(t("words.rel.hours", { hours: Math.round(a / HOUR_MS) }));
    if (days === 1) return future ? t("words.rel.tomorrow") : t("words.rel.yesterday");
    return future
      ? t("words.rel.inDays", { count: days })
      : t("words.rel.daysAgo", { count: days });
  };

  const when = (ms: TimeInput, nowMs: number) => {
    const at = toMs(ms);
    const n = calendarDayDiff(nowMs, at);
    const time = formatTime(at);
    if (n === 0) return t("words.when.today", { time });
    if (n === 1) return t("words.when.tomorrow", { time });
    if (n === -1) return t("words.when.yesterday", { time });
    return dateTime(at);
  };

  return { date, day, weekday, dateTime, shortDateTime, duration, interval, rel, when };
}
