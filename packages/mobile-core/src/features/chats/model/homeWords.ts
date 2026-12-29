import type { Translator } from "@ryco/client-runtime/i18n";
import type { mobileHomeMessages } from "@ryco/client-runtime/i18n/messages/mobileHome";

// How Chats says times. The words follow the language, the clock follows the device.

/** The texts of the native home. */
export type HomeTexts = Translator<typeof mobileHomeMessages.source>;

export const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/** Whether this device writes 18:42 rather than 6:42 PM. */
const usesDayClock = (() => {
  let known: boolean | null = null;
  return () =>
    (known ??= ["h23", "h24"].includes(
      new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hourCycle ?? "h23",
    ));
})();

/** "18:42", or "6:42 PM" on a device that counts to twelve. */
export function clockTime(date: Date): string {
  const minutes = String(date.getMinutes()).padStart(2, "0");
  if (usesDayClock()) return `${String(date.getHours()).padStart(2, "0")}:${minutes}`;
  return `${date.getHours() % 12 || 12}:${minutes} ${date.getHours() < 12 ? "AM" : "PM"}`;
}

/** Calendar days from `date` to `now`; negative for one ahead. */
function daysBetween(date: Date, now: Date): number {
  const day = (value: Date) => Date.UTC(value.getFullYear(), value.getMonth(), value.getDate());
  return Math.round((day(now) - day(date)) / (24 * HOUR));
}

const DATE_STYLES = {
  /** "Wed" */
  weekday: { weekday: "short" },
  /** "Wed, Oct 12" */
  weekdayAndDay: { weekday: "short", month: "short", day: "numeric" },
  /** "Oct 12" */
  day: { month: "short", day: "numeric" },
  /** "Oct 12, 2025" */
  dayOfYear: { month: "short", day: "numeric", year: "numeric" },
} as const satisfies Record<string, Intl.DateTimeFormatOptions>;

const formats = new Map<string, Intl.DateTimeFormat>();
/** A day in words. A formatter is costly to build and a list asks for hundreds, so each is kept. */
export function dayLabel(date: Date, style: keyof typeof DATE_STYLES, { locale }: HomeTexts) {
  const key = `${locale} ${style}`;
  const known = formats.get(key);
  const format = known ?? new Intl.DateTimeFormat(locale, DATE_STYLES[style]);
  if (known === undefined) formats.set(key, format);
  return format.format(date);
}

/** "40 s", "14 min", "2 h 5 min". Swift counts a running time on in the same words. */
export function durationLabel(milliseconds: number, t: HomeTexts): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return t("time.seconds", { count: seconds });
  const minutes = Math.floor(seconds / 60);
  return minutes < 60
    ? t("time.minutes", { count: minutes })
    : t("time.hours", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/** The same for VoiceOver, to the minute: a sentence that changed every second would never end. */
export function spokenDuration(milliseconds: number, t: HomeTexts): string {
  const minutes = Math.max(0, Math.floor(milliseconds / MINUTE));
  if (minutes === 0) return t("time.spoken.soon");
  const hours = Math.floor(minutes / 60);
  return [
    ...(hours > 0 ? [t("time.spoken.hours", { count: hours })] : []),
    ...(minutes % 60 > 0 ? [t("time.spoken.minutes", { count: minutes % 60 })] : []),
  ].join(" ");
}

/**
 * "Just now", "3 min ago", "3 h ago", "Yesterday 18:42", "Wed", "Oct 12".
 *
 * @param inline - it goes on a sentence: "just now".
 */
export function agoLabel(atMs: number, nowMs: number, t: HomeTexts, inline = false): string {
  const at = new Date(atMs);
  const now = new Date(nowMs);
  const days = daysBetween(at, now);
  const elapsed = Math.max(0, nowMs - atMs);
  if (elapsed < MINUTE) return t(inline ? "time.inline.justNow" : "time.justNow");
  if (elapsed < HOUR) return t("time.minutesAgo", { count: Math.floor(elapsed / MINUTE) });
  if (days <= 0) return t("time.hoursAgo", { count: Math.floor(elapsed / HOUR) });
  if (days === 1) {
    return t(inline ? "time.inline.yesterday" : "time.yesterday", { time: clockTime(at) });
  }
  if (days < 7) return dayLabel(at, "weekday", t);
  return dayLabel(at, at.getFullYear() === now.getFullYear() ? "day" : "dayOfYear", t);
}

/** An instant ahead: "18:00", "tomorrow", "Mon", "Jan 4". */
export function untilLabel(atMs: number, nowMs: number, t: HomeTexts): string {
  const at = new Date(atMs);
  const days = -daysBetween(at, new Date(nowMs));
  if (days <= 0) return clockTime(at);
  if (days === 1) return t("time.tomorrow");
  return dayLabel(at, days < 7 ? "weekday" : "day", t);
}

/** When a usage limit resets: "18:00", and the day with it when that is not today. */
export function resetLabel(atMs: number, nowMs: number, t: HomeTexts): string {
  const at = new Date(atMs);
  const days = -daysBetween(at, new Date(nowMs));
  if (days <= 0) return clockTime(at);
  return `${dayLabel(at, days < 7 ? "weekday" : "day", t)} ${clockTime(at)}`;
}

export function epochOf(iso: string | null | undefined): number | null {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
}
