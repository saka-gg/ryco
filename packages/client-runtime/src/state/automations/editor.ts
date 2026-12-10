/**
 * The schedule editor's rules, shared by the web's Automations dialog and the
 * phone's schedule editor: a new schedule's model, what the sentence says, how
 * a fix or a new start moves the draft, which field a failed save is about and
 * the prompt counter. Schedule math and words come from the shared model;
 * nothing here re-derives them.
 */
import type { ModelSelection, ProviderInstanceId, ServerProvider } from "@ryco/contracts";
import {
  DAY_MS,
  WEEK_MS,
  endPreset,
  endWords,
  type ScheduleErrors,
} from "@ryco/shared/automationSchedule";
import { formatLocalTime, localDateTime, normalizeWeekdays } from "@ryco/shared/automationCalendar";
import {
  createModelSelection,
  getProviderOptionCurrentValue,
  REASONING_DESCRIPTOR_IDS,
} from "@ryco/shared/model";

import {
  ENGLISH_SCHEDULE_TIME_WORDS,
  runsInChoiceWords,
  scheduleIntervalParts,
  scheduleRunsIn,
  type AutomationsTranslator,
  type ScheduleDraft,
  type ScheduleTimeWords,
} from "../agentControl/index.ts";

/**
 * The model a new schedule starts with on a device: the first provider that
 * is enabled, installed, ready and available, with its first model, at that
 * model's default effort (the lab's blank draft carries it, so the pick reads
 * "Sonnet 5.5 · Medium" like the dial). Null while the device's providers
 * aren't known (the draft then asks for one).
 */
export function defaultScheduleModel(
  providers: ReadonlyArray<ServerProvider>,
): ModelSelection | null {
  const provider = providers.find(
    (candidate) =>
      candidate.enabled &&
      candidate.installed &&
      candidate.status === "ready" &&
      candidate.availability !== "unavailable" &&
      candidate.models.length > 0,
  );
  const model = provider?.models[0];
  if (!provider || !model) return null;
  const effort = (model.capabilities?.optionDescriptors ?? []).find(
    (descriptor) => descriptor.type === "select" && REASONING_DESCRIPTOR_IDS.has(descriptor.id),
  );
  const value = effort ? getProviderOptionCurrentValue(effort) : undefined;
  return createModelSelection(
    provider.instanceId,
    model.slug,
    effort && typeof value === "string" ? [{ id: effort.id, value }] : null,
  );
}

/**
 * A selection that names nothing: validation says "Pick a model." The
 * shared draft has no "no model" (`ScheduleDraft.modelSelection` is a
 * `ModelSelection`), so this is the one place that spells it; a draft with
 * it never saves.
 */
export function emptyModelSelection(): ModelSelection {
  return { instanceId: "" as ProviderInstanceId, model: "" };
}

/** Whether a draft's model still has to be picked. */
export function modelMissing(selection: ModelSelection): boolean {
  return !selection.instanceId || !selection.model;
}

// ── The sentence ─────────────────────────────────────────────────────

export interface SentenceWords {
  /** "Every" — the word before the interval; German inflects it ("Jeden Tag", "Alle 2 Tage"). */
  readonly every: string;
  /** "2 hours" — the word after "Every". */
  readonly interval: string;
  readonly intervalLabel: string;
  /** "from" (repeats) or "Once," (once). */
  readonly startWord: string;
  /** "tomorrow 09:00" · "Wed, Oct 7 · 12:40" */
  readonly start: string;
  readonly startLabel: string;
  /** "for" (a duration preset) or "until" (a date); the editor says it (`sentence.for`). */
  readonly endWord: "for" | "until";
  /** "1 week" · "Oct 20" */
  readonly end: string;
  readonly endLabel: string;
  /** "a new worktree" · "the main checkout" · "an existing chat" (a heartbeat) */
  readonly env: string;
  readonly envLabel: string;
  /** The heartbeat's chat: its title, else "pick a chat" while one is being picked. */
  readonly chat: string;
  readonly chatLabel: string;
  /** The branch a worktree run starts from; the server's own default is HEAD. */
  readonly ref: string;
  readonly refLabel: string;
}

/** Which calendar choice a draft's weekdays are, if any. */
export type CalendarChoice = "daily" | "weekdays" | "weekly";

