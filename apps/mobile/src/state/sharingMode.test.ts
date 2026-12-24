import {
  hasPrivateThreadTag,
  isThreadHiddenWhileSharing,
} from "@ryco/client-runtime/state/threads";
import { afterEach, expect, it, vi } from "vite-plus/test";

const kv = vi.hoisted(() => ({ stored: null as string | null, fails: false }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItem: async () => {
      if (kv.fails) throw new Error("read failed");
      return kv.stored;
    },
    setItem: async () => undefined,
    removeItem: async () => undefined,
  },
}));

import {
  resetPreferencesStoreForTests,
  updatePreferences,
  whenPreferencesHydrated,
} from "./preferencesStore";
import { readSharingPrivacy } from "./sharingMode";

afterEach(() => {
  resetPreferencesStoreForTests();
  kv.stored = null;
  kv.fails = false;
});

const TAGGED = { title: "Clinic", tags: ["health"] };
const PLAIN = { title: "Build", tags: [] };

it("hides nothing by default", async () => {
  await whenPreferencesHydrated();
  expect(readSharingPrivacy().active).toBe(false);
});

it("hides every tagged thread while nobody can read which tags are private", async () => {
  kv.fails = true;
  await whenPreferencesHydrated();
  expect(isThreadHiddenWhileSharing(TAGGED, readSharingPrivacy())).toBe(true);
  expect(isThreadHiddenWhileSharing(PLAIN, readSharingPrivacy())).toBe(false);

  updatePreferences({ privateThreadTags: ["family"] });
  expect(isThreadHiddenWhileSharing(TAGGED, readSharingPrivacy())).toBe(true);

  updatePreferences({ sharingMode: false });
  expect(isThreadHiddenWhileSharing(TAGGED, readSharingPrivacy())).toBe(false);
});

it("goes by the stored tags once they are read", async () => {
  kv.fails = true;
  await whenPreferencesHydrated();
  kv.fails = false;
  kv.stored = JSON.stringify({ sharingMode: true, privateThreadTags: ["family"] });
  updatePreferences({ baseFontSize: 18 });
  await vi.waitFor(() =>
    expect(hasPrivateThreadTag(["family"], readSharingPrivacy().privateTagKeys)).toBe(true),
  );
  expect(isThreadHiddenWhileSharing(TAGGED, readSharingPrivacy())).toBe(false);
});
