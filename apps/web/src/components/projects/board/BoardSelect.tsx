import type { ReactNode } from "react";
import { cn } from "~/lib/utils";
import {
  Select,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
  SelectGroup,
  SelectGroupLabel,
} from "../../ui/select";

interface Choice {
  value: string;
  label: string;
  icon?: ReactNode;
}

function choiceContent(item: Choice) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {item.icon}
      <span className="truncate">{item.label}</span>
    </span>
  );
}

function choiceItem(item: Choice) {
  return (
    <SelectItem key={item.value} value={item.value} label={item.label} className="rounded-md">
      {choiceContent(item)}
    </SelectItem>
  );
}

/** Shared compact controls for the board toolbar, imports and card editor. */
export function BoardSelect({
  label,
  value,
  onChange,
  options,
  groups = [],
  name,
  className,
  disabled,
  ghost,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: readonly Choice[];
  groups?: readonly { label: string; options: readonly Choice[] }[];
  name?: string;
  className?: string;
  disabled?: boolean;
  ghost?: boolean;
}) {
  const selected =
    options.find((o) => o.value === value) ??
    groups.flatMap((group) => group.options).find((o) => o.value === value);
  return (
    <Select
      value={value}
      name={name}
      disabled={disabled}
      onValueChange={(next) => {
        if (typeof next === "string") onChange(next);
      }}
    >
      <SelectTrigger
        size="sm"
        variant={ghost ? "ghost" : "default"}
        aria-label={label}
        className={cn("h-8 min-w-0 w-auto max-w-52 text-foreground", className)}
      >
        <SelectValue className="min-w-0">{selected ? choiceContent(selected) : label}</SelectValue>
      </SelectTrigger>
      <SelectPopup
        alignItemWithTrigger={false}
        className="min-w-40 max-w-[min(22rem,var(--available-width))] max-h-[min(22rem,var(--available-height))]"
      >
        {options.map(choiceItem)}
        {groups.map((group) =>
          group.options.length ? (
            <SelectGroup key={group.label}>
              <SelectGroupLabel>{group.label}</SelectGroupLabel>
              {group.options.map(choiceItem)}
            </SelectGroup>
          ) : null,
        )}
      </SelectPopup>
    </Select>
  );
}
