import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  REVIEW_DRAFT_STORAGE_KEY,
  createReviewDraftStore,
  reviewDraftKey,
  whenReviewDraftsHydrated,
} from "@ryco/client-runtime/state/pull-request-review";

const key = (number: number) => reviewDraftKey({ environmentId: "env", cwd: "/repo", number });
const one = key(1);
const two = key(2);
const three = key(3);

function sharedStorage(locks?: { request: (key: string, operation: () => void) => Promise<void> }) {
  const values = new Map<string, string>();
  const storage = {
    getItem: vi.fn((name: string) => values.get(name) ?? null),
    setItem: vi.fn((name: string, value: string) => values.set(name, value)),
    removeItem: vi.fn((name: string) => values.delete(name)),
  };
  const open = async () => {
    const listeners = new Set<
      (event: { key: string | null; storageArea: typeof storage; newValue?: string }) => void
    >();
    vi.stubGlobal("window", {
      navigator: locks ? { locks } : undefined,
      localStorage: storage,
      addEventListener(type: string, listener: Parameters<typeof listeners.add>[0]) {
        if (type === "storage") listeners.add(listener);
      },
    });
    vi.resetModules();
    const {
      usePullRequestReviewDraftStore: store,
      useReviewDraftConflicts,
      useReviewDraftStorageFailed,
    } = await import("./pullRequestReviewDraftStore");
    return {
      store,
      storageFailed: useReviewDraftStorageFailed.getState,
      conflicts: () => useReviewDraftConflicts.getState(),
      actions: store.getState(),
      drafts: () => store.getState().draftsByKey,
      notify: (name: string | null = REVIEW_DRAFT_STORAGE_KEY, area = storage) => {
        for (const listener of listeners)
          listener({ key: name, storageArea: area, newValue: "an older queued event" });
      },
      listeners,
    };
  };
  return {
    storage,
    open,
    reload: () => createReviewDraftStore({ storage }).getState().draftsByKey,
  };
}

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

