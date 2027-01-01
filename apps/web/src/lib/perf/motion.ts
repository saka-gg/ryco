import type { CSSProperties } from "react";

import type { AppAttention } from "./attention";

export const PREFERS_REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";
export const DEFAULT_INACTIVE_PANEL_CONTAIN_INTRINSIC_SIZE = "1px 100vh";
export const DOCUMENT_MOTION_PAUSED_ATTRIBUTE = "data-ryco-motion-paused";

interface MotionAnimation {
  readonly playState: AnimationPlayState;
  readonly effect: { getTiming(): { iterations?: number | undefined } } | null;
  pause(): void;
  play(): void;
}

interface MotionAttentionDocument {
  readonly documentElement: Pick<HTMLElement, "toggleAttribute">;
  getAnimations(): readonly MotionAnimation[];
  addEventListener(type: "animationstart", listener: () => void, options?: boolean): void;
  removeEventListener(type: "animationstart", listener: () => void, options?: boolean): void;
}

function isRunningLoop(animation: MotionAnimation): boolean {
  if (animation.playState !== "running") return false;
  try {
    return animation.effect?.getTiming().iterations === Number.POSITIVE_INFINITY;
  } catch {
    return false;
  }
}

/**
 * Stops every looping animation while nobody is looking at the app (`lib/perf/attention.ts`) and
 * resumes them when someone is.
 *
 * A running loop is never free: one that cannot run on the compositor (an SVG spinner, a
 * gradient shimmer) costs a style pass per display frame on the main thread, and even a
 * compositor-only one keeps the GPU process drawing at the refresh rate. Measured on a 120 Hz
 * display with one working thread open: about 26% of a core in the renderer and 20% in the GPU
 * process, against about 1% each once the loops stop.
 *
 * Loops are found through the Web Animations API rather than a list of class names, so a new
 * spinner is covered without anyone remembering this file. Only infinite animations are paused:
 * a one-shot entrance must still finish, or content that arrives meanwhile would stay at its
 * first, usually transparent, keyframe. The root attribute stays for styles that want to know.
 */
export function syncDocumentMotionAttention(
  attention: Pick<AppAttention, "isAttentive" | "subscribe">,
  documentTarget: MotionAttentionDocument = document,
): () => void {
  const paused = new Set<MotionAnimation>();
  let away = false;

  const pauseRunningLoops = () => {
    for (const animation of documentTarget.getAnimations()) {
      if (!isRunningLoop(animation)) continue;
      animation.pause();
      paused.add(animation);
    }
  };
  const sync = (attentive: boolean) => {
    if (away === !attentive) return;
    away = !attentive;
    documentTarget.documentElement.toggleAttribute(DOCUMENT_MOTION_PAUSED_ATTRIBUTE, away);
    if (away) {
      pauseRunningLoops();
      // Loops that start while away (a thread begins working) are caught as they start.
      documentTarget.addEventListener("animationstart", pauseRunningLoops, true);
      return;
    }
    documentTarget.removeEventListener("animationstart", pauseRunningLoops, true);
    for (const animation of paused) {
      // Still paused by us: an animation whose element left the page is idle or finished.
      if (animation.playState === "paused") animation.play();
    }
    paused.clear();
  };

  const unsubscribe = attention.subscribe(sync);
  sync(attention.isAttentive());
  return () => {
    unsubscribe();
    sync(true);
  };
}

/**
 * A house motion duration in milliseconds. Appearance preferences and reduced
 * motion rewrite the tokens to zero, so a zero result means "do not animate".
 */
export function readMotionDurationMs(
  token: `--app-motion-duration-${string}`,
  fallbackMs: number,
): number {
  if (typeof document === "undefined") return 0;
  const raw = getComputedStyle(document.documentElement).getPropertyValue(token).trim();
  const value = Number.parseFloat(raw);
  if (!Number.isFinite(value)) return fallbackMs;
  return raw.endsWith("ms") ? value : value * 1000;
}

export type InactivePanelContentVisibilityStyle = CSSProperties & {
  contentVisibility: "hidden";
  containIntrinsicSize: string;
};

export function shouldEnableAutoAnimate(input: {
  prefersReducedMotion: boolean;
  withinThreshold: boolean;
}): boolean {
  return input.withinThreshold && !input.prefersReducedMotion;
}

export function resolveInactivePanelContentVisibilityStyle(input: {
  active: boolean;
  containIntrinsicSize?: string | undefined;
}): InactivePanelContentVisibilityStyle | undefined {
  if (input.active) {
    return undefined;
  }

  return {
    contentVisibility: "hidden",
    containIntrinsicSize:
      input.containIntrinsicSize ?? DEFAULT_INACTIVE_PANEL_CONTAIN_INTRINSIC_SIZE,
  };
}

/** For a surface as large as the chat: one that starts at full speed looks like a jump. */
export const LARGE_SURFACE_EASING = "cubic-bezier(0.35, 0, 0.1, 1)";
