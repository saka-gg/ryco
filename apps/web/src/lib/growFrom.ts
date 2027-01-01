// FILE: growFrom.ts
// Purpose: Lets a view that covers its container grow out of what was clicked, and close back
//          into it.
// Layer: Web UI motion primitive
// Exports: useGrowingView

import { useCallback, useLayoutEffect, useRef } from "react";

import { LARGE_SURFACE_EASING } from "~/lib/perf/motion";
import { isReducedMotionEffective } from "~/themes/appearancePreferences";

const OPEN_MS = 380;
const OPEN_EASING = "cubic-bezier(0.22, 1, 0.36, 1)";
const CLOSE_MS = 340;
const CORNER = "14px";

interface Places {
  readonly from: DOMRect;
  readonly to: DOMRect;
}

/** Null when nothing moves: under reduced motion, or once the origin left the page. */
function readPlaces(view: HTMLElement, origin: Element | null | undefined): Places | null {
  if (!origin?.isConnected || isReducedMotionEffective()) return null;
  const from = origin.getBoundingClientRect();
  const to = view.getBoundingClientRect();
  return from.width === 0 || to.width === 0 ? null : { from, to };
}

/** The view cut down to where it came from. */
function cutTo({ from, to }: Places): string {
  const edge = (value: number) => `${Math.max(0, value)}px`;
  return `inset(${edge(from.top - to.top)} ${edge(to.right - from.right)} ${edge(
    to.bottom - from.bottom,
  )} ${edge(from.left - to.left)} round ${CORNER})`;
}

const UNCUT = `inset(0px 0px 0px 0px round ${CORNER})`;

function open(view: HTMLElement, origin: Element): void {
  const places = readPlaces(view, origin);
  if (places === null) return;
  view.animate(
    [
      { clipPath: cutTo(places), opacity: 0.2 },
      { opacity: 1, offset: 0.35 },
      { clipPath: UNCUT, opacity: 1 },
    ],
    { duration: OPEN_MS, easing: OPEN_EASING },
  );
}

interface Closing {
  readonly finished: Promise<unknown>;
  /** Gives back what was hidden for it. */
  readonly end: () => void;
}

/**
 * Back to where it came from. What the view shows of the origin itself (`data-view-subject`)
 * travels there while the rest fades, moved by the compositor alone; a view without it is cut down
 * to its origin.
 */
function close(view: HTMLElement, origin: HTMLElement | null | undefined): Closing | null {
  const places = readPlaces(view, origin);
  if (places === null || !origin) return null;
  const options = { duration: CLOSE_MS, easing: LARGE_SURFACE_EASING, fill: "forwards" } as const;
  const subject = view.querySelector("[data-view-subject] [data-image-zoom]");
  const shown = subject?.getBoundingClientRect();
  if (!subject || !shown || shown.width === 0 || shown.height === 0) {
    const cut = view.animate(
      [
        { clipPath: UNCUT, opacity: 1 },
        { opacity: 1, offset: 0.55 },
        { clipPath: cutTo(places), opacity: 0 },
      ],
      options,
    );
    return { finished: cut.finished, end: () => undefined };
  }
  const { from } = places;
  // It covers its place, which may show it cropped.
  const scale = Math.max(from.width / shown.width, from.height / shown.height);
  const x = from.left + from.width / 2 - (shown.left + shown.width / 2);
  const y = from.top + from.height / 2 - (shown.top + shown.height / 2);
  const cropX = Math.max(0, (shown.width - from.width / scale) / 2);
  const cropY = Math.max(0, (shown.height - from.height / scale) / 2);
  const corner = (element: Element) =>
    Number.parseFloat(getComputedStyle(element).borderTopLeftRadius) || 0;
  const cropped = cropX > 0.5 || cropY > 0.5;
  // Nothing on the way cuts it off, and it is not there twice.
  view.dataset.closing = "";
  origin.style.visibility = "hidden";
  const travel = subject.animate(
    [
      {
        transform: "none",
        ...(cropped ? { clipPath: `inset(0px 0px round ${corner(subject)}px)` } : {}),
      },
      {
        transform: `translate(${x}px, ${y}px) scale(${scale})`,
        ...(cropped
          ? { clipPath: `inset(${cropY}px ${cropX}px round ${corner(origin) / scale}px)` }
          : {}),
      },
    ],
    options,
  );
  for (const part of view.querySelectorAll("[data-view-chrome]")) {
    part.animate({ opacity: 0 }, { ...options, duration: CLOSE_MS * 0.35, easing: "ease-out" });
  }
  view
    .querySelector("[data-view-ground]")
    ?.animate({ opacity: 0 }, { ...options, duration: CLOSE_MS * 0.8, easing: "ease-in-out" });
  return {
    finished: travel.finished,
    end: () => {
      origin.style.visibility = "";
    },
  };
}

/**
 * A view that opens out of `from` and closes back into it, with the focus following. Without an
 * origin it opens and closes at once.
 */
export function useGrowingView(from: HTMLElement | null | undefined, onClosed: () => void) {
  const viewRef = useRef<HTMLDivElement>(null);
  const closingRef = useRef<Closing | "done" | null>(null);
  useLayoutEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    if (from) open(view, from);
    view.focus({ preventScroll: true });
    return () => {
      // Taken away while it closed.
      const closing = closingRef.current;
      if (closing !== null && closing !== "done") closing.end();
    };
  }, [from]);
  const onClose = useCallback(() => {
    if (closingRef.current !== null) return;
    const closed = () => {
      // Whatever took the focus while it closed (the composer) keeps it.
      const hadFocus = viewRef.current?.contains(document.activeElement) === true;
      onClosed();
      if (hadFocus) from?.focus({ preventScroll: true });
    };
    const closing = viewRef.current ? close(viewRef.current, from) : null;
    closingRef.current = closing ?? "done";
    if (closing === null) {
      closed();
      return;
    }
    const settle = () => {
      closing.end();
      closed();
    };
    closing.finished.then(settle, settle);
  }, [from, onClosed]);
  return [viewRef, onClose] as const;
}