export function calendarChoiceOf(draft: ScheduleDraft): CalendarChoice | null {
  if (draft.kind !== "calendar") return null;
  const days = draft.weekdays.join();
  if (days === "0,1,2,3,4,5,6") return "daily";
  if (days === "1,2,3,4,5") return "weekdays";
  return draft.weekdays.length === 1 ? "weekly" : null;
}

/** The weekdays a calendar choice runs on; "weekly" runs on the first run's weekday. */
export function calendarChoiceWeekdays(choice: CalendarChoice, draft: ScheduleDraft): number[] {
  if (choice === "daily") return [0, 1, 2, 3, 4, 5, 6];
  if (choice === "weekdays") return [1, 2, 3, 4, 5];
  return [weekdayIn(draft.start, draft.timeZone)];
}

/** The weekday (0 = Sunday) of an instant in a zone. */
function weekdayIn(ms: number, timeZone: string): number {
  const local = localDateTime(ms, timeZone);
  return new Date(Date.UTC(local.year, local.month - 1, local.day)).getUTCDay();
}

const WEEKDAY_IDS = ["0", "1", "2", "3", "4", "5", "6"] as const;

/** "day" · "weekday" · "Friday" · "Mon, Wed and Fri" — a calendar schedule's days after "Every". */
function calendarDaysWords(weekdays: ReadonlyArray<number>, t: AutomationsTranslator): string {
  const days = normalizeWeekdays(weekdays) ?? [];
  const joined = days.join();
  if (days.length === 7) return t("editor.days.every");
  if (joined === "1,2,3,4,5") return t("editor.days.weekdays");
  if (joined === "0,6") return t("editor.days.weekend");
  const ids = days.map((day) => WEEKDAY_IDS[day] ?? "0");
  if (ids.length === 1) return t(`editor.weekday.long.${ids[0] ?? "0"}`);
  const names = ids.map((id) => t(`editor.weekday.short.${id}`));
  return t("editor.days.list", { days: names.slice(0, -1).join(", "), last: names.at(-1) ?? "" });
}

/** "Every" + "weekday at 09:00" · "Every" + "2 hours" — the interval token and its frame word. */
function intervalWords(
  draft: ScheduleDraft,
  t: AutomationsTranslator,
): { readonly every: string; readonly interval: string } {
  if (draft.kind === "calendar") {
    const minutes = Number.isFinite(draft.start)
      ? localDateTime(draft.start, draft.timeZone).minutes
      : 0;
    return {
      every: t("editor.frame.calendar"),
      interval: t("editor.token.calendar", {
        days: calendarDaysWords(draft.weekdays, t),
        time: formatLocalTime(minutes),
      }),
    };
  }
  const parts = scheduleIntervalParts(draft.intervalMs);
  if (parts.unit === "hoursMinutes")
    return {
      every: t("editor.frame.hoursMinutes"),
      interval: t("editor.token.hoursMinutes", { hours: parts.hours, minutes: parts.minutes }),
    };
  return {
    every: t(`editor.frame.${parts.unit}`, { count: parts.count }),
    interval: t(`editor.token.${parts.unit}`, { count: parts.count }),
  };
}

/** The end presets' words ("1 week"), by length; any other end is a date. */
const END_PRESET_KEYS = new Map([
  [DAY_MS, "until.preset.day"],
  [WEEK_MS, "until.preset.week"],
  [2 * WEEK_MS, "until.preset.twoWeeks"],
  [30 * DAY_MS, "until.preset.thirtyDays"],
] as const);

/**
 * The sentence's words: "Every [day] from [tomorrow 09:00] for [30 days] on … in … off …",
 * or for a heartbeat "… in [an existing chat] called [Fix CI flakes]". `chat.words` is what
 * the draft's chat reads as (`heartbeatChatWords`); `chat.choosingChat` says a chat is being
 * picked for a draft that has none yet. Dates and times are `time`'s (English by default).
 */
