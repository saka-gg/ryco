// FILE: useSmoothStreamedText.ts
// Purpose: Reveal streamed assistant text at a steady, adaptive cadence so tokens appear
//          fluidly instead of in the network clumps that land in the store.
// Layer: Web UI streaming primitive
// Exports: useSmoothStreamedText, TextReveal, revealBoundary, revealWordBoundary,
//          stepSmoothReveal, claimRevealEmit, createSmoothRevealState, MIN_EMIT_INTERVAL_MS
// Why: Provider deltas reach the store in bursts, so rendering each clump verbatim reads
//      as choppy. This hook drains the already-delivered buffer on requestAnimationFrame
//      at a velocity that adapts to the backlog, low-pass-smooths that velocity so there
//      are no jarring speed jumps, and sleeps between bursts once it catches up. It feeds
//      the text ChatMarkdown already throttles, so markdown re-parse stays coalesced:
//      this hook governs *cadence*, not parse cost.
//      The reveal position advances every frame, but React commits are quantized to
//      MIN_EMIT_INTERVAL_MS: a commit per frame (up to 120 a second on a 120 Hz display,
//      each re-rendering the growing message) is the main CPU cost of a streaming message,
//      while ~25 multi-character steps a second read the same.

import { useCallback, useEffect, useRef, useState } from "react";

import { useAppAttentive } from "./useAppAttentive";
import { useMediaQuery } from "./useMediaQuery";

// Drain the current backlog over this window. Kept above the network flush interval so a
// small backlog cushion always remains and the reveal tracks inflow without running dry.
const DRAIN_WINDOW_SECONDS = 0.16;
// Hard ceiling so a single huge flush (e.g. a pasted code block) reveals fast but bounded
// rather than snapping in all at once.
const MAX_CHARS_PER_SECOND = 2000;
// Low-pass factor: the share of the gap to the target velocity the live velocity closes
// per 60 Hz frame. Smaller is smoother but laggier; 0.15 ≈ a ~100ms time constant.
const VELOCITY_LERP = 0.15;
const VELOCITY_LERP_REFERENCE_HZ = 60;
// The same smoothing as a per-second rate, scaled by each frame's elapsed time. Applied per
// frame instead, faster displays smooth harder: above ~150 Hz the reveal stops overshooting
// and creeps toward the end, holding the last character of a burst back for up to a second.
const VELOCITY_DECAY_PER_SECOND = -Math.log(1 - VELOCITY_LERP) * VELOCITY_LERP_REFERENCE_HZ;
// Clamp per-frame delta so returning from a backgrounded tab (rAF paused) does not dump
// the whole backlog in a single frame.
const MAX_FRAME_SECONDS = 0.05;
// A remainder below this many characters snaps onto the target. Far below one visible
// character, so the reveal cadence is unchanged, but it lets the loop settle and sleep.
const SETTLE_REMAINDER_CHARS = 0.001;
// Minimum spacing between React commits (25 a second). The reveal float still advances every
// frame at the smoothed velocity; this only batches how often the grown prefix is committed.
export const MIN_EMIT_INTERVAL_MS = 40;
/** How long a revealed word takes to fade in (`.md-word` in index.css). */
export const WORD_FADE_MS = 420;
/** A word longer than this is cut rather than held back until it is complete. */
const MAX_HELD_WORD_CHARS = 40;

/**
 * Makes a reveal outlive the component that shows it, and the stream that feeds it: a
 * transcript message reveals by whole words, finishes the words that arrived with its last
 * update, and picks up where it was when its row mounts again.
 */
export interface TextReveal {
  /** Characters to show at mount; at or past `textLength`, the text is not revealed. */
  readonly openAt: (textLength: number) => number;
  /** The reveal reached `count` characters. */
  readonly onShown: (count: number) => void;
  /** Everything is shown and its fade is over. */
  readonly onDone: () => void;
}

