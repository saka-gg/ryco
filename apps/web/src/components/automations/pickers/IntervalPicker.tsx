import { automationsMessages } from "@ryco/client-runtime/i18n/messages/automations";
import {
  AUTOMATION_LIMITS,
  DAY_MS,
  HOUR_MS,
  INTERVAL_PRESETS,
  MINUTE_MS,
  WEEK_MS,
} from "@ryco/shared/automationSchedule";
import { MinusIcon, PlusIcon } from "lucide-react";
import { type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";

import { useTranslation } from "~/i18n";
import { cn } from "~/lib/utils";

import { type AutomationsTranslator, useScheduleWords } from "../scheduleWords";

import { PickerHint } from "./PickerHint";
import { PickerRadioRow, type PickerRadioOption } from "./PickerRadioRow";

const MIN_INTERVAL = AUTOMATION_LIMITS.minIntervalMs;
const MAX_INTERVAL = AUTOMATION_LIMITS.horizonMs;

type Unit = "min" | "h" | "d";
const UNIT_MS: Readonly<Record<Unit, number>> = { min: MINUTE_MS, h: HOUR_MS, d: DAY_MS };
const unitOptions = (t: AutomationsTranslator): ReadonlyArray<PickerRadioOption<Unit>> => [
  { value: "min", label: t("interval.unit.min") },
  { value: "h", label: t("interval.unit.h") },
  { value: "d", label: t("interval.unit.d") },
];
const CUSTOM = "custom";

/** The preset chips' short names, by interval. */
const PRESET_KEYS = new Map([
  [15 * MINUTE_MS, "interval.preset.15m"],
  [30 * MINUTE_MS, "interval.preset.30m"],
  [HOUR_MS, "interval.preset.1h"],
  [2 * HOUR_MS, "interval.preset.2h"],
  [6 * HOUR_MS, "interval.preset.6h"],
  [DAY_MS, "interval.preset.daily"],
  [WEEK_MS, "interval.preset.weekly"],
] as const);

/** "2 hours" · "1 day" · "45 min": an amount of a unit. */
const amountWords = (t: AutomationsTranslator, unit: Unit, n: number) =>
  t(`interval.amount.${unit}`, { count: Math.round(n * 100) / 100 });
/** The amount as typed back: at most two decimals, no trailing zeros. */
const formatAmount = (n: number) => String(Math.round(n * 100) / 100);
const clampInterval = (ms: number) =>
  Math.min(Math.max(Math.round(ms), MIN_INTERVAL), MAX_INTERVAL);
const bestUnit = (ms: number): Unit => (ms % DAY_MS === 0 ? "d" : ms % HOUR_MS === 0 ? "h" : "min");
const isPreset = (ms: number) => INTERVAL_PRESETS.some((preset) => preset.ms === ms);

interface IntervalState {
  /** The interval this state was built for (an outside change rebuilds it). */
  readonly value: number;
  readonly customOpen: boolean;
  readonly unit: Unit;
  readonly amount: number;
  /** What the amount field shows while it is being typed in (or can't be used). */
  readonly text: string;
  /** A quiet note that stays until the next change ("Rounded to 2 hours"). */
  readonly note: string | null;
  /** Why the typed amount can't be used, and the nearest one that can. */
  readonly bad: { readonly text: string; readonly fixMs: number } | null;
}

function stateFor(value: number): IntervalState {
  const unit = bestUnit(value);
  const amount = value / UNIT_MS[unit];
  return {
    value,
    customOpen: !isPreset(value),
    unit,
    amount,
    text: formatAmount(amount),
    note: null,
    bad: null,
  };
}

export interface IntervalPickerProps {
  readonly valueMs: number;
  readonly onChange: (ms: number) => void;
  /** A preset chip was clicked (hosts close their popover on it). */
  readonly onCommit?: ((ms: number) => void) | undefined;
  /** Why the typed amount can't be used, or null once it can. */
  readonly onInvalid?: ((reason: string | null) => void) | undefined;
  readonly label?: string | undefined;
  /** Say that day-based intervals are elapsed time (hosts without a run preview). */
  readonly dstHint?: boolean | undefined;
  /**
   * No interval is chosen (the schedule repeats on the calendar instead): nothing is
   * checked, and any choice here reports itself, even the interval already set.
   */
  readonly unselected?: boolean | undefined;
  readonly className?: string | undefined;
}

/**
 * How often a schedule repeats: seven preset chips and Custom, at least
 * 15 minutes and at most 90 days. Custom reveals a stepper (↑/↓, Shift for
 * 3×) and a unit row; switching units converts what is set (1 day → 24 hours),
 * rounding only when it must and saying so. A typed amount outside the limits
 * says why, with a one-click fix, and never pretends it applied; leaving the
 * field settles on the nearest valid amount.
 */
export function IntervalPicker(props: IntervalPickerProps) {
  const t = useTranslation(automationsMessages);
  const words = useScheduleWords();
  const presetLabel = (preset: (typeof INTERVAL_PRESETS)[number]) => {
    const key = PRESET_KEYS.get(preset.ms);
    return key ? t(key) : preset.label;
  };
  const incoming = clampInterval(Number.isFinite(props.valueMs) ? props.valueMs : HOUR_MS);
  const [state, setState] = useState<IntervalState>(() => stateFor(incoming));
  if (state.value !== incoming) setState(stateFor(incoming));
  const { customOpen, unit, amount, note, bad } = state;
  const value = incoming;

  const inputRef = useRef<HTMLInputElement | null>(null);
  const focusInputRef = useRef(false);
  const [inputFocused, setInputFocused] = useState(false);

  useLayoutEffect(() => {
    if (!focusInputRef.current || !customOpen) return;
    focusInputRef.current = false;
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [customOpen]);

  /** Applies the next state and reports a changed interval (and validity). */
  const apply = (next: Omit<IntervalState, "value"> & { readonly value?: number }) => {
    const nextValue = next.value ?? value;
    if ((next.bad?.text ?? null) !== (bad?.text ?? null)) props.onInvalid?.(next.bad?.text ?? null);
    setState({ ...next, value: nextValue });
    if (nextValue !== value || props.unselected) props.onChange(nextValue);
  };

  /** setValue: clamp, and with `keepUnit` false re-derive amount (and the unit unless custom). */
  const withValue = (
    base: Omit<IntervalState, "value">,
    ms: number,
    keepUnit: boolean,
  ): Omit<IntervalState, "value"> & { readonly value: number } => {
    const v = clampInterval(ms);
    if (keepUnit) return { ...base, value: v };
    if (base.customOpen) {
      const nextAmount = v / UNIT_MS[base.unit];
      return { ...base, value: v, amount: nextAmount, text: formatAmount(nextAmount) };
    }
    const nextUnit = bestUnit(v);
    const nextAmount = v / UNIT_MS[nextUnit];
    return {
      ...base,
      value: v,
      unit: nextUnit,
      amount: nextAmount,
      text: formatAmount(nextAmount),
    };
  };

  const onPreset = (choice: string, how: "click" | "key") => {
    if (choice === CUSTOM) {
      if (!customOpen) {
        const nextUnit = bestUnit(value);
        const nextAmount = value / UNIT_MS[nextUnit];
        apply({
          ...state,
          customOpen: true,
          unit: nextUnit,
          amount: nextAmount,
          text: formatAmount(nextAmount),
          note: null,
        });
      } else apply({ ...state, note: null });
      if (how !== "click") return;
      // A click goes on to the amount; the field is inert until the row opens.
      if (customOpen) {
        inputRef.current?.focus();
        inputRef.current?.select();
      } else focusInputRef.current = true;
      return;
    }
    const ms = Number(choice);
    apply(withValue({ ...state, customOpen: false, note: null, bad: null }, ms, false));
    if (how === "click") props.onCommit?.(clampInterval(ms));
  };

  const onUnit = (next: Unit) => {
    if (next === unit) return;
    // Convert what is set (1 day → 24 hours → 1,440 min), never reinterpret the number.
    const exact = value / UNIT_MS[next];
    const two = Math.round(exact * 100) / 100;
    if (Math.abs(two - exact) < 1e-9) {
      apply({ ...state, unit: next, amount: two, text: formatAmount(two), note: null, bad: null });
      return;
    }
    const rounded = Math.max(1, Math.round(exact));
    apply(
      withValue(
        {
          ...state,
          unit: next,
          amount: rounded,
          text: formatAmount(rounded),
          note: t("interval.rounded", { amount: amountWords(t, next, rounded) }),
          bad: null,
        },
        rounded * UNIT_MS[next],
        true,
      ),
    );
  };

  const stepBy = (direction: number) => {
    const size = unit === "min" ? 5 : 1;
    let n = Math.round(amount * 100) / 100 + direction * size;
    let nextNote: string | null = null;
    if (n * UNIT_MS[unit] < MIN_INTERVAL) {
      n = MIN_INTERVAL / UNIT_MS[unit];
      if (direction < 0) nextNote = t("interval.shortest");
    } else if (n * UNIT_MS[unit] > MAX_INTERVAL) {
      n = MAX_INTERVAL / UNIT_MS[unit];
      if (direction > 0) nextNote = t("interval.longest");
    }
    apply(
      withValue(
        { ...state, amount: n, text: formatAmount(n), note: nextNote, bad: null },
        n * UNIT_MS[unit],
        true,
      ),
    );
  };

  const readAmount = (text: string) => {
    const n = Number.parseFloat(text.replace(",", "."));
    return Number.isFinite(n) && n > 0 ? n : null;
  };

  /* While typing: a usable amount applies live; an unusable one says why (and
     offers the nearest valid one) without pretending it applied. */
  const onAmountInput = (text: string) => {
    const n = readAmount(text);
    if (n == null) {
      apply({ ...state, text, note: null, bad: null });
      return;
    }
    const ms = n * UNIT_MS[unit];
    const typed = amountWords(t, unit, n);
    if (ms < MIN_INTERVAL) {
      apply({
        ...state,
        text,
        note: null,
        bad: { text: t("interval.underMinimum", { amount: typed }), fixMs: MIN_INTERVAL },
      });
      return;
    }
    if (ms > MAX_INTERVAL) {
      apply({
        ...state,
        text,
        note: null,
        bad: { text: t("interval.overLimit", { amount: typed }), fixMs: MAX_INTERVAL },
      });
      return;
    }
    apply(withValue({ ...state, text, amount: n, note: null, bad: null }, ms, true));
  };

  /* Leaving the field: an unusable amount becomes the nearest valid one, and says so. */
  const settleAmount = (text: string) => {
    const n = readAmount(text);
    if (n == null) {
      apply({ ...state, text: formatAmount(amount), bad: null });
      return;
    }
    const ms = n * UNIT_MS[unit];
    if (ms < MIN_INTERVAL || ms > MAX_INTERVAL) {
      const to = ms < MIN_INTERVAL ? MIN_INTERVAL : MAX_INTERVAL;
      const nextAmount = to / UNIT_MS[unit];
      apply(
        withValue(
          {
            ...state,
            amount: nextAmount,
            text: formatAmount(nextAmount),
            bad: null,
            note:
              to === MIN_INTERVAL
                ? t("interval.setToShortest", { duration: words.duration(to) })
                : t("interval.setToLongest", { duration: words.duration(to) }),
          },
          to,
          true,
        ),
      );
      return;
    }
    apply({ ...state, text: formatAmount(n) });
  };

  const onAmountKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      event.preventDefault();
      stepBy((event.key === "ArrowUp" ? 1 : -1) * (event.shiftKey ? 3 : 1));
    } else if (event.key === "Enter") {
      event.preventDefault();
      settleAmount(event.currentTarget.value);
    }
  };

  const applyFix = () => {
    if (!bad) return;
    const fixAmount = bad.fixMs / UNIT_MS[unit];
    apply(
      withValue(
        { ...state, amount: fixAmount, text: formatAmount(fixAmount), note: null, bad: null },
        bad.fixMs,
        true,
      ),
    );
    inputRef.current?.focus();
  };
  const hint: { readonly text: string; readonly tone: "warn" | "muted" } | null = bad
    ? { text: bad.text, tone: "warn" }
    : note
      ? { text: note, tone: "muted" }
      : props.dstHint && value % DAY_MS === 0
        ? { text: t("interval.dstHint"), tone: "muted" }
        : null;

  const presetOptions: ReadonlyArray<PickerRadioOption<string>> = [
    ...INTERVAL_PRESETS.map((preset) => ({
      value: String(preset.ms),
      label: presetLabel(preset),
      ariaLabel: words.interval(preset.ms),
    })),
    { value: CUSTOM, label: t("interval.custom"), ariaLabel: t("interval.customInterval") },
  ];
  const checked = props.unselected ? null : customOpen ? CUSTOM : String(value);
  const revealOpen = customOpen && !props.unselected;
  const hintRef = useRef<HTMLDivElement | null>(null);

  return (
    <div className={cn("pk flex min-w-0 flex-col items-start", props.className)}>
      <PickerRadioRow
        label={props.label ?? t("interval.repeatEvery")}
        options={presetOptions}
        value={checked}
        onSelect={onPreset}
      />
      <div
        className="pk-reveal"
        role="group"
        aria-label={t("interval.customInterval")}
        data-open={revealOpen ? "" : undefined}
        inert={!revealOpen}
      >
        <div className="pk-reveal-in">
          <div className="pk-stepper">
            <button
              type="button"
              className="pk-icon-btn"
              aria-label={t("interval.less")}
              onClick={() => stepBy(-1)}
            >
              <MinusIcon className="pk-ic" aria-hidden />
            </button>
            <input
              ref={inputRef}
              className="pk-step-input"
              type="text"
              inputMode="decimal"
              aria-label={t("interval.amountLabel")}
              autoComplete="off"
              value={inputFocused || bad ? state.text : formatAmount(amount)}
              onChange={(event) => onAmountInput(event.target.value)}
              onFocus={() => setInputFocused(true)}
              onBlur={(event) => {
                setInputFocused(false);
                // Heading for the hint's own fix: let that click decide.
                const to = event.relatedTarget;
                if (to instanceof Node && hintRef.current?.contains(to)) return;
                settleAmount(event.currentTarget.value);
              }}
              onKeyDown={onAmountKeyDown}
            />
            <button
              type="button"
              className="pk-icon-btn"
              aria-label={t("interval.more")}
              onClick={() => stepBy(1)}
            >
              <PlusIcon className="pk-ic" aria-hidden />
            </button>
          </div>
          <PickerRadioRow
            label={t("interval.unitLabel")}
            options={unitOptions(t)}
            value={unit}
            onSelect={(next) => onUnit(next)}
          />
        </div>
      </div>
      <div ref={hintRef} className="self-stretch">
        <PickerHint
          text={hint?.text ?? null}
          tone={hint?.tone}
          fixLabel={bad ? t("hint.use", { value: words.duration(bad.fixMs) }) : null}
          onFix={applyFix}
        />
      </div>
    </div>
  );
}
