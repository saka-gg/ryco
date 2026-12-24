import { describe, expect, it, vi } from "vite-plus/test";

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
