// FILE: ScrollToEndButton.tsx
// Purpose: The round button over the composer that takes the reader back to the end of the chat.
// Layer: Chat timeline
// Exports: ScrollToEndButton

import { ChevronDownIcon } from "lucide-react";

export function ScrollToEndButton(props: {
  /** The reader scrolled away from the end. It stays mounted, so it also fades out. */
  readonly shown: boolean;
  readonly onPress: () => void;
}) {
  return (
    <button
      type="button"
      inert={!props.shown}
      onClick={props.onPress}
      data-scroll-to-end={props.shown ? "shown" : "hidden"}
      // The muted tint lies on the background colour, so text never shows through it.
      className="absolute bottom-[calc(var(--chat-composer-clearance,0px)+0.625rem)] left-1/2 z-30 -ml-[17px] grid size-[34px] cursor-pointer place-items-center rounded-full bg-background bg-linear-to-b from-muted to-muted text-foreground shadow-[0_0_0_1px_var(--border),0_4px_14px_rgb(0_0_0/0.22)] outline-none transition-[opacity,translate] duration-(--scroll-to-end-duration) ease-[ease,cubic-bezier(0.22,1,0.36,1)] [--scroll-to-end-duration:calc(var(--app-motion-duration-stack,260ms)*200/260)] focus-visible:ring-2 focus-visible:ring-ring/70 data-[scroll-to-end=hidden]:pointer-events-none data-[scroll-to-end=hidden]:translate-y-1.5 data-[scroll-to-end=hidden]:opacity-0"
    >
      <ChevronDownIcon aria-hidden className="size-3.5" />
      <span className="sr-only">Scroll to bottom</span>
    </button>
  );
}
