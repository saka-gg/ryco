import { Globe2Icon, TerminalIcon } from "lucide-react";
import type { ReactNode } from "react";

import { cn } from "../../lib/utils";

/** Form pieces the MCP server dialogs share (provider-native and Ryco's own servers). */
export function FieldLabel(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <label className="grid gap-1.5 text-xs font-medium text-foreground/80">
      <span>{props.label}</span>
      {props.children}
    </label>
  );
}

export function TextareaHelp({ children }: { readonly children: ReactNode }) {
  return <p className="text-[11px] leading-relaxed text-muted-foreground/70">{children}</p>;
}

/** Transport names are protocol names, the same in every language. */
const TRANSPORT_OPTIONS = [
  // oxlint-disable-next-line ryco/no-untranslated-text -- protocol name
  { value: "stdio" as const, label: "Stdio", icon: TerminalIcon },
  // oxlint-disable-next-line ryco/no-untranslated-text -- protocol name
  { value: "http" as const, label: "HTTP", icon: Globe2Icon },
] as const;

export function TransportToggle({
  value,
  onChange,
}: {
  readonly value: "stdio" | "http";
  readonly onChange: (value: "stdio" | "http") => void;
}) {
  return (
    <div className="grid grid-cols-2 rounded-[min(var(--radius-lg),0.625rem)] bg-muted/70 p-0.5">
      {TRANSPORT_OPTIONS.map((option) => {
        const Icon = option.icon;
        const active = value === option.value;
        return (
          <button
            key={option.value}
            type="button"
            onClick={() => onChange(option.value)}
            className={cn(
              "flex h-7 items-center justify-center gap-2 rounded-[min(var(--radius-md),0.5rem)] text-xs font-medium transition-[background-color,color,box-shadow] duration-(--app-motion-duration-chip)",
              active
                ? "bg-background text-foreground shadow-xs"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            <Icon className="size-3.5" />
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