/**
 * Mutable reveal state, owned by the hook through a ref. The stepper mutates it in place
 * so the rAF loop allocates nothing per frame.
 */
export interface SmoothRevealState {
  /** Revealed character count, accumulated as a float across frames. */
  shown: number;
  /** Smoothed reveal velocity in characters per second. */
  velocity: number;
  /** Timestamp (ms) of the previous frame; 0 marks the start of a fresh burst. */
  lastFrameAt: number;
  /** Timestamp (ms) of the last commit; 0 lets the next one through at once. */
  lastEmitAt: number;
}

export function createSmoothRevealState(shown: number): SmoothRevealState {
  return { shown, velocity: 0, lastFrameAt: 0, lastEmitAt: 0 };
}

/**
 * Advances the reveal by one animation frame toward `targetLength`, mutating `state`.
 *
 * Returns true while a backlog remains and another frame is needed. Once caught up it
 * resets the velocity and frame clock and returns false, so the loop sleeps until the
 * next flush wakes it.
 */
export function stepSmoothReveal(
  state: SmoothRevealState,
  nowMs: number,
  targetLength: number,
  maxCharsPerSecond: number = MAX_CHARS_PER_SECOND,
): boolean {
  const previous = state.lastFrameAt;
  const dt = previous ? Math.min((nowMs - previous) / 1000, MAX_FRAME_SECONDS) : 0;
  state.lastFrameAt = nowMs;

  if (state.shown > targetLength) {
    state.shown = targetLength;
  }

  const backlog = targetLength - state.shown;
  if (backlog > 0) {
    const targetVelocity = Math.min(maxCharsPerSecond, backlog / DRAIN_WINDOW_SECONDS);
    const blend = 1 - Math.exp(-VELOCITY_DECAY_PER_SECOND * dt);
    state.velocity += (targetVelocity - state.velocity) * blend;
    const next = Math.min(targetLength, state.shown + state.velocity * dt);
    // The reveal normally overshoots and clamps onto the target. A tail that approaches it
    // without reaching it would never get there: the step shrinks below float precision,
    // the last character stays hidden and rAF runs every frame. Settle a sub-character
    // remainder, or a step that no longer moves the float, onto the target.
    const stalled = dt > 0 && next === state.shown;
    state.shown = stalled || targetLength - next < SETTLE_REMAINDER_CHARS ? targetLength : next;
  }

  if (targetLength - state.shown > 0) {
    return true;
  }
  state.velocity = 0;
  state.lastFrameAt = 0;
  return false;
}

/**
 * Whether this frame commits `nextCount` revealed characters, recording the commit in `state`.
 *
 * A commit is due only when the count advanced past `emittedCount` and either
 * {@link MIN_EMIT_INTERVAL_MS} passed since the last one, the reveal caught up with
 * `targetLength` (the last characters of a burst are never held back), or nothing has been
 * committed yet.
 */
export function claimRevealEmit(
  state: SmoothRevealState,
  nowMs: number,
  nextCount: number,
  emittedCount: number,
  targetLength: number,
): boolean {
  if (nextCount === emittedCount) {
    return false;
  }
  const due =
    nextCount >= targetLength ||
    state.lastEmitAt === 0 ||
    nowMs - state.lastEmitAt >= MIN_EMIT_INTERVAL_MS;
  if (due) {
    state.lastEmitAt = nowMs;
  }
  return due;
}

/**
 * Pulls a reveal position back off the seam of a surrogate pair.
 *
 * Astral characters (emoji, many CJK extensions) occupy two UTF-16 units, and
 * slicing between them renders U+FFFD. The reveal can sit on one position for
 * several frames when the backlog is small, so the broken glyph would be
 * visible rather than instantaneous.
 *
 * This deliberately stops at code points rather than grapheme clusters:
 * splitting a ZWJ sequence briefly shows a valid, complete emoji, whereas
 * segmenting the whole string every frame would be O(n) on a hot path.
 */
