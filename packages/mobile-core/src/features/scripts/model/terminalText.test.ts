import { describe, expect, it } from "vite-plus/test";

import { createTerminalText, TERMINAL_TEXT_MAX_LINES } from "./terminalText.ts";

const shown = (...output: string[]) => {
  const text = createTerminalText();
  for (const part of output) text.write(part);
  return text.read().map((line) => line.text);
};

describe("terminal output as text", () => {
  it("drops colours, titles and other sequences", () => {
    expect(
      shown("\u001b]0;title\u0007\u001b[1;32mok\u001b[0m done\r\n\u001b(B\u001b7next\u001b8"),
    ).toEqual(["ok done", "next"]);
  });

  it("reads a sequence that arrives in two parts", () => {
    expect(shown("a\u001b[3", "1mb\u001b", "[0mc\u001b]0;ti", "tle\u001b\\d")).toEqual(["abcd"]);
  });

  it("shows only the last state of a line that is written over", () => {
    expect(shown("10%\r50%\r100%\r\n", "loading\r\u001b[Kready")).toEqual(["100%", "ready"]);
    expect(shown("one\r\ntwo\r\n\u001b[2A\u001b[2Kdone\r\n")).toEqual(["done", "two"]);
    expect(shown("ab\b\bcd\te")).toEqual(["cd      e"]);
  });

  it("starts over when the screen is cleared", () => {
    expect(shown("old\r\n\u001b[2J\u001b[Hnew")).toEqual(["new"]);
  });

  it("keeps the newest lines and gives none a new id", () => {
    const text = createTerminalText();
    for (let index = 0; index < TERMINAL_TEXT_MAX_LINES + 10; index += 1) {
      text.write(`line ${index}\r\n`);
    }
    const before = text.read();
    expect(text.isCut()).toBe(true);
    expect(before.at(-1)?.text).toBe(`line ${TERMINAL_TEXT_MAX_LINES + 9}`);
    text.write("one more");
    const after = text.read();
    expect(after.at(-2)).toBe(before.at(-1));
    expect(new Set(after.map(({ id }) => id)).size).toBe(after.length);
  });
});
