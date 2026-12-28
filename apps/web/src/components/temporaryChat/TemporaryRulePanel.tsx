import { temporaryChatMessages } from "@ryco/client-runtime/i18n/messages/temporaryChat";
import { temporaryRuleSpan } from "@ryco/client-runtime/state/threads";
import {
  TEMPORARY_THREAD_MINUTES_MAX,
  type TemporaryThreadRule,
} from "@ryco/contracts/temporary-thread";
import {
  isManualTemporaryRule,
  TEMPORARY_THREAD_MINUTE_CHOICES,
} from "@ryco/shared/temporaryThread";
import { type ReactNode, useId, useState } from "react";

import { useTranslation } from "../../i18n";
import { Input } from "../ui/input";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { spanText } from "@ryco/client-runtime/state/threads/temporaryThreadWords";

const UNIT_MINUTES = { minutes: 1, hours: 60, days: 24 * 60 } as const;
type Unit = keyof typeof UNIT_MINUTES;
const UNITS: ReadonlyArray<Unit> = ["minutes", "hours", "days"];

const isChoice = (minutes: number) =>
  (TEMPORARY_THREAD_MINUTE_CHOICES as ReadonlyArray<number>).includes(minutes);

/** What deletes a temporary chat: the time without activity, closing it, settling it. */
export function TemporaryRuleFields({
  rule,
  onChange,
}: {
  readonly rule: TemporaryThreadRule;
  readonly onChange: (rule: TemporaryThreadRule) => void;
}) {
  const t = useTranslation(temporaryChatMessages);
  const { afterMinutes } = rule;
  // Stays open once it was chosen, also while its number happens to be one of the choices.
  const [custom, setCustom] = useState(afterMinutes !== null && !isChoice(afterMinutes));
  const value = custom ? "custom" : afterMinutes === null ? "never" : String(afterMinutes);
  const label = (choice: string) =>
    choice === "never"
      ? t("panel.never")
      : choice === "custom"
        ? t("panel.custom")
        : spanText(t, temporaryRuleSpan(Number(choice)));
  return (
    <div className="divide-y divide-border/60">
      <Field label={t("panel.after")}>
        {(id) => (
          <Select
            value={value}
            onValueChange={(next) => {
              if (next === null) return;
              setCustom(next === "custom");
              if (next === "custom") {
                if (afterMinutes === null) onChange({ ...rule, afterMinutes: 60 });
              } else {
                onChange({ ...rule, afterMinutes: next === "never" ? null : Number(next) });
              }
            }}
          >
            <SelectTrigger id={id} size="xs" className="w-auto min-w-0">
              <SelectValue>{label}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {[...TEMPORARY_THREAD_MINUTE_CHOICES.map(String), "custom", "never"].map((choice) => (
                <SelectItem key={choice} value={choice}>
                  {label(choice)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
        )}
      </Field>
      {custom && afterMinutes !== null ? (
        <CustomTime
          minutes={afterMinutes}
          onChange={(minutes) => onChange({ ...rule, afterMinutes: minutes })}
        />
      ) : null}
      <Field label={t("panel.onClose")} description={t("panel.onCloseDescription")}>
        {(id) => (
          <Switch
            id={id}
            checked={rule.onClose}
            onCheckedChange={(onClose) => onChange({ ...rule, onClose })}
          />
        )}
      </Field>
      <Field label={t("panel.onSettle")} description={t("panel.onSettleDescription")}>
        {(id) => (
          <Switch
            id={id}
            checked={rule.onSettle}
            onCheckedChange={(onSettle) => onChange({ ...rule, onSettle })}
          />
        )}
      </Field>
      {isManualTemporaryRule(rule) ? (
        <p role="status" className="py-2.5 text-muted-foreground text-xs leading-relaxed">
          {t("panel.manual")}
        </p>
      ) : null}
    </div>
  );
}

function Field({
  label,
  description,
  children,
}: {
  readonly label: string;
  readonly description?: string;
  readonly children: (id: string) => ReactNode;
}) {
  const id = useId();
  return (
    <div className="flex items-start justify-between gap-4 py-2.5">
      <label htmlFor={id} className="min-w-0 cursor-pointer">
        <span className="block text-[13px] text-foreground leading-5">{label}</span>
        {description === undefined ? null : (
          <span className="mt-0.5 block text-muted-foreground text-xs leading-relaxed">
            {description}
          </span>
        )}
      </label>
      <span className="flex shrink-0 items-center">{children(id)}</span>
    </div>
  );
}

/**
 * Any number of minutes, hours or days up to what the node takes. Written once it is typed: "15"
 * must not be one minute on the way.
 */
function CustomTime({
  minutes,
  onChange,
}: {
  readonly minutes: number;
  readonly onChange: (minutes: number) => void;
}) {
  const t = useTranslation(temporaryChatMessages);
  const initial = temporaryRuleSpan(minutes);
  const [amount, setAmount] = useState(String(initial.count));
  const [unit, setUnit] = useState<Unit>(initial.unit as Unit);
  const commit = (nextAmount: string, nextUnit: Unit) => {
    const count = Math.min(
      TEMPORARY_THREAD_MINUTES_MAX / UNIT_MINUTES[nextUnit],
      Math.round(Number(nextAmount)),
    );
    // Not a time: back to the one that holds.
    if (!(count >= 1)) {
      const held = temporaryRuleSpan(minutes);
      setAmount(String(held.count));
      setUnit(held.unit as Unit);
      return;
    }
    setAmount(String(count));
    const next = count * UNIT_MINUTES[nextUnit];
    if (next !== minutes) onChange(next);
  };
  return (
    <div className="flex items-center justify-end gap-2 py-2.5">
      <Input
        size="sm"
        type="number"
        inputMode="numeric"
        min={1}
        max={TEMPORARY_THREAD_MINUTES_MAX / UNIT_MINUTES[unit]}
        value={amount}
        aria-label={t("panel.customAmount")}
        className="w-20"
        onChange={(event) => setAmount(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
        }}
        onBlur={() => commit(amount, unit)}
      />
      <Select
        value={unit}
        onValueChange={(next) => {
          if (next === null) return;
          setUnit(next as Unit);
          commit(amount, next as Unit);
        }}
      >
        <SelectTrigger size="xs" className="w-auto min-w-0" aria-label={t("panel.customUnit")}>
          <SelectValue>{(value: Unit) => t(`panel.unit.${value}`)}</SelectValue>
        </SelectTrigger>
        <SelectPopup align="end" alignItemWithTrigger={false}>
          {UNITS.map((entry) => (
            <SelectItem key={entry} value={entry}>
              {t(`panel.unit.${entry}`)}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}
