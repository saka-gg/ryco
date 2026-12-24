import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createSnoozeWokeSeenStore,
  recordSnoozeWokeSeen,
  sanitizeSnoozeWokeSeen,
} from "./snoozeWokeSeen.ts";

const kvStore = new Map<string, string>();
const store = createSnoozeWokeSeenStore({
  getItem: async (key) => kvStore.get(key) ?? null,
  setItem: async (key, value) => void kvStore.set(key, value),
});

const KEY = "ryco.snoozeWokeSeen";
const at = (hour: number) => new Date(Date.UTC(2026, 9, 30, hour)).toISOString();

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  kvStore.clear();
  store.reset();
});

describe("recordSnoozeWokeSeen", () => {
  it("only moves a thread's mark later", () => {
    const seen = recordSnoozeWokeSeen({}, "a", at(10));
    expect(seen).toEqual({ a: at(10) });
    expect(recordSnoozeWokeSeen(seen, "a", at(9))).toBe(seen);
    expect(recordSnoozeWokeSeen(seen, "a", at(10))).toBe(seen);
    expect(recordSnoozeWokeSeen(seen, "a", at(11))).toEqual({ a: at(11) });
    expect(recordSnoozeWokeSeen(seen, "b", "not a time")).toBe(seen);
  });

  it("keeps the latest wakes within its limit", () => {
    let seen = {};
    for (const [key, hour] of [
      ["a", 1],
      ["b", 3],
      ["c", 2],
    ] as const) {
      seen = recordSnoozeWokeSeen(seen, key, at(hour), 2);
    }
    expect(seen).toEqual({ b: at(3), c: at(2) });
  });

  it("drops saved entries that are not times", () => {
    expect(sanitizeSnoozeWokeSeen({ a: at(1), b: 4, c: "soon" })).toEqual({ a: at(1) });
    expect(sanitizeSnoozeWokeSeen(["a"])).toEqual({});
  });
});

describe("the saved marks", () => {
  it("persists a mark and reads it back", async () => {
    store.hydrate();
    await flush();
    store.mark("a", at(10));
    await flush();
    expect(JSON.parse(kvStore.get(KEY)!)).toEqual({ a: at(10) });

    store.reset();
    store.hydrate();
    await flush();
    expect(store.read()).toEqual({ a: at(10) });
  });

  it("keeps the saved marks when one is made before they are read", async () => {
    kvStore.set(KEY, JSON.stringify({ a: at(10) }));
    store.mark("b", at(11));
    expect(store.read()).toEqual({ b: at(11) });
    await flush();
    expect(store.read()).toEqual({ a: at(10), b: at(11) });
    expect(JSON.parse(kvStore.get(KEY)!)).toEqual({ a: at(10), b: at(11) });
  });
});
