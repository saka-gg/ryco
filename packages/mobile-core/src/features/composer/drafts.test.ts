import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { createDrafts, withoutSentText } from "./drafts.ts";

const KEY = "environment-1:thread-1";
const STORED = "ryco.composer.drafts.v1";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(stored: Record<string, string> = {}) {
  const storage = new Map(Object.entries(stored));
  const onRestored = vi.fn();
  const borrowed = new Set<string>();
  /** Whether a chat is temporary; one that is missing here is not known yet. */
  const temporary = new Map<string, boolean | null>();
  /** Reading one of these fails, until it is taken out again. */
  const unreadable = new Set<string>();
  const drafts = createDrafts({
    kv: {
      getItem: async (key) => {
        if (unreadable.has(key)) throw new Error("It could not be read.");
        return storage.get(key) ?? null;
      },
      setItem: async (key, value) => void storage.set(key, value),
      removeItem: async (key) => void storage.delete(key),
    },
    lifecycle: { subscribe: () => () => undefined },
    isBorrowed: (key) => borrowed.has(key),
    isTemporary: (key) => (temporary.has(key) ? temporary.get(key)! : false),
    onRestored,
  });
  return { drafts, storage, unreadable, onRestored, borrowed, temporary };
}

describe("text typed while the core changes it", () => {
  it("does not raise the revision by itself", () => {
    const { drafts } = setup();
    drafts.push(KEY, "a", 0);
    drafts.push(KEY, "ab", 0);
    expect(drafts.read(KEY)).toMatchObject({ text: "ab", revision: 0 });
  });

  it("keeps what was typed after the text that was sent", () => {
    const { drafts } = setup();
    drafts.push(KEY, "Fix it", 0);
    drafts.replaceText(KEY, (current) => withoutSentText(current, "Fix it"));
    // The field had not heard of the send when this was typed.
    drafts.push(KEY, "Fix it and test", 0);
    expect(drafts.read(KEY)).toMatchObject({ text: " and test", revision: 2 });
    // Nor of the correction, when this followed.
    drafts.push(KEY, "Fix it and test again", 0);
    expect(drafts.read(KEY).text).toBe(" and test again");
    // An echo of the sent text itself changes nothing.
    const other = setup().drafts;
    other.push(KEY, "Fix it", 0);
    other.replaceText(KEY, (current) => withoutSentText(current, "Fix it"));
    other.push(KEY, "Fix it", 0);
    expect(other.read(KEY)).toMatchObject({ text: "", revision: 1 });
  });

  it("puts a failed message in front of newer typing", () => {
    const { drafts } = setup();
    drafts.push(KEY, "newer", 0);
    drafts.restore(KEY, { prompt: "failed", attachments: [] });
    const { text, revision } = drafts.read(KEY);
    expect(text.indexOf("failed")).toBeLessThan(text.indexOf("newer"));
    expect(revision).toBe(1);
  });

  it("ignores a revision it never gave out", () => {
    const { drafts } = setup();
    drafts.push(KEY, "from another life", 7);
    expect(drafts.read(KEY).text).toBe("");
  });
});

