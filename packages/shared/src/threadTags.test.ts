import {
  THREAD_TAG_MAX_LENGTH,
  THREAD_TAGS_MAX_PER_THREAD,
  ThreadTag,
} from "@ryco/contracts/thread-tags";
import { Schema } from "effect";
import { describe, expect, it } from "vite-plus/test";

import {
  collectThreadTags,
  hasThreadTag,
  parseThreadTagInput,
  setThreadTag,
  threadMatchesTagFilter,
} from "./threadTags.ts";

describe("parseThreadTagInput", () => {
  it("trims and collapses inner whitespace", () => {
    expect(parseThreadTagInput("  client   work\t ")).toEqual({ ok: true, tag: "client work" });
  });

  it("refuses empty, too long and multi-line text", () => {
    expect(parseThreadTagInput("   ")).toEqual({ ok: false, reason: "empty" });
    expect(parseThreadTagInput("x".repeat(THREAD_TAG_MAX_LENGTH + 1))).toEqual({
      ok: false,
      reason: "too-long",
    });
    expect(parseThreadTagInput("one\ntwo")).toEqual({ ok: false, reason: "multiline" });
    expect(parseThreadTagInput("bell\u0007")).toEqual({ ok: false, reason: "multiline" });
  });

  it("accepts exactly what the command schema accepts", () => {
    const decode = Schema.decodeUnknownOption(ThreadTag);
    for (const input of ["demo", "x".repeat(THREAD_TAG_MAX_LENGTH), "Client Work", "émoji ✨"]) {
      const parsed = parseThreadTagInput(input);
      expect(parsed.ok).toBe(true);
      if (parsed.ok) expect(decode(parsed.tag)._tag).toBe("Some");
    }
  });
});

describe("setThreadTag", () => {
  it("adds a tag once, whatever its case, keeping the first spelling", () => {
    const added = setThreadTag(undefined, "Demo", true);
    expect(added).toEqual({ ok: true, changed: true, tags: ["Demo"] });
    expect(setThreadTag(["Demo"], "demo", true)).toEqual({
      ok: true,
      changed: false,
      tags: ["Demo"],
    });
  });

  it("removes a tag case-insensitively and ignores one the thread lacks", () => {
    expect(setThreadTag(["Demo", "private"], "DEMO", false)).toEqual({
      ok: true,
      changed: true,
      tags: ["private"],
    });
    expect(setThreadTag(["private"], "demo", false)).toEqual({
      ok: true,
      changed: false,
      tags: ["private"],
    });
  });

  it("refuses a tag past the per-thread limit but still removes", () => {
    const full = Array.from({ length: THREAD_TAGS_MAX_PER_THREAD }, (_, index) => `t${index}`);
    expect(setThreadTag(full, "one more", true)).toEqual({ ok: false, reason: "limit" });
    expect(setThreadTag(full, "T0", true)).toEqual({ ok: true, changed: false, tags: full });
    const removed = setThreadTag(full, "t0", false);
    expect(removed.ok && removed.tags.length).toBe(THREAD_TAGS_MAX_PER_THREAD - 1);
  });
});

describe("tag matching", () => {
  it("matches every filter tag case-insensitively", () => {
    expect(threadMatchesTagFilter(["Demo", "private"], ["demo"])).toBe(true);
    expect(threadMatchesTagFilter(["Demo"], ["demo", "private"])).toBe(false);
    expect(threadMatchesTagFilter(undefined, ["demo"])).toBe(false);
    expect(threadMatchesTagFilter(undefined, [])).toBe(true);
    expect(hasThreadTag(["Demo"], " demo ")).toBe(true);
  });

  it("collects tags once per key, most used first", () => {
    expect(
      collectThreadTags([
        { tags: ["beta", "Alpha"] },
        { tags: ["alpha", "ALPHA"] },
        { tags: undefined },
        { tags: ["Gamma"] },
      ]),
    ).toEqual([
      { tag: "Alpha", count: 2 },
      { tag: "beta", count: 1 },
      { tag: "Gamma", count: 1 },
    ]);
  });
});
