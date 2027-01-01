// FILE: useEasedWidth.ts
// Purpose: A box as wide as its content that eases to its new width when the content changes.
// Layer: Composer
// Exports: useEasedWidth

import { useLayoutEffect, useRef } from "react";

import { deckAnimate, deckMotionOff } from "./deckMotion";

const WIDTH_MS = 380;

/**
 * A ref for the box. A width that follows the room around it is taken over at once, and so is the
 * width of another `scope`: that is different content, not content that changed. The room is what
 * the parent and the boxes beside it leave.
 */
export function useEasedWidth(scope: string) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = ref.current;
    const parent = box?.parentElement ?? null;
    if (box === null || parent === null || typeof ResizeObserver === "undefined") return;
    const beside = [...parent.children].filter((child) => child !== box);
    const room = () => beside.reduce((left, child) => left - child.clientWidth, parent.clientWidth);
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
      box.dataset.moving = "";
      move = deckAnimate(box, [{ width: `${from}px` }, { width: `${width}px` }], {
        duration: WIDTH_MS,
      });
      // What changed on the way is where it goes next.
      move.onfinish = () => {
        move = null;
        delete box.dataset.moving;
        follow();
      };
    };
    const observer = new ResizeObserver(follow);
    for (const element of [box, parent, ...beside]) observer.observe(element);
    return () => {
      observer.disconnect();
      move?.cancel();
      delete box.dataset.moving;
    };
  }, [scope]);
  return ref;
}