describe("stored drafts", () => {
  it("are written after a pause and read back in front of early typing", async () => {
    const first = setup();
    first.drafts.start();
    await vi.advanceTimersByTimeAsync(0);
    first.drafts.push(KEY, "Half", 0);
    expect(first.storage.has(STORED)).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    const second = setup(Object.fromEntries(first.storage));
    second.drafts.push(KEY, "typed at once", 0);
    second.drafts.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(second.drafts.read(KEY).text).toContain("Half");
    expect(second.drafts.read(KEY).text).toContain("typed at once");
  });

  it("include what was typed while a slow store was still loading", async () => {
    const { drafts, storage } = setup();
    drafts.push(KEY, "early", 0);
    await vi.advanceTimersByTimeAsync(500);
    drafts.start();
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).toContain("early");
  });

  it("leave out a queued message being edited until it is the person's own", async () => {
    const { drafts, storage, borrowed } = setup();
    drafts.start();
    borrowed.add(KEY);
    drafts.push(KEY, "from the queue", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).not.toContain("from the queue");
    borrowed.delete(KEY);
    drafts.saveSoon();
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).toContain("from the queue");
  });

  it("never hold a temporary chat's, until it is kept", async () => {
    const { drafts, storage, temporary } = setup();
    drafts.start();
    temporary.set(KEY, true);
    drafts.push(KEY, "a secret", 0);
    drafts.leave(KEY, "m1", { prompt: "sent secret", attachments: [] });
    drafts.push("other", "ordinary", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(drafts.read(KEY).text).toBe("a secret");
    expect(storage.get(STORED)).toContain("ordinary");
    expect(storage.get(STORED)).not.toContain("secret");
    // Its machine deleted it: nobody knows it any more, and it is still not written.
    temporary.set(KEY, null);
    drafts.push(KEY, "a secret still", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).not.toContain("secret");
    temporary.set(KEY, false);
    drafts.recheckStorage();
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).toContain("a secret still");
  });

  it("lose one whose chat turns out to be temporary", async () => {
    const { drafts, storage, temporary } = setup({
      [STORED]: JSON.stringify({ [KEY]: { text: "a secret" } }),
    });
    temporary.set(KEY, null);
    await drafts.whenLoaded();
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).toContain("a secret");
    temporary.set(KEY, true);
    drafts.recheckStorage();
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED) ?? "").not.toContain("secret");
  });

  it("bring back a message that was never handed over, and only that", async () => {
    const first = setup();
    first.drafts.start();
    first.drafts.leave(KEY, "m1", { prompt: "waiting", attachments: [] });
    first.drafts.leave(KEY, "m2", { prompt: "gone out", attachments: [] });
    first.drafts.delivered(KEY, "m2");
    first.drafts.push(KEY, "typed after", 0);
    await vi.advanceTimersByTimeAsync(500);
    const { drafts } = setup(Object.fromEntries(first.storage));
    await drafts.whenLoaded();
    const { text } = drafts.read(KEY);
    expect(text).not.toContain("gone out");
    expect(text.indexOf("waiting")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("waiting")).toBeLessThan(text.indexOf("typed after"));
  });

  it("make room for what was typed before they could be read", async () => {
    const stored = Object.fromEntries(
      Array.from({ length: 64 }, (_, index) => [`chat-${index}`, { text: `old ${index}` }]),
    );
    const { drafts, storage, unreadable } = setup({ [STORED]: JSON.stringify(stored) });
    unreadable.add(STORED);
    await drafts.whenLoaded();
    drafts.push(KEY, "typed meanwhile", 0);
    unreadable.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(JSON.parse(storage.get(STORED)!)[KEY]).toMatchObject({ text: "typed meanwhile" });
  });

  it("stay out of a queued message being edited, and in storage", async () => {
    const { drafts, storage, unreadable, borrowed } = setup({
      [STORED]: JSON.stringify({ [KEY]: { text: "half a thought" } }),
    });
    unreadable.add(STORED);
    await drafts.whenLoaded();
    borrowed.add(KEY);
    drafts.push(KEY, "from the queue", 0);
    unreadable.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(drafts.read(KEY).text).toBe("from the queue");
    // The edit was cancelled.
    drafts.replaceText(KEY, () => "");
    borrowed.delete(KEY);
    await vi.advanceTimersByTimeAsync(1_000);
    const next = setup(Object.fromEntries(storage));
    await next.drafts.whenLoaded();
    expect(next.drafts.read(KEY).text).toBe("half a thought");
  });

  it("do not overwrite storage before they were read", async () => {
    const { drafts, storage, unreadable } = setup({
      [STORED]: JSON.stringify({ other: { text: "kept" } }),
    });
    unreadable.add(STORED);
    drafts.push(KEY, "early", 0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(JSON.parse(storage.get(STORED)!)).toEqual({ other: { text: "kept" } });
    expect(await drafts.whenLoaded()).toBe(false);
    expect(drafts.isLoaded()).toBe(true);
    expect(drafts.isUnreadable()).toBe(true);

    // The next change reads again first, and storage then has both.
    unreadable.clear();
    drafts.push(KEY, "early and late", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(drafts.isUnreadable()).toBe(false);
    expect(drafts.read("other").text).toBe("kept");
    expect(JSON.parse(storage.get(STORED)!)).toMatchObject({
      other: { text: "kept" },
      [KEY]: { text: "early and late" },
    });
  });

  it("join what was typed once a read that failed works again", async () => {
    const { drafts, storage, unreadable } = setup({
      [STORED]: JSON.stringify({ [KEY]: { text: "stored" } }),
    });
    unreadable.add(STORED);
    drafts.start();
    await vi.advanceTimersByTimeAsync(0);
    drafts.push(KEY, "typed", 0);
    unreadable.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    const { text, revision } = drafts.read(KEY);
    expect(text.indexOf("stored")).toBeGreaterThanOrEqual(0);
    expect(text.indexOf("stored")).toBeLessThan(text.indexOf("typed"));
    // The field has to take the text over.
    expect(revision).toBeGreaterThan(0);
    expect(storage.get(STORED)).toContain("stored");
  });

  it("stay removed when they were removed before they could be read", async () => {
    const { drafts, storage, unreadable } = setup({
      [STORED]: JSON.stringify({ [KEY]: { text: "theirs" }, other: { text: "kept" } }),
    });
    unreadable.add(STORED);
    await drafts.whenLoaded();
    drafts.removeMatching((key) => key === KEY);
    drafts.push(KEY, "written after", 0);
    unreadable.clear();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(drafts.read(KEY).text).toBe("written after");
    expect(storage.get(STORED)).not.toContain("theirs");
    expect(storage.get(STORED)).toContain("kept");
  });

  it("are replaced when nobody can make sense of them, and the log does not quote them", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const { drafts, storage } = setup({ [STORED]: '{"my secret' });
    expect(await drafts.whenLoaded()).toBe(true);
    drafts.push(KEY, "new", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(JSON.parse(storage.get(STORED)!)).toMatchObject({ [KEY]: { text: "new" } });
    expect(warn).toHaveBeenCalledOnce();
    expect(JSON.stringify(warn.mock.calls)).not.toContain("secret");
    warn.mockRestore();
  });

  it("keep a file that never uploaded and is gone as one to attach again", async () => {
    const attachments = [
      { type: "file", id: "f1", name: "log.txt", mimeType: "text/plain", sizeBytes: 10 },
    ];
    const { drafts, onRestored } = setup({
      [STORED]: JSON.stringify({ [KEY]: { text: "", attachments } }),
    });
    await drafts.whenLoaded();
    expect(drafts.read(KEY).attachments).toMatchObject([
      { id: "f1", uploadState: "needsReattach" },
    ]);
    expect(onRestored).toHaveBeenCalledOnce();
  });
});
