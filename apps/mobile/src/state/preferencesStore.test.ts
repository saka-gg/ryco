import { describe, expect, it, vi, beforeEach } from "vite-plus/test";

// In-memory KV so the prefs store round-trips through a fake mobileKV (§3-2, R6).
const kvStore = new Map<string, string>();
const kvControl = vi.hoisted(() => ({ failNextRead: false }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItem: async (key: string) => {
      if (kvControl.failNextRead) {
        kvControl.failNextRead = false;
        throw new Error("read failed");
      }
      return kvStore.get(key) ?? null;
    },
    setItem: async (key: string, value: string) => void kvStore.set(key, value),
    removeItem: async (key: string) => void kvStore.delete(key),
  },
}));

import {
  getPreferencesSnapshot,
  hydratePreferences,
  isClaudeResumeReviewEnabled,
  isPreferencesHydrated,
  isThreadContentCacheEnabled,
  readAloudSettingsOf,
  resetPreferencesStoreForTests,
  sanitizePreferences,
  subscribePreferences,
  updatePreferences,
  whenPreferencesHydrated,
} from "./preferencesStore";

async function flush() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  kvStore.clear();
  kvControl.failNextRead = false;
  resetPreferencesStoreForTests();
});

describe("preferencesStore persistence", () => {
  it("persists an appearance preference and rehydrates it from the fake KV", async () => {
    updatePreferences({ baseFontSize: 18 });
    expect(getPreferencesSnapshot().baseFontSize).toBe(18);
    await flush();
    // The write reached the fake KV.
    expect(kvStore.has("ryco.preferences")).toBe(true);

    // A fresh store hydrates the persisted value.
    resetPreferencesStoreForTests();
    expect(getPreferencesSnapshot().baseFontSize).toBeUndefined();
    hydratePreferences();
    await flush();
    expect(isPreferencesHydrated()).toBe(true);
    expect(getPreferencesSnapshot().baseFontSize).toBe(18);
  });

  it("keeps the stored preferences when a change lands before they load", async () => {
    const original = JSON.stringify({
      baseFontSize: 18,
      favorites: [{ provider: "codex", model: "gpt-5" }],
    });
    kvStore.set("ryco.preferences", original);
    updatePreferences({ claudeResumeReview: false });
    expect(isClaudeResumeReviewEnabled()).toBe(false);
    expect(isPreferencesHydrated()).toBe(false);
    expect(kvStore.get("ryco.preferences")).toBe(original);
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({
      baseFontSize: 18,
      claudeResumeReview: false,
      favorites: [{ provider: "codex", model: "gpt-5" }],
    });
    expect(isPreferencesHydrated()).toBe(true);
    expect(JSON.parse(kvStore.get("ryco.preferences") ?? "{}")).toMatchObject({
      baseFontSize: 18,
      claudeResumeReview: false,
      favorites: [{ provider: "codex", model: "gpt-5" }],
    });
    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({
      baseFontSize: 18,
      claudeResumeReview: false,
      favorites: [{ provider: "codex", model: "gpt-5" }],
    });
  });

  it("merges a change made while the load is reading", async () => {
    kvStore.set("ryco.preferences", JSON.stringify({ codeWordBreak: true }));
    hydratePreferences();
    updatePreferences({ baseFontSize: 16 });
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({ codeWordBreak: true, baseFontSize: 16 });
    expect(JSON.parse(kvStore.get("ryco.preferences") ?? "{}")).toMatchObject({
      codeWordBreak: true,
      baseFontSize: 16,
    });
  });

  it("after a failed read keeps the change in memory without overwriting what is stored", async () => {
    const original = JSON.stringify({ baseFontSize: 18 });
    kvStore.set("ryco.preferences", original);
    kvControl.failNextRead = true;
    updatePreferences({ codeWordBreak: true });
    await flush();
    expect(getPreferencesSnapshot().codeWordBreak).toBe(true);
    expect(isPreferencesHydrated()).toBe(true);
    expect(kvStore.get("ryco.preferences")).toBe(original);
  });

  it("a load still in flight does not land after a reset", async () => {
    hydratePreferences();
    resetPreferencesStoreForTests();
    await flush();
    expect(isPreferencesHydrated()).toBe(false);
  });

  it("shallow-merges successive patches", async () => {
    updatePreferences({ baseFontSize: 16 });
    updatePreferences({ codeWordBreak: true });
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({ baseFontSize: 16, codeWordBreak: true });
  });

  it("drops unknown/malformed fields via sanitizePreferences", async () => {
    kvStore.set("ryco.preferences", JSON.stringify({ baseFontSize: "nope", codeWordBreak: true }));
    hydratePreferences();
    await flush();
    const prefs = getPreferencesSnapshot();
    expect(prefs.baseFontSize).toBeUndefined();
    expect(prefs.codeWordBreak).toBe(true);
  });

  it("drops the removed AI Focus preferences a device saved earlier", async () => {
    kvStore.set(
      "ryco.preferences",
      JSON.stringify({
        aiFocusEnabled: true,
        aiFocusRefreshIntervalMs: 600_000,
        codeWordBreak: true,
      }),
    );
    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot()).toEqual({ codeWordBreak: true });
  });

  it("persists Off and supported auto-settle presets while rejecting arbitrary days", async () => {
    updatePreferences({ sidebarAutoSettleAfterDays: 14 });
    await flush();
    expect(getPreferencesSnapshot().sidebarAutoSettleAfterDays).toBe(14);

    updatePreferences({ sidebarAutoSettleAfterDays: null });
    expect(getPreferencesSnapshot().sidebarAutoSettleAfterDays).toBeNull();

    kvStore.set("ryco.preferences", JSON.stringify({ sidebarAutoSettleAfterDays: 2 }));
    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot().sidebarAutoSettleAfterDays).toBeUndefined();
  });
});

