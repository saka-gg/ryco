import { describe, expect, it } from "vite-plus/test";

import { createAppAttention } from "./attention";

function harness() {
  let nowMs = 0;
  let focused = true;
  let visibilityState: DocumentVisibilityState = "visible";
  const documentListeners = new Set<() => void>();
  const windowListeners = new Map<string, Set<() => void>>();
  let timer: { at: number; run: () => void } | null = null;
  const attention = createAppAttention({
    now: () => nowMs,
    unfocusedGraceMs: 5_000,
    inputIdleMs: 120_000,
    documentTarget: {
      get visibilityState() {
        return visibilityState;
      },
      hasFocus: () => focused,
      addEventListener: (_type, listener) => void documentListeners.add(listener),
      removeEventListener: (_type, listener) => void documentListeners.delete(listener),
    },
    windowTarget: {
      addEventListener: (type, listener) => {
        const set = windowListeners.get(type) ?? new Set();
        set.add(listener);
        windowListeners.set(type, set);
      },
      removeEventListener: (type, listener) => void windowListeners.get(type)?.delete(listener),
      setTimeout: (run, delayMs) => {
        timer = { at: nowMs + delayMs, run };
        return timer;
      },
      clearTimeout: (id) => {
        if (timer === id) timer = null;
      },
    },
  });
  const emit = (type: string) => {
    for (const listener of [...(windowListeners.get(type) ?? [])]) listener();
  };
  return {
    attention,
    advance: (ms: number) => {
      const end = nowMs + ms;
      while (timer && timer.at <= end) {
        const due = timer;
        timer = null;
        nowMs = due.at;
        due.run();
      }
      nowMs = end;
    },
    input: () => emit("pointermove"),
    setFocused: (next: boolean) => {
      focused = next;
      emit(next ? "focus" : "blur");
    },
    setVisibility: (next: DocumentVisibilityState) => {
      visibilityState = next;
      for (const listener of [...documentListeners]) listener();
    },
    listenerCount: () =>
      documentListeners.size +
      [...windowListeners.values()].reduce((sum, set) => sum + set.size, 0),
    hasTimer: () => timer !== null,
  };
}

describe("app attention", () => {
  it("goes away a short grace after the window loses focus and returns on focus", () => {
    const h = harness();
    const changes: boolean[] = [];
    h.attention.subscribe((attentive) => changes.push(attentive));

    h.setFocused(false);
    h.advance(4_000);
    expect(h.attention.isAttentive()).toBe(true);
    h.advance(1_500);
    expect(h.attention.isAttentive()).toBe(false);
    // Hovering an unfocused window does not bring it back.
    h.input();
    expect(h.attention.isAttentive()).toBe(false);
    h.setFocused(true);
    expect(changes).toEqual([false, true]);
  });

  it("ignores a quick switch away and back", () => {
    const h = harness();
    const changes: boolean[] = [];
    h.attention.subscribe((attentive) => changes.push(attentive));
    h.setFocused(false);
    h.advance(2_000);
    h.setFocused(true);
    h.advance(10_000);
    expect(changes).toEqual([]);
  });

  it("goes away when a focused window is left untouched, and returns on input", () => {
    const h = harness();
    const changes: boolean[] = [];
    h.attention.subscribe((attentive) => changes.push(attentive));

    h.advance(100_000);
    h.input();
    h.advance(100_000);
    expect(h.attention.isAttentive()).toBe(true);
    h.advance(30_000);
    expect(h.attention.isAttentive()).toBe(false);
    // Nothing is left to wake up for while away.
    expect(h.hasTimer()).toBe(false);
    h.input();
    expect(changes).toEqual([false, true]);
  });

  it("is away at once while the page is hidden", () => {
    const h = harness();
    h.attention.subscribe(() => undefined);
    h.setVisibility("hidden");
    expect(h.attention.isAttentive()).toBe(false);
    // Away long enough for the input timeout to have passed meanwhile.
    h.advance(300_000);
    h.setVisibility("visible");
    expect(h.attention.isAttentive()).toBe(true);
  });

  it("listens only while subscribed", () => {
    const h = harness();
    expect(h.listenerCount()).toBe(0);
    const release = h.attention.subscribe(() => undefined);
    expect(h.listenerCount()).toBeGreaterThan(0);
    release();
    expect(h.listenerCount()).toBe(0);
    expect(h.hasTimer()).toBe(false);
  });
});
