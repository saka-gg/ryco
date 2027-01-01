// FILE: useEasedWidth.ts
// Purpose: A box as wide as its content that eases to its new width when the content changes.
// Layer: Composer
// Exports: useEasedWidth

import { useLayoutEffect, useRef } from "react";

import { deckAnimate, deckMotionOff } from "./deckMotion";

const WIDTH_MS = 380;

/**
 * A ref for the box. A width that follows the room around it is taken over at once, and so is the
 * width of another `scope`: that is different content, not content that changed.
 */
export function useEasedWidth(scope: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    if (box === null || typeof ResizeObserver === "undefined") return;
    const room = () => box.parentElement?.clientWidth ?? 0;
    let width = box.offsetWidth;
    let around = room();
    let move: Animation | null = null;
    const follow = () => {
      if (move !== null) return;
      const from = width;
      width = box.offsetWidth;
      const roomChanged = around !== room();
      around = room();
      if (from === 0 || width === 0 || from === width || roomChanged || deckMotionOff()) return;
      move = deckAnimate(box, [{ width: `${from}px` }, { width: `${width}px` }], {
        duration: WIDTH_MS,
      });
      // What changed on the way is where it goes next.
      move.onfinish = () => {
        move = null;
        follow();
      };
    };
    const observer = new ResizeObserver(follow);
    observer.observe(box);
    if (box.parentElement) observer.observe(box.parentElement);
    return () => {
      observer.disconnect();
      move?.cancel();
    };
  }, [scope]);
  return ref;
}
