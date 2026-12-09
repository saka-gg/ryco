import { describe, expect, it, vi } from "vite-plus/test";

// One component's worth of React: state slots, effects that run after the render whose
// dependencies changed, and the context `use` reads.
const react = vi.hoisted(() => {
  let slots: unknown[] = [];
  let cursor = 0;
  let context: unknown = null;
  let effects: Array<() => void> = [];
  let rerender = () => {};
  return {
    setContext(value: unknown) {
      context = value;
    },
    render<T>(hook: () => T): { readonly current: () => T } {
      let result: T;
      rerender = () => {
        cursor = 0;
        result = hook();
        const pending = effects;
        effects = [];
        for (const effect of pending) effect();
      };
      slots = [];
      rerender();
      return { current: () => result };
    },
    use: () => context,
    useState<T>(initial: () => T) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial();
      return [
        slots[index] as T,
        (next: T) => {
          if (Object.is(slots[index], next)) return;
          slots[index] = next;
          rerender();
        },
      ] as const;
    },
    useEffect(effect: () => void | (() => void), deps: ReadonlyArray<unknown>) {
      const index = cursor++;
      const previous = slots[index] as { deps: ReadonlyArray<unknown> } | undefined;
      if (previous && deps.every((dep, position) => Object.is(dep, previous.deps[position]))) {
        return;
      }
      slots[index] = { deps };
      effects.push(() => void effect());
    },
  };
});

vi.mock("react", () => ({ use: react.use, useState: react.useState, useEffect: react.useEffect }));
vi.mock("@react-navigation/native", () => ({ NavigationContext: {} }));

import { useScreenFocused } from "./useScreenFocused";

function screen(initiallyFocused: boolean) {
  let focused = initiallyFocused;
  const listeners = new Map<string, Set<() => void>>();
  return {
    isFocused: () => focused,
    addListener(event: string, listener: () => void) {
      const set = listeners.get(event) ?? new Set();
      set.add(listener);
      listeners.set(event, set);
      return () => set.delete(listener);
    },
    emit(event: "focus" | "blur") {
      focused = event === "focus";
      for (const listener of listeners.get(event) ?? []) listener();
    },
  };
}

describe("useScreenFocused", () => {
  it("is true outside a screen", () => {
    react.setContext(null);
    expect(react.render(useScreenFocused).current()).toBe(true);
  });

  it("follows the screen's focus and blur", () => {
    const navigation = screen(true);
    react.setContext(navigation);
    const focused = react.render(useScreenFocused);
    expect(focused.current()).toBe(true);
    navigation.emit("blur");
    expect(focused.current()).toBe(false);
    navigation.emit("focus");
    expect(focused.current()).toBe(true);
  });

  it("starts unfocused on a screen that is covered", () => {
    react.setContext(screen(false));
    expect(react.render(useScreenFocused).current()).toBe(false);
  });
});
