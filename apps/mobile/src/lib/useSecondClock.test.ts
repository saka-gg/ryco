import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const hoisted = vi.hoisted(() => ({
  focused: true,
  subscribed: [] as unknown[],
  clock: { subscribe: () => () => undefined, read: () => 42_000 },
}));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  useSyncExternalStore: <T>(subscribe: unknown, read: () => T) => {
    hoisted.subscribed.push(subscribe);
    return read();
  },
}));
vi.mock("./secondClock", () => ({ secondClock: hoisted.clock }));
vi.mock("../navigation/useScreenFocused", () => ({ useScreenFocused: () => hoisted.focused }));

const { useSecondClock } = await import("./useSecondClock");

describe("useSecondClock", () => {
  beforeEach(() => {
    hoisted.focused = true;
    hoisted.subscribed = [];
  });

  it("ticks a live label on a focused screen", () => {
    expect(useSecondClock(true)).toBe(42_000);
    expect(hoisted.subscribed).toEqual([hoisted.clock.subscribe]);
  });

  it("does not tick a label on a covered screen, but still reads the time", () => {
    // Covered screens' labels used to re-render every second behind the screen on top.
    hoisted.focused = false;
    expect(useSecondClock(true)).toBe(42_000);
    expect(hoisted.subscribed).toHaveLength(1);
    expect(hoisted.subscribed[0]).not.toBe(hoisted.clock.subscribe);
  });

  it("reads 0 and does not tick while not counting", () => {
    expect(useSecondClock(false)).toBe(0);
    expect(hoisted.subscribed[0]).not.toBe(hoisted.clock.subscribe);
  });
});
