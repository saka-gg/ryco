import type { CSSProperties, ReactNode } from "react";

import { cn } from "~/lib/utils";

/** One item of the home's entrance (`.hub-enter`), at its place in the stagger. */
export function HomeEntrance({
  index,
  active,
  className,
  children,
}: {
  /** Its place in the stagger. */
  readonly index: number;
  readonly active: boolean;
  readonly className?: string;
  readonly children: ReactNode;
}) {
  return (
    <div
      className={cn(active && "hub-enter", className)}
      style={active ? ({ "--i": index } as CSSProperties) : undefined}
    >
      {children}
    </div>
  );
}

/** A section of the home: its name, and what can be done with all of it. */
export function HomeSectionHeading({
  title,
  detail,
  actions,
}: {
  readonly title: ReactNode;
  readonly detail?: ReactNode;
  readonly actions?: ReactNode;
}) {
  return (
    <div className="mb-3 flex min-h-7 flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <h2 className="flex min-w-0 items-center gap-2 font-medium text-sm">{title}</h2>
      <div className="flex items-center gap-2 text-muted-foreground text-xs">
        {detail}
        {actions}
      </div>
    </div>
  );
}
