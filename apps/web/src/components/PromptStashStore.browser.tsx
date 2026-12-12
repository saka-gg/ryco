import { PROMPT_STASH_STORAGE_KEY } from "@ryco/client-runtime/state/composer";
import { describe, expect, it, vi } from "vite-plus/test";

import { createPromptStashStore, usePromptStashStore } from "../promptStashStore";

it("reconciles delayed storage notifications and a clear across desktop windows", async () => {
  const notify = (key: string | null) =>
    window.dispatchEvent(
      new StorageEvent("storage", { key, storageArea: localStorage, newValue: "stale" }),
    );
  localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
  notify(null);
  try {
    const other = createPromptStashStore().getState();
    const pending = {
      id: "image-stash",
      createdAt: "2026-07-31T12:00:00.000Z",
      prompt: "Original",
      attachments: [],
      droppedImageNames: [],
      unreadableImageNames: [],
      pendingImageCount: 1,
    };
    const main = usePromptStashStore.getState();
    await main.stashEntry(pending);
    await other.stashEntry({ ...pending, id: "peer", prompt: "Newer", pendingImageCount: 0 });
    notify("unrelated");
    expect(main.getCount()).toBe(1);
    notify(PROMPT_STASH_STORAGE_KEY);
    expect(main.getCount()).toBe(2);
    expect((await main.takeEntry(pending.id)).entry).toEqual(pending);
    localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
    notify(null);
    expect(main.getCount()).toBe(0);
  } finally {
    localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
    notify(null);
  }
});

it("serializes concurrent pushes, conditional restores, takes, and image finalization", async () => {
  localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
  const open = () => createPromptStashStore().getState();
  const first = open();
  const peer = open();
  const pending = {
    id: "pending",
    createdAt: "2026-07-31T12:00:00.000Z",
    prompt: "Original",
    attachments: [],
    droppedImageNames: [],
    unreadableImageNames: [],
    pendingImageCount: 1,
  };
  const saved = { ...pending, id: "second", prompt: "Other", pendingImageCount: 0 };
  try {
    let current = true;
    const queued = await navigator.locks.request(PROMPT_STASH_STORAGE_KEY, async () => {
      const pushes = Promise.all([first.stashEntry(pending), peer.stashEntry(saved)]);
      const restore = first.takeEntry("pending", () => current);
      await vi.waitFor(async () => {
        const { pending } = await navigator.locks.query();
        expect(pending?.filter((lock) => lock.name === PROMPT_STASH_STORAGE_KEY)).toHaveLength(3);
      });
      expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toBeNull();
      current = false;
      return { pushes, restore };
    });
    await queued.pushes;
    expect((await queued.restore).entry).toBeNull();
    expect(
      open()
        .getEntries()
        .map((entry) => entry.id),
    ).toEqual(["second", "pending"]);

    const [mainTake, peerTake, final] = await Promise.all([
      first.takeEntry("pending"),
      peer.takeEntry("pending"),
      first.finalizeEntryImages("pending", {
        attachments: [],
        droppedImageNames: [],
        unreadableImageNames: [],
      }),
    ]);
    expect(mainTake.entry).toEqual(pending);
    expect(peerTake.entry).toBeNull();
    expect(final.attached).toBe(false);
    expect(open().getEntries()).toEqual([saved]);
  } finally {
    localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
  }
});

it("does not erase a peer repair during deferred malformed storage cleanup", async () => {
  localStorage.setItem(PROMPT_STASH_STORAGE_KEY, "{bad");
  const repair = JSON.stringify({ entries: [] });
  try {
    await navigator.locks.request(PROMPT_STASH_STORAGE_KEY, () => {
      createPromptStashStore();
      expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toBe("{bad");
      localStorage.setItem(PROMPT_STASH_STORAGE_KEY, repair);
    });
    await navigator.locks.request(PROMPT_STASH_STORAGE_KEY, () => {
      expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toBe(repair);
    });
  } finally {
    localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
  }
});

it("keeps a durable queue unchanged on lock failure and bypasses locks in hosted mode", async () => {
  const entry = {
    id: "untouched",
    createdAt: "2026-07-31T12:00:00.000Z",
    prompt: "Original",
    attachments: [],
    droppedImageNames: [],
    unreadableImageNames: [],
    pendingImageCount: 0,
  };
  const raw = JSON.stringify({ entries: [entry] });
  localStorage.setItem(PROMPT_STASH_STORAGE_KEY, raw);
  const lock = vi.spyOn(navigator.locks, "request").mockRejectedValue(new Error("blocked"));
  try {
    const direct = createPromptStashStore().getState();
    await expect(direct.takeEntry(entry.id)).rejects.toThrow("blocked");
    await expect(direct.stashEntry({ ...entry, id: "second" })).rejects.toThrow("blocked");
    expect(direct.getEntries()).toEqual([entry]);
    const hosted = createPromptStashStore({ hosted: true }).getState();
    expect(await hosted.stashEntry(entry)).toMatchObject({ written: true, durable: false });
    expect(lock).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toBe(raw);
  } finally {
    lock.mockRestore();
    localStorage.removeItem(PROMPT_STASH_STORAGE_KEY);
  }
});

describe("hosted prompt stash storage boundary", () => {
  it("keeps prompt and image canaries out of browser localStorage", async () => {
    const promptCanary = "HOSTED_PROMPT_CANARY_7f0944";
    const imageCanary = "HOSTED_IMAGE_CANARY_5a2901";
    localStorage.clear();
    localStorage.setItem("unrelated", "keep");

    const store = createPromptStashStore({ hosted: true });
    const result = await store.getState().stashEntry({
      id: "hosted-canary",
      createdAt: "2026-07-31T12:00:00.000Z",
      prompt: promptCanary,
      attachments: [
        {
          id: "hosted-image",
          name: "hosted.png",
          mimeType: "image/png",
          sizeBytes: 3,
          dataUrl: `data:image/png;base64,${imageCanary}`,
        },
      ],
      droppedImageNames: [],
      unreadableImageNames: [],
      pendingImageCount: 0,
    });

    expect(result).toMatchObject({ written: true, durable: false });
    expect(store.getState().entries[0]?.prompt).toBe(promptCanary);
    expect(localStorage.getItem(PROMPT_STASH_STORAGE_KEY)).toBeNull();
    const allStoredValues = Array.from(
      { length: localStorage.length },
      (_, index) => localStorage.getItem(localStorage.key(index) ?? "") ?? "",
    ).join("\n");
    expect(allStoredValues).not.toContain(promptCanary);
    expect(allStoredValues).not.toContain(imageCanary);
    expect(localStorage.getItem("unrelated")).toBe("keep");
  });
});
