/**
 * Whether someone is plausibly looking at the app.
 *
 * `document.visibilityState` alone is too coarse for a desktop window: it stays "visible" while
 * the window sits unfocused behind (or beside) other apps, and while nobody is at the machine. An
 * agent can work for hours in that state, and every looping animation then costs a main-thread
 * style pass and a GPU frame at the display's refresh rate for nobody.
 *
 * The app is "away" when the page is hidden, when its window has been unfocused for a short
 * grace, or when it is focused but has seen no input for a while. Any input, focus or return to
 * visibility makes it attentive again at once.
 */

/** A quick switch to another window and back should not freeze anything. */
export const ATTENTION_UNFOCUSED_GRACE_MS = 5_000;
/** Reading without touching anything is common; only a clearly unattended window counts. */
export const ATTENTION_INPUT_IDLE_MS = 120_000;

const INPUT_EVENTS = ["pointerdown", "pointermove", "keydown", "wheel", "touchstart"] as const;

interface AttentionDocument {
  readonly visibilityState: DocumentVisibilityState;
  hasFocus(): boolean;
  addEventListener(type: "visibilitychange", listener: () => void): void;
  removeEventListener(type: "visibilitychange", listener: () => void): void;
}

interface AttentionWindow {
  addEventListener(type: string, listener: () => void, options?: AddEventListenerOptions): void;
  removeEventListener(type: string, listener: () => void, options?: EventListenerOptions): void;
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(id: unknown): void;
}

export interface AppAttention {
  /** False while the app is away (hidden, unfocused past the grace, or untouched for long). */
  isAttentive(): boolean;
  /** Calls `listener` on each change. Listening starts with the first subscriber. */
  subscribe(listener: (attentive: boolean) => void): () => void;
}

export interface AppAttentionOptions {
  documentTarget?: AttentionDocument | null | undefined;
  windowTarget?: AttentionWindow | null | undefined;
  now?: (() => number) | undefined;
  unfocusedGraceMs?: number | undefined;
  inputIdleMs?: number | undefined;
}

export function createAppAttention({
  documentTarget = typeof document === "undefined" ? null : document,
  windowTarget = typeof window === "undefined" ? null : (window as AttentionWindow),
  now = () => performance.now(),
  unfocusedGraceMs = ATTENTION_UNFOCUSED_GRACE_MS,
  inputIdleMs = ATTENTION_INPUT_IDLE_MS,
}: AppAttentionOptions = {}): AppAttention {
  const listeners = new Set<(attentive: boolean) => void>();
  let attentive = true;
  let lastInputAt = 0;
  let unfocusedSince: number | null = null;
  let timer: unknown = null;
  let listening = false;

  const clearTimer = () => {
    if (timer === null) return;
    windowTarget?.clearTimeout(timer);
    timer = null;
  };

  /** Recomputes the state and arms one timer for the next moment it can change by itself. */
  const evaluate = () => {
    if (!documentTarget || !windowTarget) return;
    clearTimer();
    const at = now();
    let next: boolean;
    let recheckInMs: number | null = null;
    // `hasFocus` stays true while an embedded frame of this page holds the focus, which a bare
    // `blur` event would misread as the window losing it.
    if (!documentTarget.hasFocus()) unfocusedSince ??= at;
    else unfocusedSince = null;
    if (documentTarget.visibilityState === "hidden") {
      next = false;
    } else if (unfocusedSince !== null) {
      const remaining = unfocusedGraceMs - (at - unfocusedSince);
      next = remaining > 0;
      if (next) recheckInMs = remaining;
    } else {
      const remaining = inputIdleMs - (at - lastInputAt);
      next = remaining > 0;
      if (next) recheckInMs = remaining;
    }
    if (recheckInMs !== null) {
      timer = windowTarget.setTimeout(
        () => {
          timer = null;
          evaluate();
        },
        Math.max(1, Math.ceil(recheckInMs)),
      );
    }
    if (next === attentive) return;
    attentive = next;
    for (const listener of [...listeners]) listener(next);
  };

  const onInput = () => {
    lastInputAt = now();
    // While attentive the pending timer re-reads `lastInputAt`, so a pointer move costs one
    // assignment. Input over an unfocused window (hovering it) does not bring it back: only
    // focus does, or the animations would start and stop under a passing pointer.
    if (!attentive && unfocusedSince === null) evaluate();
  };
  const onFocus = () => {
    lastInputAt = now();
    evaluate();
  };
  // Coming back to a hidden page is looking at it, as focus is.
  const onVisibility = () => {
    if (documentTarget?.visibilityState !== "hidden") lastInputAt = now();
    evaluate();
  };

  const start = () => {
    if (listening || !documentTarget || !windowTarget) return;
    listening = true;
    lastInputAt = now();
    unfocusedSince = null;
    documentTarget.addEventListener("visibilitychange", onVisibility);
    windowTarget.addEventListener("focus", onFocus);
    windowTarget.addEventListener("blur", evaluate);
    for (const type of INPUT_EVENTS) {
      windowTarget.addEventListener(type, onInput, { capture: true, passive: true });
    }
    evaluate();
  };

  const stop = () => {
    if (!listening || !documentTarget || !windowTarget) return;
    listening = false;
    clearTimer();
    documentTarget.removeEventListener("visibilitychange", onVisibility);
    windowTarget.removeEventListener("focus", onFocus);
    windowTarget.removeEventListener("blur", evaluate);
    for (const type of INPUT_EVENTS) {
      windowTarget.removeEventListener(type, onInput, { capture: true });
    }
    attentive = true;
  };

  return {
    isAttentive: () => attentive,
    subscribe: (listener) => {
      listeners.add(listener);
      start();
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
      };
    },
  };
}

/** The web app's one attention signal. */
export const appAttention = createAppAttention();
