// How Chats says times. English, like the rest of the list; only the clock follows the device.

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
] as const;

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

const monthDay = (date: Date) => `${MONTHS[date.getMonth()]} ${date.getDate()}`;

/** "40 s", "14 min", "2 h 5 min". Swift counts a running time on in the same words. */
export function durationLabel(milliseconds: number): string {
  const seconds = Math.max(0, Math.floor(milliseconds / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** The same for VoiceOver, to the minute: a sentence that changed every second would never end. */
export function spokenDuration(milliseconds: number): string {
  const minutes = Math.max(0, Math.floor(milliseconds / MINUTE));
  if (minutes === 0) return "less than a minute";
  const hours = Math.floor(minutes / 60);
  const count = (value: number, unit: string) => `${value} ${unit}${value === 1 ? "" : "s"}`;
  return [
    ...(hours > 0 ? [count(hours, "hour")] : []),
    ...(minutes % 60 > 0 ? [count(minutes % 60, "minute")] : []),
  ].join(" ");
}

/** "Just now", "3 min ago", "3 h ago", "Yesterday 18:42", "Wed", "Oct 12". */
export function agoLabel(atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  const days = daysBetween(at, new Date(nowMs));
  const elapsed = Math.max(0, nowMs - atMs);
  if (elapsed < MINUTE) return "Just now";
  if (elapsed < HOUR) return `${Math.floor(elapsed / MINUTE)} min ago`;
  if (days <= 0) return `${Math.floor(elapsed / HOUR)} h ago`;
  if (days === 1) return `Yesterday ${clockTime(at)}`;
  if (days < 7) return DAYS[at.getDay()]!;
  const year = at.getFullYear() === new Date(nowMs).getFullYear() ? "" : ` ${at.getFullYear()}`;
  return `${monthDay(at)}${year}`;
}

/** An instant ahead: "18:00", "tomorrow", "Mon", "Jan 4". */
export function untilLabel(atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  const days = -daysBetween(at, new Date(nowMs));
  if (days <= 0) return clockTime(at);
  if (days === 1) return "tomorrow";
  return days < 7 ? DAYS[at.getDay()]! : monthDay(at);
}

/** When a usage limit resets: "18:00", and the day with it when that is not today. */
export function resetLabel(atMs: number, nowMs: number): string {
  const at = new Date(atMs);
  const days = -daysBetween(at, new Date(nowMs));
  if (days <= 0) return clockTime(at);
  return `${days < 7 ? DAYS[at.getDay()]! : monthDay(at)} ${clockTime(at)}`;
}

export function epochOf(iso: string | null | undefined): number | null {
  const at = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(at) ? at : null;
}
