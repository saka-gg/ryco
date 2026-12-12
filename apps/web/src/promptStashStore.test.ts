import {
  PROMPT_STASH_MAX_ENTRIES,
  PROMPT_STASH_STORAGE_KEY,
  type PromptStashEntry,
} from "@ryco/client-runtime/state/composer";
import { describe, expect, it, vi } from "vite-plus/test";

import { createPromptStashStore, type PromptStashStorage } from "./promptStashStore";

function entry(id: string): PromptStashEntry {
  return {
    id,
    createdAt: "2026-07-31T12:00:00.000Z",
    prompt: id,
    attachments: [],
    droppedImageNames: [],
    unreadableImageNames: [],
    pendingImageCount: 0,
  };
}

function memoryStorage(): PromptStashStorage {
  const values = new Map<string, string>();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
}

describe("promptStashStore", () => {
  function twoWindows() {
    const storage = memoryStorage();
    const open = () => createPromptStashStore({ getDurableStorage: () => storage }).getState();
    const main = open();
    const other = open();
    return { storage, main, other, reload: () => open().getEntries() };
  }

  it("uses the latest queue for pushes and takes before another window's event arrives", async () => {
    const { main, other, reload } = twoWindows();
    await main.stashEntry(entry("first"));
    await other.stashEntry(entry("second"));
    expect(reload()).toEqual([entry("second"), entry("first")]);
    expect((await main.takeEntry("second")).entry).toEqual(entry("second"));
    expect((await other.takeEntry("second")).entry).toBeNull();
    await other.stashEntry(entry("third"));
    expect(reload()).toEqual([entry("third"), entry("first")]);
  });

  it("keeps live pending images in their owner through a peer write and finalizes on the latest queue", async () => {
    const { main, other, reload } = twoWindows();
    const pending = { ...entry("pending"), pendingImageCount: 1 };
    await main.stashEntry(pending);
    await other.stashEntry(entry("other"));
    main.hydrate();
    expect(main.getEntries()).toEqual([entry("other"), pending]);
    await other.stashEntry(entry("later"));
    const attachment = {
      id: "image",
      name: "test.png",
      mimeType: "image/png",
      sizeBytes: 3,
      dataUrl: "data:image/png;base64,AAAA",
    };
    expect(
      (
        await main.finalizeEntryImages("pending", {
          attachments: [attachment],
          droppedImageNames: [],
          unreadableImageNames: [],
        })
      ).attached,
    ).toBe(true);
    expect(reload()).toEqual([
      entry("later"),
      entry("other"),
      { ...entry("pending"), attachments: [attachment] },
    ]);
    expect((await other.takeEntry("pending")).entry?.attachments).toEqual([attachment]);
  });

  it("never resurrects an entry taken elsewhere while its images were encoding", async () => {
    const { main, other, storage, reload } = twoWindows();
    await main.stashEntry({ ...entry("pending"), pendingImageCount: 1 });
    expect((await other.takeEntry("pending")).entry?.id).toBe("pending");
    await other.stashEntry(entry("retained"));
    const write = vi.spyOn(storage, "setItem");
    expect(
      (
        await main.finalizeEntryImages("pending", {
          attachments: [],
          droppedImageNames: [],
          unreadableImageNames: [],
        })
      ).attached,
    ).toBe(false);
    expect(main.getEntries()).toEqual([entry("retained")]);
    expect(reload()).toEqual([entry("retained")]);
    expect(write).not.toHaveBeenCalled();
  });

  it("distinguishes a cleared queue from a late read failure", async () => {
    const { main, storage, reload } = twoWindows();
    await main.stashEntry(entry("discard"));
    storage.removeItem(PROMPT_STASH_STORAGE_KEY);
    await main.stashEntry(entry("keep"));
    expect(reload()).toEqual([entry("keep")]);
    vi.spyOn(storage, "getItem").mockImplementationOnce(() => {
      throw new Error("storage blocked");
    });
    expect(await main.stashEntry(entry("memory"))).toMatchObject({ written: true, durable: false });
    expect(main.getEntries()).toEqual([entry("memory"), entry("keep")]);
    expect(reload()).toEqual([entry("keep")]);
  });

  it("hydrates malformed and missing storage as empty", async () => {
    const missing = createPromptStashStore({
      getDurableStorage: () => memoryStorage(),
    });
    expect(missing.getState().entries).toEqual([]);

    const malformedStorage = memoryStorage();
    malformedStorage.setItem(PROMPT_STASH_STORAGE_KEY, "{no");
    const removeSpy = vi.spyOn(malformedStorage, "removeItem");
    const malformed = createPromptStashStore({
      getDurableStorage: () => malformedStorage,
    });
    expect(malformed.getState().entries).toEqual([]);
    await vi.waitFor(() => expect(removeSpy).toHaveBeenCalledWith(PROMPT_STASH_STORAGE_KEY));
  });

  it("uses one global LIFO queue and evicts the oldest past 20 entries", async () => {
    const store = createPromptStashStore({
      getDurableStorage: () => memoryStorage(),
    });
    for (let index = 0; index < PROMPT_STASH_MAX_ENTRIES; index += 1) {
      await store.getState().stashEntry(entry(`entry-${index}`));
    }
    const result = await store.getState().stashEntry(entry("newest"));
    expect(result.evicted?.id).toBe("entry-0");
    expect(store.getState().entries).toHaveLength(PROMPT_STASH_MAX_ENTRIES);
    expect(store.getState().entries[0]?.id).toBe("newest");
  });

  it("takes an entry atomically only once", async () => {
    const store = createPromptStashStore({
      getDurableStorage: () => memoryStorage(),
    });
    await store.getState().stashEntry(entry("once"));
    expect((await store.getState().takeEntry("once")).entry?.id).toBe("once");
    expect((await store.getState().takeEntry("once")).entry).toBeNull();
  });

  it("falls back to memory when storage property access throws", async () => {
    const store = createPromptStashStore({
      getDurableStorage: () => {
        throw new DOMException("blocked", "SecurityError");
      },
    });
    const result = await store.getState().stashEntry(entry("memory"));
    expect(result).toMatchObject({ written: true, durable: false });
    expect(store.getState().entries.map((candidate) => candidate.id)).toEqual(["memory"]);
  });

  it("falls back to memory when durable getItem throws", async () => {
    const durable = memoryStorage();
    durable.getItem = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    const store = createPromptStashStore({
      getDurableStorage: () => durable,
    });
    expect(await store.getState().stashEntry(entry("read-fallback"))).toMatchObject({
      written: true,
      durable: false,
    });
  });

  it("falls back to memory when durable setItem throws", async () => {
    const durable = memoryStorage();
    durable.setItem = () => {
      throw new DOMException("quota", "QuotaExceededError");
    };
    const store = createPromptStashStore({
      getDurableStorage: () => durable,
    });
    expect(await store.getState().stashEntry(entry("fallback"))).toMatchObject({
      written: true,
      durable: false,
    });
  });

  it("guards removeItem when malformed durable storage cannot be cleaned up", () => {
    const durable = memoryStorage();
    durable.setItem(PROMPT_STASH_STORAGE_KEY, "{no");
    durable.removeItem = () => {
      throw new DOMException("blocked", "SecurityError");
    };
    expect(() =>
      createPromptStashStore({
        getDurableStorage: () => durable,
      }),
    ).not.toThrow();
  });

  it("leaves no visible entry when every write path fails", async () => {
    const failedMemory = memoryStorage();
    failedMemory.setItem = () => {
      throw new Error("memory failed");
    };
    const store = createPromptStashStore({
      hosted: true,
      memoryStorage: failedMemory,
    });
    expect(await store.getState().stashEntry(entry("unchanged"))).toMatchObject({
      written: false,
      durable: false,
    });
    expect(store.getState().entries).toEqual([]);
  });

  it("uses memory only in hosted mode without resolving durable storage", async () => {
    const durableAccessor = vi.fn<() => PromptStashStorage | null>(() => memoryStorage());
    const store = createPromptStashStore({
      hosted: true,
      getDurableStorage: durableAccessor,
    });
    expect(await store.getState().stashEntry(entry("hosted"))).toMatchObject({
      written: true,
      durable: false,
    });
    expect(durableAccessor).not.toHaveBeenCalled();
  });

  it("safely ignores image finalization after an entry was taken", async () => {
    const store = createPromptStashStore({
      getDurableStorage: () => memoryStorage(),
    });
    await store.getState().stashEntry({ ...entry("racing"), pendingImageCount: 1 });
    await store.getState().takeEntry("racing");
    const result = await store.getState().finalizeEntryImages("racing", {
      attachments: [],
      droppedImageNames: [],
      unreadableImageNames: [],
    });
    expect(result).toEqual({ attached: false, written: true, durable: true });
    expect(store.getState().entries).toEqual([]);
  });
});
