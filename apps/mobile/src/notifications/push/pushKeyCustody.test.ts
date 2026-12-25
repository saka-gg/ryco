import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { native, kv } = vi.hoisted(() => ({
  native: { module: null as unknown },
  kv: { items: new Map<string, string>() },
}));

vi.mock("expo", () => ({ requireOptionalNativeModule: () => native.module }));
vi.mock("expo-sqlite/kv-store", () => ({
  default: {
    getItem: async (key: string) => kv.items.get(key) ?? null,
    setItem: async (key: string, value: string) => {
      kv.items.set(key, value);
    },
    removeItem: async (key: string) => {
      kv.items.delete(key);
    },
  },
}));

import { PUSH_INSTALL_MARKER_KEY } from "@ryco/mobile-core/features/notifications/model/pushKeyCustody";
import { ensureMobilePushKeyCustody } from "./pushKeyCustody";

const noKey = vi.fn(async () => null);

beforeEach(() => {
  kv.items.clear();
  native.module = null;
});

describe("the push key's install check", () => {
  it("runs at launch with the app's storage, and not at all where there is no push key", async () => {
    await ensureMobilePushKeyCustody();
    expect(kv.items.size).toBe(0);

    const deleteKey = vi.fn(async () => undefined);
    native.module = { isAvailable: () => true, deleteKey, readKey: noKey };
    vi.resetModules();
    const fresh = await import("./pushKeyCustody");
    await fresh.ensureMobilePushKeyCustody();
    await fresh.ensureMobilePushKeyCustody();
    expect(deleteKey).toHaveBeenCalledTimes(1);
    expect(kv.items.get(PUSH_INSTALL_MARKER_KEY)).toBe("1");
  });
});
