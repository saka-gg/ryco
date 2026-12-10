/**
 * Month-grid plumbing for the calendar: which days a month view shows and how
 * a day reads aloud. Pure local-time arithmetic on top of the shared schedule
 * module (no schedule math lives here).
 */
import { addDays, daysInMonth } from "@ryco/shared/automationSchedule";

import type { LocaleFormatters } from "~/i18n/formatters";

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

/** Local midnight on the first of `ms`'s month. */
export function monthStart(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), 1).getTime();
}

/** Local midnight on the last day of `ms`'s month. */
export function monthLastDay(ms: number): number {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth() + 1, 0).getTime();
}

/** The 42 days (six Monday-first weeks) a month view shows. */
export function monthGridDays(viewMs: number): number[] {
  const lead = (new Date(viewMs).getDay() + 6) % 7;
  const days: number[] = [];
  let day = addDays(viewMs, -lead);
  for (let i = 0; i < 42; i += 1) {
    days.push(day);
    day = addDays(day, 1);
  }
  return days;
}

/** "October 2026" */
export function monthTitle(viewMs: number, locale: string): string {
  return dateFormat(locale, { month: "long", year: "numeric" }).format(viewMs);
}

/** Monday-first weekday columns: `{ short: "Mo", long: "Monday" }`. */
export function weekColumns(
  locale: string,
): ReadonlyArray<{ readonly short: string; readonly long: string }> {
  // 5 January 2026 is a Monday.
  return [5, 6, 7, 8, 9, 10, 11].map((date) => {
    const day = new Date(2026, 0, date);
    return {
      short: dateFormat(locale, { weekday: "short" }).format(day).slice(0, 2),
      long: dateFormat(locale, { weekday: "long" }).format(day),
    };
  });
}

/** "Thursday, October 8, 2026, today, unavailable, in the past" */
export function dayAriaLabel(
  dayMs: number,
  options: {
    readonly today: boolean;
    readonly unavailable: "past" | "late" | null;
    readonly lateNote: string;
    readonly locale: string;
  },
): string {
  const why =
    options.unavailable === "late"
      ? `, unavailable, ${options.lateNote}`
      : options.unavailable === "past"
        ? ", unavailable, in the past"
        : "";
  const date = dateFormat(options.locale, {
    weekday: "long",
    month: "long",
    day: "numeric",
    year: "numeric",
  }).format(dayMs);
  return `${date}${options.today ? ", today" : ""}${why}`;
}

/** `dayMs`'s day of the month in `viewMs`'s month, clamped to that month's length. */
export function sameDateInMonth(dayMs: number, viewMs: number): number {
  const from = new Date(dayMs);
  const to = new Date(viewMs);
  return new Date(
    to.getFullYear(),
    to.getMonth(),
    Math.min(from.getDate(), daysInMonth(to.getFullYear(), to.getMonth())),
  ).getTime();
}
