import { i18n } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { mobileTasksMessages } from "@ryco/client-runtime/i18n/messages/mobileTasks";
import { dueDayDiff } from "@ryco/client-runtime/state/tasks";

import { derived } from "../../bridge/source.ts";
import { TASKS_WORDS } from "./words.ts";

const translate = derived((input: { readonly snapshot: ReturnType<typeof i18n.getSnapshot> }) =>
  i18n.translator(input.snapshot, mobileTasksMessages),
);

/** The Tasks tab's texts in the language of the moment; the same one until that changes. */
export const taskTexts = {
  read: () => translate({ snapshot: i18n.getSnapshot() }),
  subscribe: i18n.subscribe,
};
export type TaskTexts = ReturnType<typeof taskTexts.read>;
type Word = (typeof TASKS_WORDS)[number];

export const taskWords = (t: TaskTexts) =>
  Object.fromEntries(TASKS_WORDS.map((word) => [word, t(`words.${word}`)])) as Record<Word, string>;

/** "Today", "Friday", "Oct 24", "Overdue". */
export function dueDayText(dueAt: string, nowMs: number, t: TaskTexts): string | null {
  const days = dueDayDiff(dueAt, nowMs);
  if (days === null) return null;
  if (days < 0) return t("due.overdue");
  if (days === 0) return t("due.today");
  if (days === 1) return t("due.tomorrow");
  return localeFormatters(i18n.getSnapshot().selection).date(
    dueAt,
    days < 7 ? "weekday" : "monthDay",
  );
}

/** The day on a task's row: "Due tomorrow", "Due Friday", "Overdue". */
export function dueRowText(dueAt: string, nowMs: number, t: TaskTexts): string | null {
  const days = dueDayDiff(dueAt, nowMs);
  const day = dueDayText(dueAt, nowMs, t);
  if (days === null || day === null || days < 0) return day;
  if (days === 0) return t("due.rowToday");
  return days === 1 ? t("due.rowTomorrow") : t("due.row", { day });
}

/** The title of a `taskDueChoices` choice; its id stays what the core reads. */
export function dueChoiceText(id: string, t: TaskTexts): string {
  switch (id) {
    case "Today":
      return t("due.today");
    case "Tomorrow":
      return t("due.tomorrow");
    case "Next week":
      return t("due.nextWeek");
    default:
      return t("due.none");
  }
}