export function revealBoundary(text: string, count: number): number {
  if (count <= 0 || count >= text.length) {
    return count;
  }
  const previous = text.charCodeAt(count - 1);
  const isHighSurrogate = previous >= 0xd800 && previous <= 0xdbff;
  return isHighSurrogate ? count - 1 : count;
}

const isSpace = (char: number) => char <= 32;

/**
 * Pulls a reveal position back to where cutting the Markdown shows finished words: never
 * inside a word, a code span, bold text or a link whose end already arrived, nor after a list
 * marker or partway through a table row. Each of those would show as something else first and
 * then change shape, which replays the fade of its words.
 */
export function revealWordBoundary(text: string, count: number): number {
  if (count <= 0 || count >= text.length) return count;
  let end = count;
  while (end > 0 && !isSpace(text.charCodeAt(end))) {
    end -= 1;
    if (count - end > MAX_HELD_WORD_CHARS) return revealBoundary(text, count);
  }
  const lineStart = text.lastIndexOf("\n", end - 1) + 1;
  if (text.charCodeAt(lineStart) === 124 /* | */) return tableBoundary(text, lineStart, end);
  if (/^\s*(?:[-*+=#>]+|\d+[.)])?\s*$/u.test(text.slice(lineStart, end))) {
    return Math.max(0, lineStart - 1);
  }
  return openInlineStart(text, lineStart, end) ?? end;
}

/** A table shows from its first two lines on, a whole row at a time. */
function tableBoundary(text: string, lineStart: number, end: number): number {
  let start = lineStart;
  let line = 0;
  while (start > 0) {
    const previous = text.lastIndexOf("\n", start - 2) + 1;
    if (text.charCodeAt(previous) !== 124) break;
    start = previous;
    line += 1;
  }
  const complete = text.charCodeAt(end) === 10;
  if (line === 0 || (line === 1 && !complete)) return Math.max(0, start - 1);
  return complete ? end : lineStart - 1;
}

/** Start of the inline markup that opens before `end` and closes after it, on the same line. */
function openInlineStart(text: string, lineStart: number, end: number): number | null {
  const newline = text.indexOf("\n", lineStart);
  const line = text.slice(lineStart, newline === -1 ? text.length : newline);
  for (const match of line.matchAll(/`[^`]+`|\*\*.+?\*\*|\[[^\]]*\]\([^)]*\)/gu)) {
    const start = lineStart + match.index;
    if (start >= end) return null;
    if (start + match[0].length > end) return start;
  }
  return null;
}

/**
 * Smoothly reveal `text` while `isStreaming` is true.
 *
 * - Returns `text` unchanged when not streaming or under prefers-reduced-motion, so
 *   completed messages and reduced-motion users see the exact text with zero animation.
 * - Snaps to the full text the instant streaming ends (no trailing typewriter once the
 *   agent is done), and whenever the text changes in a non-append way (e.g. a rewrite).
 *   With `reveal`, a stream's last words are revealed as well, without the speed limit, and
 *   `revealing` stays true until they have faded in.
 * - Text already present on mount is shown immediately; only newly-arriving deltas animate.
 *   With `reveal`, the reveal says how much of it is new.
 */
export function useSmoothStreamedText(
  text: string,
  isStreaming: boolean,
  reveal?: TextReveal | undefined,
): { readonly text: string; readonly revealing: boolean } {
  const reduceMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  // Nobody watches the reveal while the app is away, and it costs a frame loop per message.
  const attentive = useAppAttentive();
  const enabled = !reduceMotion && attentive;

  const [openedAt] = useState(() =>
    reveal && enabled ? Math.min(text.length, reveal.openAt(text.length)) : text.length,
  );
  const [revealed, setRevealed] = useState(() => text.slice(0, openedAt));
  // A reveal with words left to show or fade; it can outlast the stream (`reveal` only).
  const [unfinished, setUnfinished] = useState(openedAt < text.length);
  if (reveal && isStreaming && !unfinished) setUnfinished(true);
  const revealing = enabled && (isStreaming || (reveal !== undefined && unfinished));

  // Latest inputs, mirrored post-commit so the rAF loop always reads the current values
  // without re-subscribing the animation effect on every delta.
  const targetRef = useRef(text);
  const streamingRef = useRef(isStreaming);
  const callbacksRef = useRef(reveal);
  const stateRef = useRef(createSmoothRevealState(openedAt));
  // Character count last pushed to React state: guards against redundant setState when the
  // floored count has not advanced, and is what the commit gate compares against.
  const emittedRef = useRef(openedAt);
  const rafRef = useRef<number | null>(null);
  const doneTimerRef = useRef<number | null>(null);
  const tickRef = useRef<(now: number) => void>(() => undefined);

  const cancelFrame = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (doneTimerRef.current !== null) {
      window.clearTimeout(doneTimerRef.current);
      doneTimerRef.current = null;
    }
  }, []);

  const scheduleFrame = useCallback(() => {
    if (rafRef.current !== null) {
      return;
    }
    rafRef.current = requestAnimationFrame((now) => {
      rafRef.current = null;
      tickRef.current(now);
    });
  }, []);

  /** Ends the reveal once the last words have faded in. */
  const finishAfterFade = useCallback(() => {
    if (callbacksRef.current === undefined || doneTimerRef.current !== null) return;
    doneTimerRef.current = window.setTimeout(() => {
      doneTimerRef.current = null;
      setUnfinished(false);
      callbacksRef.current?.onDone();
    }, WORD_FADE_MS);
  }, []);

  // Installed in an effect rather than during render; the tick reads everything
  // through refs, so a mount-time install stays permanently fresh.
  useEffect(() => {
    tickRef.current = (now: number) => {
      const target = targetRef.current;
      const byWords = callbacksRef.current !== undefined;
      const state = stateRef.current;
      const pending = stepSmoothReveal(
        state,
        now,
        target.length,
        streamingRef.current ? MAX_CHARS_PER_SECOND : Number.POSITIVE_INFINITY,
      );

      const count = Math.floor(state.shown);
      const nextCount = byWords
        ? Math.max(emittedRef.current, revealWordBoundary(target, count))
        : revealBoundary(target, count);
      if (claimRevealEmit(state, now, nextCount, emittedRef.current, target.length)) {
        emittedRef.current = nextCount;
        setRevealed(nextCount >= target.length ? target : target.slice(0, nextCount));
        callbacksRef.current?.onShown(nextCount);
      }

      // Sleep once caught up; the text-update effect wakes the loop on the next flush.
      if (pending) {
        scheduleFrame();
      } else if (!streamingRef.current) {
        finishAfterFade();
      }
    };
  }, [finishAfterFade, scheduleFrame]);

  useEffect(() => {
    const previousTarget = targetRef.current;
    const isAppendOnly = text.length >= previousTarget.length && text.startsWith(previousTarget);
    targetRef.current = text;
    streamingRef.current = isStreaming;
    callbacksRef.current = reveal;

    if (!revealing || !isAppendOnly) {
      cancelFrame();
      stateRef.current = createSmoothRevealState(text.length);
      emittedRef.current = text.length;
      setRevealed(text);
      if (reveal && !isStreaming) {
        setUnfinished(false);
        reveal.onDone();
      }
      return;
    }

    if (text.length > stateRef.current.shown) {
      if (doneTimerRef.current !== null) {
        window.clearTimeout(doneTimerRef.current);
        doneTimerRef.current = null;
      }
      scheduleFrame();
    } else if (!isStreaming) {
      finishAfterFade();
    }
  }, [cancelFrame, finishAfterFade, isStreaming, reveal, revealing, scheduleFrame, text]);

  useEffect(() => cancelFrame, [cancelFrame]);

  return { text: revealing ? revealed : text, revealing: reveal !== undefined && revealing };
}