export function sentenceWords(
  draft: ScheduleDraft,
  nowMs: number,
  t: AutomationsTranslator,
  chat: { readonly words: string | null; readonly choosingChat: boolean } = {
    words: null,
    choosingChat: false,
  },
  time: ScheduleTimeWords = ENGLISH_SCHEDULE_TIME_WORDS,
): SentenceWords {
  const { every, interval } = intervalWords(draft, t);
  const start = time.when(draft.start, nowMs);
  // Relative words ("tomorrow 09:00") also say the day for a screen reader.
  const startSaid =
    start === time.dateTime(draft.start)
      ? start
      : t("editor.aria.startWithDay", { start, day: time.day(draft.start) });
  const ends = endWords(draft.start, draft.endsAt, nowMs);
  const preset = ends.dur ? endPreset(draft.start, draft.endsAt) : null;
  const presetKey = preset ? END_PRESET_KEYS.get(preset.ms) : undefined;
  const end = presetKey ? t(presetKey) : ends.dur ? ends.text : time.date(draft.endsAt, nowMs);
  // A heartbeat runs in its chat: the checkout of a new chat does not apply.
  const env = runsInChoiceWords(
    chat.choosingChat
      ? "chat"
      : scheduleRunsIn({
          projectId: draft.projectId,
          envMode: draft.envMode,
          ...(draft.target !== null ? { target: draft.target } : {}),
        }),
    t,
  );
  const chatWords = draft.target === null ? null : chat.words;
  const ref = draft.baseRef.trim() || "HEAD";
  const everyLower = every.toLocaleLowerCase(t.locale);
  return {
    every,
    interval,
    intervalLabel:
      draft.kind === "calendar"
        ? t("editor.aria.repeats", { every: everyLower, interval })
        : t("editor.aria.repeatInterval", { every: everyLower, interval }),
    startWord: draft.kind === "once" ? t("sentence.once") : t("sentence.from"),
    start,
    startLabel:
      draft.kind === "once"
        ? t("editor.aria.runsAt", { start: startSaid })
        : t("editor.aria.firstRun", { start: startSaid }),
    endWord: ends.conn,
    end,
    endLabel:
      ends.conn === "for" ? t("editor.aria.endsFor", { end }) : t("editor.aria.endsUntil", { end }),
    env,
    envLabel: t("editor.aria.runsIn", { env }),
    chat: chatWords ?? t("editor.pickChat"),
    chatLabel:
      chatWords === null ? t("editor.aria.noChat") : t("editor.aria.chat", { chat: chatWords }),
    ref,
    refLabel: t("editor.aria.branch", { ref }),
  };
}

// ── Changes ──────────────────────────────────────────────────────────

/**
 * A new first run. An end said as a duration ("for 1 week") keeps its
 * length; an end said as a date stays on that date.
 */
export function withStart(draft: ScheduleDraft, startMs: number): ScheduleDraft {
  const ends = endWords(draft.start, draft.endsAt);
  const moved: ScheduleDraft = {
    ...draft,
    start: startMs,
    endsAt: ends.dur ? startMs + (draft.endsAt - draft.start) : draft.endsAt,
  };
  // A weekly calendar schedule runs on its first run's weekday (and time).
  return calendarChoiceOf(draft) === "weekly"
    ? { ...moved, weekdays: calendarChoiceWeekdays("weekly", moved) }
    : moved;
}

/** A message's one-click fix applied to the field it names. */
export function applyDraftFix(
  draft: ScheduleDraft,
  key: "start" | "interval" | "end" | "title",
  value: number,
): ScheduleDraft {
  if (key === "start") return withStart(draft, value);
  if (key === "end") return { ...draft, endsAt: value };
  if (key === "interval") return { ...draft, kind: "fixed-interval", intervalMs: value };
  return draft;
}

/** Where a failed save sends focus: the first field that is wrong, in reading order. */
export type EditorFocusField = "title" | "start" | "interval" | "end" | "prompt" | "model";

export function firstInvalidField(errors: ScheduleErrors): EditorFocusField | null {
  const order: readonly EditorFocusField[] = [
    "title",
    "start",
    "interval",
    "end",
    "prompt",
    "model",
  ];
  return order.find((key) => errors[key]) ?? null;
}

/**
 * The token a refused save is about, read from the server's reason: the
 * branch ("Requested worktree base ref is unavailable.") or the model
 * ("Provider instance '…' is unavailable.", "Model option '…' is
 * unavailable."). Null when it is about the schedule as a whole ("Schedule
 * changed. Refresh before saving.", the limit, a lost connection).
 */
export function saveFailureField(reason: string | null | undefined): "ref" | "model" | null {
  if (!reason) return null;
  if (/\bbase ref\b/i.test(reason)) return "ref";
  if (/\b(provider instance|model option|model)\b/i.test(reason)) return "model";
  return null;
}

/** The prompt's character count, said once there is one ("257 / 12,000"). */
export function promptCount(length: number, max: number, t: AutomationsTranslator): string {
  return length > 0 ? t("editor.promptCount", { length, max }) : "";
}
