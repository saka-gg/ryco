// FILE: TimelineMark.tsx
// Purpose: The quiet line for what happened to the chat itself (it was compacted, its model or
//          account changed, a connected app acted on it): words at the left, a hairline after them.
// Layer: Chat timeline
// Exports: TIMELINE_MARK_CLASS_NAME, TIMELINE_MARK_STRONG_CLASS_NAME, TimelineMarkIcon,
//          TIMELINE_MONOGRAM_CLASS_NAME

import type { ReactNode } from "react";

export const TIMELINE_MARK_CLASS_NAME =
  "flex w-full min-w-0 items-center gap-2 text-left text-[13px] leading-5 text-foreground/46 after:h-px after:min-w-4 after:flex-1 after:bg-border after:content-['']";

/** What a mark is about. */
export const TIMELINE_MARK_STRONG_CLASS_NAME = "font-medium text-foreground/78";

/** The 16px slot every line of the timeline starts with. */
export function TimelineMarkIcon(props: { readonly children: ReactNode }) {
  return (
    <span aria-hidden className="grid size-4 shrink-0 place-items-center [&_svg]:size-3.5">
      {props.children}
    </span>
  );
}

/** A chat's or an agent's initials: its colour (`--mono`) mixed into the page, not a badge on it. */
export const TIMELINE_MONOGRAM_CLASS_NAME =
  "grid size-4 shrink-0 place-items-center rounded-[5px] bg-[color-mix(in_srgb,var(--mono)_26%,var(--background))] text-[9px] leading-none font-semibold text-[color-mix(in_srgb,var(--mono)_70%,var(--foreground))]";
