import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { withBrowserStorageLock } from "../browserStorageLock";

const key = "test:ryco:lock";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.removeItem(key);
});

describe("browser storage coordination", () => {
  it("waits behind the same origin lock and runs each callback once", async () => {
    let start!: () => void;
    let unlock!: () => void;
    const started = new Promise<void>((resolve) => {
      start = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      unlock = resolve;
    });
    const holder = navigator.locks.request(key, async () => {
      start();
      await gate;
      localStorage.setItem(key, "pending");
    });
    await started;
    const take = vi.fn(() => {
      const current = localStorage.getItem(key);
      localStorage.removeItem(key);
      return current;
    });
    const requests = [
      withBrowserStorageLock(localStorage, key, take),
      withBrowserStorageLock(localStorage, key, take),
    ];
    try {
      await expect
        .poll(
          async () =>
            (await navigator.locks.query()).pending?.filter((lock) => lock.name === key).length,
        )
        .toBe(2);
      expect(take).not.toHaveBeenCalled();
    } finally {
      unlock();
      await holder;
    }
    expect(await Promise.all(requests)).toEqual(["pending", null]);
    expect(take).toHaveBeenCalledTimes(2);
  });

  it("coordinates through an IndexedDB marker when Web Locks are unavailable", async () => {
    vi.stubGlobal("navigator", Object.create(window.navigator, { locks: { value: undefined } }));
    const operations = Array.from({ length: 10 }, () =>
      withBrowserStorageLock(localStorage, key, () => {
        const next = Number(localStorage.getItem(key)) + 1;
        localStorage.setItem(key, String(next));
        return next;
      }),
    );
    expect(new Set(await Promise.all(operations)).size).toBe(10);
    expect(localStorage.getItem(key)).toBe("10");
    const fail = vi.fn(() => {
      throw new Error("failed once");
    });
    await expect(withBrowserStorageLock(localStorage, key, fail)).rejects.toThrow("failed once");
    expect(fail).toHaveBeenCalledOnce();
    await expect(withBrowserStorageLock(localStorage, key, () => "retry")).resolves.toBe("retry");

    // A stale localStorage cache cannot enter the critical section early.
    const realRead = Storage.prototype.getItem;
    const spy = vi.spyOn(Storage.prototype, "getItem").mockImplementation(function (
      this: Storage,
      name,
    ) {
      if (name === "ryco:storage-lock" && !visible) return "stale";
      return realRead.call(this, name);
    });
    let visible = false;
    const take = vi.fn(() => localStorage.getItem(key));
    const blocked = withBrowserStorageLock(localStorage, key, take);
    await expect.poll(() => spy.mock.calls.length).toBeGreaterThan(1);
    expect(take).not.toHaveBeenCalled();
    visible = true;
    await expect(blocked).resolves.toBe("10");
    expect(take).toHaveBeenCalledOnce();
  });
});
