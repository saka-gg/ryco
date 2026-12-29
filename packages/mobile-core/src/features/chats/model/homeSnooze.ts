import { localSnoozeDate } from "@ryco/shared/threadSnooze";

import type { CustomSnoozeDraft } from "./customSnoozeDraft.ts";
import { clockTime, dayLabel, type HomeTexts } from "./homeWords.ts";
import { CUSTOM_SNOOZE_ACTION_ID } from "./inboxRowActions.ts";

// The words of snoozing in the native app. When a chat comes back is decided elsewhere.

const TIMES = {
  hour: "snooze.hour",
  "three-hours": "snooze.threeHours",
  evening: "snooze.evening",
  tomorrow: "snooze.tomorrow",
  "next-week": "snooze.nextWeek",
  [CUSTOM_SNOOZE_ACTION_ID]: "snooze.custom",
} as const;

/** "Tomorrow morning", for one of the times that holding Snooze offers; `label` for an unknown one. */
export const snoozeTimeText = (id: string, label: string, t: HomeTexts): string =>
  Object.hasOwn(TIMES, id) ? t(TIMES[id as keyof typeof TIMES]) : label;

/** "Today", "Tomorrow", "Wed, Oct 14". */
export function snoozeDayText({ date }: CustomSnoozeDraft, now: Date, t: HomeTexts): string {
  if (date === localSnoozeDate(now)) return t("snooze.today");
  const tomorrow = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 12);
  if (date === localSnoozeDate(tomorrow)) return t("snooze.tomorrowDay");
  // Noon, so that no change of the clocks moves it to another day.
  const day = new Date(`${date}T12:00:00`);
  return Number.isNaN(day.getTime()) ? date : dayLabel(day, "weekdayAndDay", t);
}

/** The draft's time as the device writes times. */
export function snoozeClockText({ time }: CustomSnoozeDraft): string {
  const at = new Date(`2026-01-01T${time}:00`);
  return Number.isNaN(at.getTime()) ? time : clockTime(at);
}
