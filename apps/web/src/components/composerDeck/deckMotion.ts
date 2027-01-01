// FILE: deckMotion.ts
// Purpose: The movement of everything on the composer: one easing, a few durations, and the rule
//          that nothing moves when the reader asked for less motion.
// Layer: Composer
// Exports: SLIDE_MS, deckMotionOff, deckSlide, deckAnimate

import { PREFERS_REDUCED_MOTION_QUERY, readMotionDurationMs } from "../../lib/perf/motion";

const DECK_EASE = "cubic-bezier(.22,1,.36,1)";

/** Reduced motion by the system, or by the app's own Motion preference (its steps are zero). */
export function deckMotionOff(): boolean {
  return (
    window.matchMedia(PREFERS_REDUCED_MOTION_QUERY).matches ||
    readMotionDurationMs("--app-motion-duration-stack", 260) === 0
  );
}

/** Things that make room for each other. */
export const SLIDE_MS = 320;
const SLIDE = "deck-slide";

/** From where it was to where it is; one still on its way carries on from what is seen. */
export function deckSlide(element: HTMLElement, from: number, axis: "left" | "top"): void {
  // Measured without its own slide, which the one starting here takes over from.
  for (const animation of element.getAnimations()) if (animation.id === SLIDE) animation.cancel();
  const distance = from - element.getBoundingClientRect()[axis];
  if (Math.abs(distance) <= 1) return;
  deckAnimate(
    element,
    [
      { transform: axis === "left" ? `translateX(${distance}px)` : `translateY(${distance}px)` },
      { transform: "none" },
    ],
    { id: SLIDE, duration: SLIDE_MS },
  );
}

/** One movement on the shared easing. */
export function deckAnimate(
  element: Element,
  keyframes: Keyframe[],
  options: KeyframeAnimationOptions,
): Animation {
  return element.animate(keyframes, { easing: DECK_EASE, ...options });
}