it("migrates model-only favorites unchanged and reloads multiple effort presets", async () => {
  const favorites = [
    { provider: "codex", model: "gpt-5" },
    { provider: "codex", model: "gpt-5", reasoningEffort: "low" },
    { provider: "codex", model: "gpt-5", reasoningEffort: "high" },
  ];
  kvStore.set(
    "ryco.preferences",
    JSON.stringify({ favorites: [...favorites, favorites[1], { provider: "codex", model: "" }] }),
  );
  hydratePreferences();
  await flush();
  expect(getPreferencesSnapshot().favorites).toEqual(favorites);
  updatePreferences({ baseFontSize: 18 });
  await flush();
  resetPreferencesStoreForTests();
  hydratePreferences();
  await flush();
  expect(getPreferencesSnapshot().favorites).toEqual(favorites);
});

describe("thread alert preferences", () => {
  it("are off until set and read back after a restart", async () => {
    expect(getPreferencesSnapshot().threadAlerts).toBeUndefined();
    expect(getPreferencesSnapshot().backgroundAlerts).toBeUndefined();
    updatePreferences({ threadAlerts: true, threadAlertSound: false, backgroundAlerts: true });
    await flush();

    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({
      threadAlerts: true,
      threadAlertSound: false,
      backgroundAlerts: true,
    });
  });

  it("drop stored values that are not booleans", () => {
    for (const stored of ["yes", 1, null, {}]) {
      expect(
        sanitizePreferences({
          threadAlerts: stored as never,
          threadAlertSound: stored as never,
          backgroundAlerts: stored as never,
        }),
      ).toEqual({});
    }
  });
});

describe("the Claude resume review on this device", () => {
  it("is on until turned off, and the choice survives a restart", async () => {
    expect(isClaudeResumeReviewEnabled()).toBe(true);
    expect(isClaudeResumeReviewEnabled({ claudeResumeReview: true })).toBe(true);
    updatePreferences({ baseFontSize: 17 });
    updatePreferences({ claudeResumeReview: false });
    expect(isClaudeResumeReviewEnabled()).toBe(false);
    await flush();

    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({ baseFontSize: 17, claudeResumeReview: false });
    expect(isClaudeResumeReviewEnabled()).toBe(false);
  });

  it("drops a stored value that is not a boolean, which leaves the review on", () => {
    for (const stored of ["no", 0, null, {}]) {
      const preferences = sanitizePreferences({ claudeResumeReview: stored as never });
      expect(preferences).toEqual({});
      expect(isClaudeResumeReviewEnabled(preferences)).toBe(true);
    }
  });
});

