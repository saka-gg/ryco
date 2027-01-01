// FILE: TerminalSlide.tsx
// Purpose: The terminal under a chat sliding up when it is opened and back down when it is closed,
//          with the chat above giving and taking back the room as it goes.
// Layer: Web chat surface
// Exports: TerminalSlide, TERMINAL_SLIDE_UNMOUNT_MS

import { memo, useLayoutEffect, useRef, type ReactNode } from "react";

import { LARGE_SURFACE_EASING } from "../../lib/perf/motion";
import { deckAnimate, deckMotionOff } from "../composerDeck/deckMotion";

const TERMINAL_SLIDE_MS = 380;
/** When a closed terminal is surely out of view. */
export const TERMINAL_SLIDE_UNMOUNT_MS = TERMINAL_SLIDE_MS + 60;

/**
 * What it showed last stays as it was on the way out: a closed terminal's state is already gone,
 * and rendering what came instead would start a new one.
 */
const WhileOpen = memo(
  function WhileOpen(props: { readonly open: boolean; readonly children: ReactNode }) {
    return props.children;
  },
  (_previous, next) => !next.open,
);

export function TerminalSlide(props: {
  readonly open: boolean;
  /** Opened in front of the reader, rather than with a chat that had it open. */
  readonly slidesIn: boolean;
  /** Another chat's terminal, kept ready. */
  readonly hidden: boolean;
  readonly children: ReactNode;
}) {
  const { open, hidden } = props;
  const box = useRef<HTMLDivElement>(null);
  const shown = useRef(!props.slidesIn);
  useLayoutEffect(() => {
    const element = box.current;
    if (element === null || shown.current === open) return;
    shown.current = open;
    const from = open && element.getAnimations().length === 0 ? 0 : element.offsetHeight;
    for (const move of element.getAnimations()) move.cancel();
    element.style.height = "";
    if (hidden) return;
    if (deckMotionOff()) {
      if (!open) element.style.height = "0";
      return;
    }
    const full = element.offsetHeight;
    deckAnimate(element, [{ height: `${from}px` }, { height: `${open ? full : 0}px` }], {
      duration: TERMINAL_SLIDE_MS,
      easing: LARGE_SURFACE_EASING,
      fill: open ? "none" : "forwards",
    });
  }, [hidden, open]);
  return (
    <div ref={box} className={hidden ? "hidden" : "shrink-0 overflow-clip"} inert={!open}>
      <WhileOpen open={open}>{props.children}</WhileOpen>
    </div>
  );
}
