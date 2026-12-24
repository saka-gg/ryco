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
  const drafts = createDrafts({
    kv: {
      getItem: async (key) => storage.get(key) ?? null,
      setItem: async (key, value) => void storage.set(key, value),
      removeItem: async (key) => void storage.delete(key),
    },
    lifecycle: { subscribe: () => () => undefined },
    isBorrowed: (key) => borrowed.has(key),
    onRestored,
  });
  return { drafts, storage, onRestored, borrowed };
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

  it("do not overwrite storage before they were read", async () => {
    const { drafts, storage } = setup({ [STORED]: JSON.stringify({ other: { text: "kept" } }) });
    drafts.push(KEY, "early", 0);
    await vi.advanceTimersByTimeAsync(500);
    expect(storage.get(STORED)).toContain("kept");
    expect(storage.get(STORED)).not.toContain("early");
  });

  it("say when they could not be read", async () => {
    expect(await setup({ [STORED]: "{" }).drafts.whenLoaded()).toBe(false);
    expect(await setup().drafts.whenLoaded()).toBe(true);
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