describe("review drafts shared by multiple windows", () => {
  it("merges only after acquiring the lock, including edits made while waiting", async () => {
    const queue: Array<() => void> = [];
    const request = vi.fn(async (_: string, run: () => void) => {
      queue.push(run);
    });
    const { open, reload, storage } = sharedStorage({ request });
    const a = await open();
    const b = await open();
    a.actions.setSummary(one, "First");
    b.actions.setSummary(two, "Typing");
    b.actions.setSummary(two, "Second");
    expect(queue).toHaveLength(2);
    expect(request).toHaveBeenCalledWith(REVIEW_DRAFT_STORAGE_KEY, expect.any(Function));
    expect(storage.setItem).not.toHaveBeenCalled();
    queue.shift()?.();
    b.notify();
    expect(b.drafts()[two]?.summary).toBe("Second");
    queue.shift()?.();
    expect(reload()[one]?.summary).toBe("First");
    expect(reload()[two]?.summary).toBe("Second");
    expect(b.conflicts()).toEqual({});
    a.actions.setSummary(one, "Saved first");
    b.actions.setSummary(one, "Still recoverable");
    queue.shift()?.();
    b.notify();
    queue.shift()?.();
    expect(b.drafts()[one]?.summary).toBe("Saved first");
    expect(b.conflicts()[one]?.summary).toBe("Still recoverable");
    expect(storage.getItem(REVIEW_DRAFT_STORAGE_KEY)).not.toContain("Still recoverable");
    b.actions.clear(one);
    expect(b.conflicts()).toEqual({});
    queue.shift()?.();
    expect(reload()[one]).toBeUndefined();
  });

  it("keeps local edits in memory when the lock fails and retries on another edit", async () => {
    const request = vi
      .fn(async (_: string, run: () => void) => run())
      .mockRejectedValueOnce(new Error("blocked"));
    const { open, reload, storage } = sharedStorage({ request });
    const a = await open();
    a.actions.setSummary(one, "Pending");
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(a.storageFailed()).toBe(true);
    const b = await open();
    b.actions.setSummary(two, "Saved");
    a.notify();
    expect(a.drafts()[one]?.summary).toBe("Pending");
    a.actions.setSummary(one, "Retried");
    expect(a.storageFailed()).toBe(false);
    expect(reload()[one]?.summary).toBe("Retried");
    expect(reload()[two]?.summary).toBe("Saved");
  });

  it("preserves unrelated saves and deletes while a storage event is pending", async () => {
    const { open, reload } = sharedStorage();
    const a = await open();
    const b = await open();
    a.actions.setSummary(one, "First");
    b.actions.setSummary(two, "Second");
    expect(reload()[one]?.summary).toBe("First");
    expect(b.drafts()[one]?.summary).toBe("First");
    a.actions.clear(one);
    b.actions.setSummary(three, "Third");
    expect(Object.keys(reload()).toSorted()).toEqual([two, three]);
    expect(b.drafts()[one]).toBeUndefined();
    expect(a.drafts()[two]?.summary).toBe("Second");
  });

  it("uses the current value for delayed events without echoing or replacing unrelated references", async () => {
    const { open, storage } = sharedStorage();
    const a = await open();
    const comment = a.actions.addComment(one, {
      path: "a.ts",
      line: 4,
      side: "right",
      body: "First",
      headSha: "abc",
    });
    const original = a.drafts()[one];
    const b = await open();
    b.actions.setSummary(two, "Older");
    b.actions.setSummary(two, "Current");
    storage.setItem.mockClear();
    a.notify("unrelated");
    a.notify(REVIEW_DRAFT_STORAGE_KEY, sharedStorage().storage);
    expect(a.drafts()[two]).toBeUndefined();
    a.notify();
    a.notify();
    expect(a.drafts()[two]?.summary).toBe("Current");
    expect(a.drafts()[one]).toBe(original);
    expect(a.drafts()[one]?.comments[0]).toBe(comment);
    expect(storage.setItem).not.toHaveBeenCalled();
    a.actions.clearSubmitted(one, {
      commentIds: [comment.id],
      comments: [comment],
      summary: "",
      event: "comment",
    });
    b.notify();
    expect(b.drafts()[one]).toBeUndefined();
    expect(b.drafts()[two]?.summary).toBe("Current");
  });

  it("does not erase a newer edit when a stale confirmation clears the same draft", async () => {
    const { open, reload, storage } = sharedStorage();
    const a = await open();
    a.actions.setSummary(one, "First");
    const b = await open();
    const old = b.drafts()[one];
    a.actions.setSummary(one, "Newer");
    storage.setItem.mockClear();
    b.actions.clear(one);
    expect(b.drafts()[one]).not.toBe(old);
    expect(b.drafts()[one]?.summary).toBe("Newer");
    expect(reload()[one]?.summary).toBe("Newer");
    expect(storage.setItem).not.toHaveBeenCalled();
    b.actions.clear(one);
    expect(reload()[one]).toBeUndefined();
  });

  it("removes discarded drafts without rewriting a cleared storage area", async () => {
    const { open, storage, reload } = sharedStorage();
    const a = await open();
    a.actions.setSummary(one, "First");
    const b = await open();
    storage.removeItem(REVIEW_DRAFT_STORAGE_KEY);
    storage.setItem.mockClear();
    a.notify(null);
    expect(a.drafts()).toEqual({});
    expect(storage.setItem).not.toHaveBeenCalled();
    b.actions.setSummary(two, "Second");
    expect(reload()[one]).toBeUndefined();
    expect(reload()[two]?.summary).toBe("Second");
  });

  it("uses the existing decoder and the 50-draft limit after a pending merge", async () => {
    const { open, storage, reload } = sharedStorage();
    const now = vi.spyOn(Date, "now");
    const a = await open();
    const b = await open();
    try {
      for (let i = 1; i <= 50; i++) {
        now.mockReturnValue(i);
        a.actions.setSummary(key(i), "Draft " + i);
      }
      now.mockReturnValue(51);
      b.actions.setSummary(key(51), "Last");
    } finally {
      now.mockRestore();
    }
    const saved = reload();
    expect(Object.keys(saved)).toHaveLength(50);
    expect(saved[key(51)]?.summary).toBe("Last");
    expect(saved[one]).toBeUndefined();
    storage.setItem(
      REVIEW_DRAFT_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        state: {
          draftsByKey: { [three]: { summary: "Valid", comments: [null] }, [one]: { summary: 42 } },
        },
      }),
    );
    b.notify();
    expect(b.drafts()[three]?.summary).toBe("Valid");
    expect(b.drafts()[three]?.comments).toEqual([]);
    expect(b.drafts()[one]).toBeUndefined();
  });

  it("never reads, subscribes or persists in hosted mode", async () => {
    vi.stubEnv("VITE_RYCO_CLIENT_MODE", "hosted-hub");
    const { open, storage } = sharedStorage();
    const a = await open();
    a.actions.setSummary(one, "For this window only");
    const b = await open();
    expect(a.listeners.size).toBe(0);
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(b.drafts()).toEqual({});
  });

  it("recovers from an unreadable envelope and keeps editing when storage is unavailable", async () => {
    const { open, storage, reload } = sharedStorage();
    storage.setItem(REVIEW_DRAFT_STORAGE_KEY, "{");
    const a = await open();
    await whenReviewDraftsHydrated(a.store);
    a.actions.setSummary(one, "First");
    expect(reload()[one]?.summary).toBe("First");
    storage.getItem.mockImplementationOnce(() => {
      throw new Error("storage blocked");
    });
    const b = await open();
    b.actions.setSummary(one, "Only in this window");
    expect(b.drafts()[one]?.summary).toBe("Only in this window");
    expect(reload()[one]?.summary).toBe("First");
  });
});
