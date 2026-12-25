// The words of the Automations screens that need more than a catalog entry.
import { i18n, type Translator } from "@ryco/client-runtime/i18n";
import { localeFormatters } from "@ryco/client-runtime/i18n/format";
import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import { mobileAutomationsMessages } from "@ryco/client-runtime/i18n/messages/mobileAutomations";
import {
  draftFromDefinition,
  type AutomationsTranslator,
  type ScheduleDraft,
} from "@ryco/client-runtime/state/agentControl";
import { sentenceWords } from "@ryco/client-runtime/state/automations/editor";
import {
  scheduleWords,
  type ScheduleWords,
} from "@ryco/client-runtime/state/automations/timeWords";
import type { AgentControlAutomationDefinition } from "@ryco/contracts";
import {
  calendarDayDiff,
  DAY_MS,
  formatTime,
  localTimeZone,
} from "@ryco/shared/automationSchedule";

export interface AutomationWords {
  /** The `automations` catalog, shared with the web. */
  readonly t: AutomationsTranslator;
  readonly own: Translator<typeof mobileAutomationsMessages.source>;
  readonly time: ScheduleWords;
}

let last: { readonly snapshot: unknown; readonly words: AutomationWords } | null = null;

/** For the language showing now; the same object until it changes. */
export function readAutomationWords(): AutomationWords {
  const snapshot = i18n.getSnapshot();
  if (last?.snapshot !== snapshot) {
    const t = i18n.translator(snapshot, automationsMessages);
    last = {
      snapshot,
      words: {
        t,
        own: i18n.translator(snapshot, mobileAutomationsMessages),
        time: scheduleWords(localeFormatters(snapshot.selection), t),
      },
    };
  }
  return last.words;
}

/** "Berlin" of "Europe/Berlin". */
export const zoneName = (timeZone: string) =>
  (timeZone.split("/").at(-1) ?? timeZone).replaceAll("_", " ");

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
  if (draft.kind === "webhook") return own("list.waitingForRequest");
  const sentence = sentenceWords(draft, nowMs, t, undefined, time);
  const every = `${sentence.every} ${sentence.interval}`;
  const cadence =
    draft.kind === "once"
      ? own("words.once", { when: time.when(draft.start, nowMs) })
      : draft.kind === "fixed-interval" && draft.intervalMs % DAY_MS === 0
        ? own("words.at", { every, time: formatTime(draft.start) })
        : every;
  // An interval is counted from its first run and has no zone of its own.
  const isElsewhere = draft.kind === "calendar" && draft.timeZone !== localTimeZone();
  return isElsewhere || (saysZone && draft.kind !== "fixed-interval")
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

/** "today 16:00, in 2h" · "tomorrow 09:00". */
export function nextWords(at: number, nowMs: number, { own, time }: AutomationWords): string {
  const when = time.when(at, nowMs);
  return calendarDayDiff(nowMs, at) === 0
    ? own("list.nextSoon", { when, rel: time.rel(at, nowMs) })
    : own("list.next", { when });
}
