import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createPreferencesStore } from "./preferences.ts";

function memoryKV(stored?: string) {
  const values = new Map(stored === undefined ? [] : [["ryco.preferences", stored]]);
  return {
    values,
    getItem: async (key: string) => values.get(key) ?? null,
    setItem: vi.fn(async (key: string, value: string) => void values.set(key, value)),
    removeItem: async (key: string) => void values.delete(key),
  };
}

async function load(stored?: string) {
  const kv = memoryKV(stored);
  const store = createPreferencesStore(kv);
  await store.whenPreferencesHydrated();
  return { kv, store, read: store.getPreferencesSnapshot };
}

// The behavior they share with the Expo app is tested there (`preferencesStore.test.ts`).
describe("this device's preferences", () => {
  it("start empty, which is every default, and write nothing by loading", async () => {
    const { kv, read } = await load();
    expect(read()).toEqual({});
    expect(kv.setItem).not.toHaveBeenCalled();
  });

  it("are asked to be stored before the change returns, and read back", async () => {
    const { kv, store } = await load();
    const chosen = {
      projectGroupingEnabled: false,
      sidebarAutoSettleAfterDays: null,
      chatsFilter: "by-project",
    } as const;
    store.updatePreferences(chosen);
    expect(kv.setItem).toHaveBeenCalledExactlyOnceWith("ryco.preferences", JSON.stringify(chosen));
    expect((await load(kv.values.get("ryco.preferences"))).read()).toEqual(chosen);
  });

  it("read what the Expo app stored, and keep all of it when one changes", async () => {
    const expo = {
      favorites: [{ provider: "codex", model: "gpt-5" }],
      baseFontSize: 17,
      terminalFontSize: null,
      collapsedProjectGroups: ["github.com/ryco/ryco"],
      projectGroupingEnabled: false,
      sidebarAutoSettleAfterDays: 14,
      rememberThreadContent: true,
      mutedAlertKinds: [],
      readAloudRate: 1.25,
      language: "de",
    };
    const { kv, read, store } = await load(JSON.stringify(expo));
    expect(read()).toEqual(expo);
    store.updatePreferences({ chatsFilter: "done" });
    expect(JSON.parse(kv.values.get("ryco.preferences")!)).toEqual({
      ...expo,
      chatsFilter: "done",
    });
  });

  it("leave the default for a value of another kind, and keep the rest", async () => {
    const { read } = await load(
      JSON.stringify({
        projectGroupingEnabled: "no",
        sidebarAutoSettleAfterDays: 2,
        chatsFilter: "starred",
        favorites: { 0: "x" },
        collapsedProjectGroups: ["kept", 1],
        baseFontSize: 18,
        fromANewerBuild: true,
      }),
    );
    expect(read()).toEqual({ collapsedProjectGroups: ["kept"], baseFontSize: 18 });
  });

  it.each(["", "{", "null", "[1]", '"text"', "7"])("are the defaults for %j", async (stored) => {
    expect((await load(stored)).read()).toEqual({});
  });
});

describe("preferences that cannot be read", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  async function unreadable(stored: string) {
    const kv = memoryKV(stored);
    let fails = true;
    const store = createPreferencesStore({
      ...kv,
      getItem: async (key) => {
        if (fails) throw new Error("It could not be read.");
        return await kv.getItem(key);
      },
    });
    await store.whenPreferencesHydrated();
    return { kv, store, answer: () => (fails = false), read: store.getPreferencesSnapshot };
  }

  it("count as the more private choice until they are read", async () => {
    const { answer, read, store } = await unreadable(
      JSON.stringify({ rememberThreadContent: true, sharingMode: false, baseFontSize: 18 }),
    );
    expect(store.arePreferencesUnreadable()).toBe(true);
    expect(read()).toEqual({ rememberThreadContent: false, sharingMode: true });
    expect(store.isThreadContentCacheEnabled()).toBe(false);
    // Unknown is not off: nothing that is kept may be removed for it.
    expect(store.isThreadContentTurnedOff()).toBe(false);
    answer();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(store.arePreferencesUnreadable()).toBe(false);
    expect(read()).toEqual({ rememberThreadContent: true, sharingMode: false, baseFontSize: 18 });
  });

  it("are the usual defaults once they are read and hold nothing", async () => {
    const { answer, read } = await unreadable("{}");
    answer();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(read()).toEqual({});
  });

  it("are not written over, and take in every change made meanwhile", async () => {
    const original = { baseFontSize: 18, language: "de" };
    const { answer, kv, read, store } = await unreadable(JSON.stringify(original));
    store.updatePreferences({ chatsFilter: "done" });
    store.updatePreferences({ baseFontSize: 20 });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(kv.setItem).not.toHaveBeenCalled();
    expect(read()).toMatchObject({ chatsFilter: "done", baseFontSize: 20 });
    answer();
    // The next change reads first.
    store.updatePreferences({ codeWordBreak: true });
    await vi.advanceTimersByTimeAsync(0);
    const all = { ...original, chatsFilter: "done", baseFontSize: 20, codeWordBreak: true };
    expect(read()).toEqual(all);
    // The private values were never the person's choice, so they are not stored.
    expect(JSON.parse(kv.values.get("ryco.preferences")!)).toEqual(all);
  });

  it("keep the stored items of a list that gets a new one meanwhile", async () => {
    const { answer, read, store } = await unreadable(
      JSON.stringify({ privateThreadTags: ["family"], collapsedProjectGroups: ["a"] }),
    );
    answer();
    store.updatePreferences({ privateThreadTags: ["health"] });
    await vi.advanceTimersByTimeAsync(0);
    expect(read()).toEqual({
      privateThreadTags: ["family", "health"],
      collapsedProjectGroups: ["a"],
    });
  });

  it("follow a choice made while they are unreadable", async () => {
    const { store } = await unreadable("{}");
    store.updatePreferences({ rememberThreadContent: true });
    expect(store.isThreadContentCacheEnabled()).toBe(true);
    store.updatePreferences({ rememberThreadContent: false });
    expect(store.isThreadContentTurnedOff()).toBe(true);
  });
});
