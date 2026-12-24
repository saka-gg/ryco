import { ChevronDownIcon, SearchIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import {
  Combobox,
  ComboboxEmpty,
  ComboboxInput,
  ComboboxItem,
  ComboboxList,
  ComboboxPopup,
  ComboboxTrigger,
} from "./combobox";

/** A button with a searchable, keyboard-navigable list. The query belongs to one opening. */
export function SearchPicker<T extends { key: string }>({
  items,
  value,
  label,
  placeholder,
  empty,
  searchText,
  onSelect,
  renderItem,
  children,
  className,
  disabled,
}: {
  items: readonly T[];
  value: string | null;
  label: string;
  placeholder: string;
  empty: string;
  searchText: (item: T) => string;
  onSelect: (item: T) => void;
  renderItem: (item: T) => ReactNode;
  children: ReactNode;
  className?: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const trigger = useRef<HTMLButtonElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = needle
    ? items.filter((item) => searchText(item).toLowerCase().includes(needle))
    : items;
  function changeOpen(next: boolean) {
    setOpen(next);
    if (!next) setQuery("");
  }
  return (
    <Combobox<T>
      items={items}
      filteredItems={matches}
      itemToStringValue={(item) => item.key}
      itemToStringLabel={searchText}
      isItemEqualToValue={(a, b) => a.key === b.key}
      autoHighlight
      open={open}
      value={value === null ? null : (items.find((item) => item.key === value) ?? null)}
      onValueChange={(item) => {
        if (item && item.key !== value) onSelect(item);
      }}
      onOpenChange={changeOpen}
      disabled={disabled}
    >
      <ComboboxTrigger
        ref={trigger}
        aria-label={label}
        render={<button type="button" />}
        className={cn(
          "inline-flex min-w-0 cursor-pointer items-center gap-1.5 rounded-lg font-medium outline-hidden transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent data-disabled:cursor-default data-disabled:opacity-50 [-webkit-app-region:no-drag]",
          className,
        )}
      >
        {children}
        <ChevronDownIcon aria-hidden className="size-3 shrink-0 opacity-60" />
      </ComboboxTrigger>
      <ComboboxPopup anchor={trigger} align="start" className="w-80 rounded-xl">
        <div className="border-b p-1.5">
          <ComboboxInput
            aria-label={placeholder}
            placeholder={placeholder}
            showTrigger={false}
            startAddon={<SearchIcon />}
            size="sm"
            className="rounded-md [&_input]:font-sans"
            inputClassName="ring-0"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
        </div>
        <ComboboxEmpty>{empty}</ComboboxEmpty>
        <ComboboxList className="max-h-72">
          {(item: T, index) => (
            <ComboboxItem key={item.key} index={index} value={item} contentClassName="min-w-0">
              {renderItem(item)}
            </ComboboxItem>
          )}
        </ComboboxList>
      </ComboboxPopup>
    </Combobox>
  );
}
