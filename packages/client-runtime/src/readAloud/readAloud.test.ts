import { describe, expect, it } from "vite-plus/test";

import { createReadAloudPlayer, type ReadAloudEngine } from "./player.ts";
import {
  READ_ALOUD_SEGMENT_MAX_CHARS,
  speakableParagraphs,
  speakableSegments,
} from "./speakable.ts";

describe("speakableParagraphs", () => {
  const reply = [
    "## Summary",
    "",
    "I fixed **the login** in `auth.ts`, see [the PR](https://github.com/o/r/pull/1).",
    "",
    "```ts",
    "const a = 1;",
    "```",
    "",
    "- First item",
    "- [x] Done item",
    "",
    "| Name | Value |",
    "| --- | --- |",
    "| a | 1 |",
    "",
    "Docs: https://www.example.com/path",
  ].join("\n");

  it("reads prose, headings, lists and tables without markdown syntax or code", () => {
    expect(speakableParagraphs(reply, { skipCode: true })).toEqual([
      "Summary",
      "I fixed the login in auth.ts, see the PR.",
      "First item",
      "Done item",
      "Name, Value",
      "a, 1",
      "Docs: link to example.com",
    ]);
  });

  it("reads code blocks when asked to", () => {
    expect(speakableParagraphs(reply, { skipCode: false })).toContain("const a = 1;");
  });
});

describe("speakableSegments", () => {
  it("joins short sentences and splits long ones under the limit", () => {
    const long = `${"word ".repeat(80).trim()}.`;
    const segments = speakableSegments(`One. Two.\n\n${long}`, { skipCode: true, locale: "en" });
    expect(segments[0]).toBe("One. Two.");
    expect(segments.length).toBeGreaterThan(2);
    for (const segment of segments) {
      expect(segment.length).toBeLessThanOrEqual(READ_ALOUD_SEGMENT_MAX_CHARS);
    }
    expect(segments.slice(1).join(" ")).toBe(long);
  });
});

function fakeEngine() {
  const spoken: Array<{ text: string; end: () => void; error: () => void; cancelled: boolean }> =
    [];
  const engine: ReadAloudEngine = {
    speak: (text, _options, events) => {
      const entry = { text, end: events.onEnd, error: events.onError, cancelled: false };
      spoken.push(entry);
      return {
        cancel: () => {
          entry.cancelled = true;
        },
      };
    },
    pause: () => undefined,
    resume: () => undefined,
  };
  return { engine, spoken };
}

describe("createReadAloudPlayer", () => {
  it("reads segments in order, toggles off, and ignores a cancelled utterance's end", () => {
    const { engine, spoken } = fakeEngine();
    const player = createReadAloudPlayer({ engine, settings: () => ({ rate: 1, voice: "" }) });
    player.play("m1", ["a", "b"]);
    expect(player.getSnapshot()).toMatchObject({ status: "speaking", key: "m1", segment: 0 });
    spoken[0]!.end();
    expect(spoken.map((entry) => entry.text)).toEqual(["a", "b"]);
    player.pause();
    expect(player.getSnapshot().status).toBe("paused");
    player.resume();
    player.toggle("m1", () => ["unused"]);
    expect(spoken[1]!.cancelled).toBe(true);
    expect(player.getSnapshot().status).toBe("idle");
    spoken[1]!.end();
    expect(spoken).toHaveLength(2);
  });

  it("switches replies and reports engine failures", () => {
    const { engine, spoken } = fakeEngine();
    const player = createReadAloudPlayer({ engine, settings: () => ({ rate: 1.5, voice: "v" }) });
    player.toggle("m1", () => ["a", "b"]);
    player.toggle("m2", () => ["c"]);
    expect(spoken[0]!.cancelled).toBe(true);
    expect(player.getSnapshot()).toMatchObject({ key: "m2", total: 1 });
    spoken[1]!.error();
    expect(player.getSnapshot().status).toBe("idle");
    expect(player.getSnapshot().error).not.toBeNull();
    player.skip(1);
    expect(spoken).toHaveLength(2);
  });
});
