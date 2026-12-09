import { describe, expect, it, vi } from "vite-plus/test";

// One component's worth of React: memo and effect slots that rerun when their dependencies
// change, enough to count what the provider does across renders.
const react = vi.hoisted(() => {
  let slots: Array<{ deps: ReadonlyArray<unknown>; value?: unknown }> = [];
  let cursor = 0;
  let effects: Array<() => void> = [];
  const changed = (index: number, deps: ReadonlyArray<unknown>) => {
    const previous = slots[index];
    return (
      previous === undefined ||
      deps.some((dep, position) => !Object.is(dep, previous.deps[position]))
    );
  };
  return {
    render(component: () => unknown) {
      cursor = 0;
      const result = component();
      const pending = effects;
      effects = [];
      for (const effect of pending) effect();
      return result;
    },
    reset() {
      slots = [];
    },
    useMemo<T>(factory: () => T, deps: ReadonlyArray<unknown>): T {
      const index = cursor++;
      if (changed(index, deps)) slots[index] = { deps, value: factory() };
      return slots[index]!.value as T;
    },
    useEffect(effect: () => void, deps: ReadonlyArray<unknown>) {
      const index = cursor++;
      if (!changed(index, deps)) return;
      slots[index] = { deps };
      effects.push(effect);
    },
  };
});
const store = vi.hoisted(() => ({
  preferences: {} as Record<string, unknown>,
  hydrated: false,
}));
const uniwind = vi.hoisted(() => ({ updates: 0 }));

vi.mock("react", () => ({
  createContext: () => ({ Provider: "Provider" }),
  use: () => null,
  useCallback: <T>(callback: T, deps: ReadonlyArray<unknown>) =>
    react.useMemo(() => callback, deps),
  useEffect: react.useEffect,
  useMemo: react.useMemo,
}));
vi.mock("react/jsx-runtime", () => ({ jsx: (_type: unknown, props: unknown) => props }));
vi.mock("react/jsx-dev-runtime", () => ({ jsxDEV: (_type: unknown, props: unknown) => props }));
vi.mock("uniwind", () => ({
  Uniwind: {
    currentTheme: "dark",
    updateCSSVariables: () => {
      uniwind.updates += 1;
    },
  },
}));
vi.mock("../../../state/preferencesStore", () => ({
  hydratePreferences: () => {},
  updatePreferences: () => {},
  useIsPreferencesHydrated: () => store.hydrated,
  usePreferences: () => store.preferences,
}));

import { AppearancePreferencesProvider } from "./AppearancePreferencesProvider";

function render() {
  return react.render(() => AppearancePreferencesProvider({ children: null })) as {
    readonly value: { readonly appearance: { readonly baseFontSize: number } };
  };
}

describe("AppearancePreferencesProvider", () => {
  it("re-applies the text scale only when the base font size changes", () => {
    react.reset();
    render();
    // Both themes get the scaled variables at launch.
    expect(uniwind.updates).toBe(2);

    // Hydration that keeps the default size, then a change to another preference. Measured
    // before: two updates for each (the effect followed the preferences object).
    store.hydrated = true;
    store.preferences = { hapticsEnabled: true };
    const hydrated = render();
    store.preferences = { hapticsEnabled: false, sidebarAutoSettleAfterDays: 3 };
    const unrelated = render();
    expect(uniwind.updates).toBe(2);
    // The consumers keep their context value: before, every preference change made a new one.
    expect(unrelated.value).toBe(hydrated.value);

    store.preferences = { baseFontSize: 18 };
    const larger = render();
    expect(uniwind.updates).toBe(4);
    expect(larger.value.appearance.baseFontSize).toBe(18);
  });
});
