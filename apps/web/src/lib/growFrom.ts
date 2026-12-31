// FILE: growFrom.ts
// Purpose: Lets a view that covers its container grow out of what was clicked, and close back
//          into it.
// Layer: Web UI motion primitive
// Exports: growFrom, useGrowingView

import { useCallback, useLayoutEffect, useRef } from "react";

import { isReducedMotionEffective } from "~/themes/appearancePreferences";

const OPEN_MS = 380;
const CLOSE_MS = 260;
const EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const CORNER = "14px";

/** Null when nothing moves: under reduced motion, or once the origin left the page. */
export function growFrom(
  view: HTMLElement,
  origin: Element | null | undefined,
  direction: "open" | "close",
): Animation | null {
  if (!origin?.isConnected || isReducedMotionEffective()) return null;
  const from = origin.getBoundingClientRect();
  const to = view.getBoundingClientRect();
  if (from.width === 0 || to.width === 0) return null;
  const edge = (value: number) => `${Math.max(0, value)}px`;
  const collapsed = {
    clipPath: `inset(${edge(from.top - to.top)} ${edge(to.right - from.right)} ${edge(
      to.bottom - from.bottom,
    )} ${edge(from.left - to.left)} round ${CORNER})`,
    opacity: 0.2,
  };
  const full = { clipPath: `inset(0px 0px 0px 0px round ${CORNER})`, opacity: 1 };
  return direction === "open"
    ? view.animate([collapsed, { opacity: 1, offset: 0.35 }, full], {
        duration: OPEN_MS,
        easing: EASING,
      })
    : view.animate([full, { opacity: 1, offset: 0.65 }, collapsed], {
        duration: CLOSE_MS,
        easing: EASING,
        fill: "forwards",
      });
}

/**
 * A view that opens out of `from` and closes back into it, with the focus following. Without an
 * origin it opens and closes at once.
 */
export function useGrowingView(from: HTMLElement | null | undefined, onClosed: () => void) {
  const viewRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef(false);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (from) growFrom(view, from, "open");
    view.focus({ preventScroll: true });
  }, [from]);
  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    const closed = () => {
      // Whatever took the focus while it closed (the composer) keeps it.
      const hadFocus = viewRef.current?.contains(document.activeElement) === true;
      onClosed();
      if (hadFocus) from?.focus({ preventScroll: true });
    };
    const motion = viewRef.current ? growFrom(viewRef.current, from, "close") : null;
    if (motion === null) closed();
    else motion.finished.then(closed, closed);
  }, [from, onClosed]);
  return [viewRef, close] as const;
}
