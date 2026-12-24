import { useState, type ReactNode } from "react";
import {
  Autocomplete,
  AutocompleteInput,
  AutocompleteItem,
  AutocompleteList,
  AutocompletePopup,
} from "../../ui/autocomplete";

/** Imported boards can use any label. Suggestions should never constrain typed text. */
export function BoardAutocomplete({
  id,
  name,
  value,
  options,
  placeholder,
  onChange,
  onFocus,
  onAdd,
  icon,
}: {
  id: string;
  name: string;
  value: string;
  options: readonly string[];
  placeholder: string;
  onChange: (value: string) => void;
  onFocus?: () => void;
  onAdd?: (value: string) => void;
  icon?: (value: string) => ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const [typing, setTyping] = useState(false);
  const needle = typing || onAdd ? value.trim().toLowerCase() : "";
  const matches = needle
    ? options.filter((option) => option.toLowerCase().includes(needle))
    : options;
  return (
    <Autocomplete
      openOnInputClick
      items={options}
      filteredItems={matches}
      name={name}
      value={value}
      open={open && matches.length > 0}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) setTyping(false);
      }}
      onValueChange={(next, details) => {
        setTyping(details.reason === "input-change");
        if (onAdd && details.reason === "item-press") onAdd(next);
        else onChange(next);
      }}
    >
      <AutocompleteInput
        id={id}
        placeholder={placeholder}
        autoComplete="off"
        onFocus={onFocus}
        onBlur={() => {
          setOpen(false);
          setTyping(false);
        }}
        startAddon={icon?.(value)}
        showTrigger={!onAdd}
        onKeyDown={(event) => {
          if (
            !onAdd ||
            event.key !== "Enter" ||
            event.metaKey ||
            event.ctrlKey ||
            event.nativeEvent.isComposing ||
            event.currentTarget.hasAttribute("aria-activedescendant")
          )
            return;
          event.preventDefault();
          onAdd(value);
          setOpen(false);
        }}
      />
      <AutocompletePopup className="max-w-[min(20rem,var(--available-width))]">
        <AutocompleteList>
          {(option: string) => (
            <AutocompleteItem key={option} value={option} className="gap-2">
              {icon?.(option)}
              <span className="truncate">{option}</span>
            </AutocompleteItem>
          )}
        </AutocompleteList>
      </AutocompletePopup>
    </Autocomplete>
  );
}
