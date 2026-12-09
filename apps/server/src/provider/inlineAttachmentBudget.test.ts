import { PROVIDER_SEND_TURN_MAX_ATTACHMENTS } from "@ryco/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  CLAUDE_INLINE_ATTACHMENT_BUDGET,
  CODEX_INLINE_ATTACHMENT_BUDGET,
  splitInlineAttachments,
} from "./inlineAttachmentBudget.ts";

const MiB = 1024 * 1024;
const sized = (id: string, sizeBytes: number) => ({ id, sizeBytes });
const bytesOf = (entry: { sizeBytes: number }) => entry.sizeBytes;
const ids = (entries: ReadonlyArray<{ id: string }>) => entries.map((entry) => entry.id);

describe("splitInlineAttachments", () => {
  it("carries everything that fits, in order", () => {
    const split = splitInlineAttachments(
      [sized("a", 1 * MiB), sized("b", 2 * MiB)],
      bytesOf,
      CLAUDE_INLINE_ATTACHMENT_BUDGET,
    );
    expect(ids(split.inline)).toEqual(["a", "b"]);
    expect(split.notInline).toEqual([]);
  });

  it("leaves out what passes the byte budget, and still carries a later smaller one", () => {
    const split = splitInlineAttachments(
      [sized("a", 9 * MiB), sized("b", 9 * MiB), sized("c", 4 * MiB), sized("d", 2 * MiB)],
      bytesOf,
      { maxCount: 10, maxTotalBytes: 20 * MiB },
    );
    expect(ids(split.inline)).toEqual(["a", "b", "d"]);
    expect(ids(split.notInline)).toEqual(["c"]);
  });

  it("caps the count", () => {
    const split = splitInlineAttachments(
      Array.from({ length: 5 }, (_, index) => sized(`i${index}`, 1)),
      bytesOf,
      { maxCount: 3, maxTotalBytes: 100 },
    );
    expect(ids(split.inline)).toEqual(["i0", "i1", "i2"]);
    expect(ids(split.notInline)).toEqual(["i3", "i4"]);
  });

  it("keeps a full message of screenshots inline within each provider's request limit", () => {
    // Twenty 3 MiB Retina screenshots: 60 MiB raw, 80 MiB as base64.
    const screenshots = Array.from({ length: PROVIDER_SEND_TURN_MAX_ATTACHMENTS }, (_, index) =>
      sized(`shot-${index}`, 3 * MiB),
    );
    for (const [budget, base64Limit] of [
      [CLAUDE_INLINE_ATTACHMENT_BUDGET, 32_000_000],
      [CODEX_INLINE_ATTACHMENT_BUDGET, 50_000_000],
    ] as const) {
      const split = splitInlineAttachments(screenshots, bytesOf, budget);
      const inlineBytes = split.inline.reduce((total, entry) => total + entry.sizeBytes, 0);
      expect(Math.ceil(inlineBytes / 3) * 4).toBeLessThan(base64Limit);
      expect(split.inline.length + split.notInline.length).toBe(screenshots.length);
      expect(split.inline.length).toBeGreaterThan(0);
    }
  });
});
