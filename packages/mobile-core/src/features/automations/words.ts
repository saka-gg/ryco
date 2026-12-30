// The words of the Automations screens that need more than a catalog entry.
import { i18n, type Translator } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { hubAppsMessages } from "@ryco/client-runtime/i18n/messages/hubApps";
import { mobileAutomationsMessages } from "@ryco/client-runtime/i18n/messages/mobileAutomations";
import {
  draftFromDefinition,
  type AutomationsTranslator,
  type ScheduleDraft,
  type ScheduleRunsIn,
} from "@ryco/client-runtime/state/agentControl";
import { sentenceWords } from "@ryco/client-runtime/state/automations/editor";
import type { MissedRunsWords } from "@ryco/client-runtime/state/automations/missedRunsNotice";
import {
  scheduleWords,
  type ScheduleWords,
} from "@ryco/client-runtime/state/automations/timeWords";
import type { AgentControlAutomationDefinition, RuntimeMode } from "@ryco/contracts";
import {
  calendarDayDiff,
  DAY_MS,
  formatTime,
  HOUR_MS,
  localTimeZone,
  MINUTE_MS,
  toMs,
} from "@ryco/shared/automationSchedule";
import type { scheduleModelPicker } from "./model/scheduleEditorModel.ts";

export interface AutomationWords {
  /** The `automations` catalog, shared with the web. */
  readonly t: AutomationsTranslator;
  readonly own: Translator<typeof mobileAutomationsMessages.source>;
  readonly time: ScheduleWords;
  /** What an agent may do without asking. */
  readonly permission: (mode: RuntimeMode) => {
    readonly label: string;
    readonly description: string;
  };
  readonly missed: MissedRunsWords;
}

const missedWords = (
  own: AutomationWords["own"],
  time: ScheduleWords,
  list: ReturnType<typeof localeFormatters>["list"],
): MissedRunsWords => ({
  thisDevice: own("missed.thisDevice"),
  when: (at, nowMs) => time.when(toMs(at), nowMs),
  titles: (shown, rest) =>
    rest > 0
      ? own("missed.titlesMore", { titles: shown.join(", "), count: rest })
      : list([...shown]),
  oneTitle: (title) => own("missed.oneTitle", { title }),
  due: ({ when, later, device }) =>
    later > 0
      ? own("missed.dueLater", { when, count: later, device })
      : own("missed.due", { when, device }),
  runItNow: own("missed.runItNow"),
  expired: own("missed.expired"),
  severalTitle: (count) => own("missed.severalTitle", { count }),
  several: ({ device, titles }) => own("missed.several", { device, titles }),
  waiting: (count) => own("missed.waiting", { count }),
});

let last: { readonly snapshot: unknown; readonly words: AutomationWords } | null = null;

/** For the language showing now; the same object until it changes. */
export function readAutomationWords(): AutomationWords {
  const snapshot = i18n.getSnapshot();
  if (last?.snapshot !== snapshot) {
    const t = i18n.translator(snapshot, automationsMessages);
    const own = i18n.translator(snapshot, mobileAutomationsMessages);
    const modes = i18n.translator(snapshot, hubAppsMessages);
    const format = localeFormatters(snapshot.selection);
    const time = scheduleWords(format, t);
    last = {
      snapshot,
      words: {
        t,
        own,
        time,
        permission: (mode) => ({
          label: modes(`mode.${mode}.label`),
          description: modes(`mode.${mode}.description`),
        }),
        missed: missedWords(own, time, format.list),
      },
    };
  }
  return last.words;
}

