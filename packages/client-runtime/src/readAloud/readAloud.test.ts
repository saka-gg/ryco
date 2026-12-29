import { describe, expect, it } from "vite-plus/test";

import {
  createReadAloudController,
  isReadAloudKeyInThread,
  readAloudKey,
  type ReadAloudSettings,
} from "./controller.ts";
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

describe("speakableParagraphs, refined", () => {
  const speak = (markdown: string) =>
    speakableParagraphs(markdown, { skipCode: true, isRefined: true });

  it("leaves emoji out beside words and says one that stands alone", () => {
    expect(speak("## 🚀 Fertig\n\n- ✅ Tests laufen 👩🏽‍💻\n- 🇩🇪 Deutsch\n\n👍")).toEqual([
      "Fertig",
      "Tests laufen",
      "Deutsch",
      "👍",
    ]);
    expect(speak("| Build | ✅ |\n| --- | --- |\n| 1️⃣ Test | ❌ 2 |")).toEqual([
      "Build, ✅",
      "Test, 2",
    ]);
    expect(speak("Ryco™ © 2026, C# *5* → 7")).toEqual(["Ryco™ © 2026, C# 5 → 7"]);
  });

  it("says only the host of an address, in whatever language is around it", () => {
    expect(
      speak(
        "Siehe https://www.example.com/a?b=1 und <https://x.test/1>, the [docs](https://y.test).",
      ),
    ).toEqual(["Siehe example.com und x.test, the docs."]);
  });

  it("reads what is indented under a list item, but no code", () => {
    const markdown = [
      "1. First",
      "",
      "    More about it.",
      "",
      "    - Nested",
      "    ```sh",
      "    rm -rf build",
      "    ```",
      "",
      "After the list.",
      "",
      "    let code = 1",
    ].join("\n");
    expect(speak(markdown)).toEqual(["First", "More about it.", "Nested", "After the list."]);
    expect(speakableParagraphs(markdown, { skipCode: true })).not.toContain("More about it.");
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

describe("createReadAloudController", () => {
  const settingsOf = (overrides: Partial<ReadAloudSettings> = {}) => ({
    rate: 1.25,
    voice: "v",
    skipCode: true,
    ...overrides,
  });

  it("scopes reply keys to their thread", () => {
    const key = readAloudKey("env:thread-1", "m1");
    expect(isReadAloudKeyInThread(key, "env:thread-1")).toBe(true);
    expect(isReadAloudKeyInThread(key, "env:thread")).toBe(false);
    expect(isReadAloudKeyInThread(null, "env:thread-1")).toBe(false);
  });

  it("reads a reply with the current settings and toggles it off", () => {
    const { engine, spoken } = fakeEngine();
    let settings = settingsOf();
    const options: Array<{ rate: number; voice: string }> = [];
    const controller = createReadAloudController({
      engine: () => ({
        ...engine,
        speak: (text, speakOptions, events) => {
          options.push(speakOptions);
          return engine.speak(text, speakOptions, events);
        },
      }),
      settings: () => settings,
      locale: () => "en",
    });
    const reply = "Intro.\n\n```ts\nconst a = 1;\n```\n\nOutro.";
    const key = readAloudKey("env:t", "m1");
    controller.toggle(key, reply);
    expect(spoken.map((entry) => entry.text)).toEqual(["Intro."]);
    expect(options[0]).toEqual({ rate: 1.25, voice: "v" });
    settings = settingsOf({ rate: 2 });
    spoken[0]!.end();
    expect(spoken.map((entry) => entry.text)).toEqual(["Intro.", "Outro."]);
    expect(options[1]).toEqual({ rate: 2, voice: "v" });
    controller.toggle(key, reply);
    expect(controller.player().getSnapshot().status).toBe("idle");

    settings = settingsOf({ skipCode: false });
    controller.toggle(key, reply);
    expect(controller.player().getSnapshot().total).toBe(3);
  });

  it("stops only a reply of the thread being left, and makes no player to stop", () => {
    let made = 0;
    const { engine } = fakeEngine();
    const controller = createReadAloudController({
      engine: () => {
        made += 1;
        return engine;
      },
      settings: () => settingsOf(),
      locale: () => undefined,
    });
    controller.stop();
    controller.stopInThread("env:t");
    expect(made).toBe(0);
    controller.toggle(readAloudKey("env:t", "m1"), "Hello there.");
    controller.stopInThread("env:other");
    expect(controller.player().getSnapshot().status).toBe("speaking");
    controller.stopInThread("env:t");
    expect(controller.player().getSnapshot().status).toBe("idle");
    expect(made).toBe(1);
  });
});