describe("read aloud on this device", () => {
  it("defaults to web's settings and keeps the person's choices across a restart", async () => {
    expect(readAloudSettingsOf()).toEqual({ rate: 1, voice: "", skipCode: true });
    updatePreferences({
      readAloudRate: 1.5,
      readAloudVoice: "com.apple.voice.premium.en-US.Zoe",
      readAloudSkipCode: false,
    });
    await flush();

    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(readAloudSettingsOf()).toEqual({
      rate: 1.5,
      voice: "com.apple.voice.premium.en-US.Zoe",
      skipCode: false,
    });
  });

  it("clamps the speed to web's range and drops values of the wrong kind", () => {
    expect(sanitizePreferences({ readAloudRate: 9 }).readAloudRate).toBe(2);
    expect(sanitizePreferences({ readAloudRate: 0.1 }).readAloudRate).toBe(0.5);
    expect(sanitizePreferences({ readAloudVoice: "  v  " }).readAloudVoice).toBe("v");
    expect(sanitizePreferences({ readAloudRate: Number.NaN })).toEqual({});
    for (const stored of ["fast", 1, null, {}]) {
      // Stored JSON can hold anything.
      const parsed = JSON.parse(
        JSON.stringify({
          readAloudRate: typeof stored === "number" ? "1" : stored,
          readAloudVoice: typeof stored === "string" ? 1 : stored,
          readAloudSkipCode: stored,
        }),
      );
      expect(sanitizePreferences(parsed)).toEqual({});
    }
    expect(sanitizePreferences({ readAloudVoice: "v".repeat(513) })).toEqual({});
  });
});

describe("keeping recent conversations on this device", () => {
  it("is on until the user turns it off, before and after preferences load", async () => {
    expect(getPreferencesSnapshot().rememberThreadContent).toBeUndefined();
    expect(isThreadContentCacheEnabled()).toBe(true);

    kvStore.set("ryco.preferences", JSON.stringify({ baseFontSize: 18 }));
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot().rememberThreadContent).toBeUndefined();
    expect(isThreadContentCacheEnabled()).toBe(true);
    expect(isThreadContentCacheEnabled({})).toBe(true);
    expect(isThreadContentCacheEnabled({ rememberThreadContent: true })).toBe(true);
    expect(isThreadContentCacheEnabled({ rememberThreadContent: false })).toBe(false);
  });

  it("persists the choice and reads it back after a restart", async () => {
    updatePreferences({ rememberThreadContent: false });
    expect(isThreadContentCacheEnabled()).toBe(false);
    await flush();
    expect(JSON.parse(kvStore.get("ryco.preferences") ?? "{}")).toMatchObject({
      rememberThreadContent: false,
    });

    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot().rememberThreadContent).toBe(false);
    expect(isThreadContentCacheEnabled()).toBe(false);

    updatePreferences({ rememberThreadContent: true });
    await flush();
    resetPreferencesStoreForTests();
    hydratePreferences();
    await flush();
    expect(getPreferencesSnapshot().rememberThreadContent).toBe(true);
  });

  it("keeps the other preferences when the choice changes", async () => {
    updatePreferences({ baseFontSize: 17, projectGroupingEnabled: false });
    updatePreferences({ rememberThreadContent: false });
    await flush();
    expect(getPreferencesSnapshot()).toMatchObject({
      baseFontSize: 17,
      projectGroupingEnabled: false,
      rememberThreadContent: false,
    });
  });

  it("drops a stored value that is not a boolean, which leaves the default", async () => {
    for (const stored of ["no", 0, null, {}]) {
      expect(
        sanitizePreferences({ rememberThreadContent: stored as never }).rememberThreadContent,
      ).toBeUndefined();
    }
    kvStore.set("ryco.preferences", JSON.stringify({ rememberThreadContent: "no" }));
    hydratePreferences();
    await flush();
    expect(isThreadContentCacheEnabled()).toBe(true);
  });

  it("resolves once the saved preferences are loaded and tells subscribers about changes", async () => {
    kvStore.set("ryco.preferences", JSON.stringify({ rememberThreadContent: false }));
    const changed = vi.fn();
    const unsubscribe = subscribePreferences(changed);

    let loaded = false;
    const ready = whenPreferencesHydrated().then(() => {
      loaded = true;
    });
    expect(isPreferencesHydrated()).toBe(false);
    await ready;
    expect(loaded).toBe(true);
    expect(isThreadContentCacheEnabled()).toBe(false);
    expect(changed).toHaveBeenCalled();

    // Already loaded: it resolves at once, without reading again.
    await whenPreferencesHydrated();
    unsubscribe();
    changed.mockClear();
    updatePreferences({ rememberThreadContent: true });
    expect(changed).not.toHaveBeenCalled();
  });
});