/** "Berlin" of "Europe/Berlin". */
export const zoneName = (timeZone: string) =>
  (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ");

/** Whether its times are read in another zone than the phone's. An interval has no zone. */
export const isElsewhere = (schedule: { readonly kind: string; readonly timeZone?: string }) =>
  schedule.kind === "calendar" && schedule.timeZone !== localTimeZone();

/** "2 hours" · "1 h 30 min": exact, unlike the shared duration, which rounds. */
export function intervalWords(intervalMs: number, { t }: AutomationWords): string {
  if (intervalMs % DAY_MS === 0) return t("interval.amount.d", { count: intervalMs / DAY_MS });
  if (intervalMs % HOUR_MS === 0) return t("interval.amount.h", { count: intervalMs / HOUR_MS });
  const minutes = Math.round(intervalMs / MINUTE_MS);
  return minutes < 60
    ? t("interval.amount.min", { count: minutes })
    : t("editor.token.hoursMinutes", { hours: Math.floor(minutes / 60), minutes: minutes % 60 });
}

/**
 * "Every weekday at 09:00" · "Every 2 hours" · "Once, tomorrow 09:00". The zone is said when it is
 * not the phone's, and always with `saysZone`.
 */
export function draftCadence(
  draft: ScheduleDraft,
  nowMs: number,
  { t, own, time }: AutomationWords,
  { saysZone = false }: { readonly saysZone?: boolean } = {},
): string {
  if (draft.kind === "webhook") return own("list.webhook");
  const sentence = sentenceWords(draft, nowMs, t, undefined, time);
  const every = `${sentence.every} ${sentence.interval}`;
  const cadence =
    draft.kind === "once"
      ? own("words.once", { when: time.when(draft.start, nowMs) })
      : draft.kind === "fixed-interval" && draft.intervalMs % DAY_MS === 0
        ? own("words.at", { every, time: formatTime(draft.start) })
        : every;
  return isElsewhere(draft) || (saysZone && draft.kind !== "fixed-interval")
    ? own("words.zone", {
        cadence,
        zone: zoneName(draft.kind === "calendar" ? draft.timeZone : localTimeZone()),
      })
    : cadence;
}

export const definitionCadence = (
  definition: AgentControlAutomationDefinition,
  nowMs: number,
  words: AutomationWords,
  options?: { readonly saysZone?: boolean },
) => draftCadence(draftFromDefinition(definition, { nowMs }), nowMs, words, options);

/** Where a run goes, as a choice by itself: the shared words stand inside a sentence. */
export const placeWords = (place: ScheduleRunsIn, { own }: AutomationWords) =>
  own(`place.${place}`);

/** A shared sentence that ends on a date: "28. Dez." has its full stop already. */
export const oneFullStop = (sentence: string) => sentence.replace(/(?<!\.)\.\.$/u, ".");

/** "tomorrow 09:00", and whose time that is beside a cadence in another zone. */
export function momentWords(
  at: number,
  nowMs: number,
  { own, time }: AutomationWords,
  isInAnotherZone: boolean,
): string {
  const when = time.when(at, nowMs);
  return isInAnotherZone ? own("words.yourTime", { when }) : when;
}

/** "today 16:00, in 2h" · "tomorrow 09:00". */
export function nextWords(
  at: number,
  nowMs: number,
  words: AutomationWords,
  isInAnotherZone: boolean,
): string {
  const { own, time } = words;
  const when = momentWords(at, nowMs, words, isInAnotherZone);
  return calendarDayDiff(nowMs, at) === 0
    ? own("list.nextSoon", { when, rel: time.rel(at, nowMs) })
    : own("list.next", { when });
}

type ModelOption = ReturnType<typeof scheduleModelPicker>["options"][number];

/** One setting of a model with what it can be. */
export function modelOptionWords(option: ModelOption, { own }: AutomationWords) {
  const choices =
    option.kind === "boolean"
      ? [
          { id: "on", label: own("editor.on"), detail: null, isSelected: option.enabled },
          { id: "off", label: own("editor.off"), detail: null, isSelected: !option.enabled },
        ]
      : option.choices.map(({ id, label, selected }) => ({
          id,
          label,
          detail: null,
          isSelected: selected,
        }));
  return {
    id: option.id,
    label: option.label,
    value: choices.find((choice) => choice.isSelected)?.label ?? "",
    choices,
  };
}
