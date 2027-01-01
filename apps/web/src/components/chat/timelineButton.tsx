// FILE: timelineButton.tsx
// Purpose: The two buttons a request to the reader ends in: what it is for, and the way out.
// Layer: Chat timeline
// Exports: TimelineButton

import type { ComponentProps } from "react";

import { cn } from "~/lib/utils";

export function TimelineButton(props: ComponentProps<"button"> & { readonly primary?: boolean }) {
  const { primary = false, className, ...rest } = props;
  return (
    <button
      type="button"
      {...rest}
      className={cn(
        "inline-flex h-[34px] shrink-0 items-center rounded-[11px] px-3.5 text-[13px] font-medium whitespace-nowrap outline-none transition-[background-color,opacity] duration-150 focus-visible:ring-2 focus-visible:ring-ring/70 disabled:pointer-events-none disabled:opacity-50",
        primary
          ? "bg-foreground text-background hover:opacity-88 focus-visible:ring-offset-2 focus-visible:ring-offset-background"
          : "ring-1 ring-inset ring-foreground/18 hover:bg-foreground/6",
        className,
      )}
    />
  );
}
