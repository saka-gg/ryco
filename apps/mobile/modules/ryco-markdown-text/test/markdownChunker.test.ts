import type { MarkdownNode } from "react-native-nitro-markdown/headless";
import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  clearRenderedMarkdownChunksForTests,
  createIncrementalMarkdownParser,
  createMarkdownChunker,
  readRenderedMarkdownChunks,
  rememberRenderedMarkdownChunks,
  type MarkdownChunk,
} from "../src/markdownChunker";

/**
 * A small stand-in for the native parser: headings, fenced code blocks and paragraphs separated
 * by blank lines, with source offsets. It counts the characters it was given.
 */
function createFakeParser() {
  const counter = { characters: 0, calls: 0 };
  const parse = (markdown: string): MarkdownNode => {
    counter.characters += markdown.length;
    counter.calls += 1;
    const children: MarkdownNode[] = [];
    const lines = markdown.split("\n");
    let offset = 0;
    let index = 0;
    const lineEnd = (at: number) => offset + (lines[at]?.length ?? 0);
    while (index < lines.length) {
      const line = lines[index]!;
      if (line.trim() === "") {
        offset += line.length + 1;
        index += 1;
        continue;
      }
      const beg = offset;
      if (line.startsWith("```")) {
        const body: string[] = [];
        let end = lineEnd(index);
        offset += line.length + 1;
        index += 1;
        while (index < lines.length && !lines[index]!.startsWith("```")) {
          body.push(lines[index]!);
          end = lineEnd(index);
          offset += lines[index]!.length + 1;
          index += 1;
        }
        if (index < lines.length) {
          end = lineEnd(index);
          offset += lines[index]!.length + 1;
          index += 1;
        }
        children.push({ type: "code_block", beg, end, content: body.join("\n") });
        continue;
      }
      if (line.startsWith("#")) {
        const end = lineEnd(index);
        children.push({
          type: "heading",
          level: 2,
          beg,
          end,
          children: [{ type: "text", beg: beg + 3, end, content: line.slice(3) }],
        });
        offset += line.length + 1;
        index += 1;
        continue;
      }
      const text: string[] = [];
      let end = beg;
      while (index < lines.length && lines[index]!.trim() !== "") {
        text.push(lines[index]!);
        end = lineEnd(index);
        offset += lines[index]!.length + 1;
        index += 1;
      }
      children.push({
        type: "paragraph",
        beg,
        end,
        children: [{ type: "text", beg, end, content: text.join(" ") }],
      });
    }
    return { type: "document", beg: 0, end: markdown.length, children };
  };
  return { parse, counter };
}

function reply(blocks: number): string {
  const parts: string[] = [];
  for (let block = 0; block < blocks; block += 1) {
    if (block % 5 === 0) parts.push(`## Section ${block}`);
    if (block % 7 === 3) {
      parts.push("```ts\nconst value = 1;\n\nexport { value };\n```");
    } else {
      parts.push(`Paragraph ${block} explains a step of the change in a sentence or two.`);
    }
  }
  return `${parts.join("\n\n")}\n`;
}

/** The text a stream of `size`-character deltas shows, one version per delta. */
function streamed(text: string, size: number): string[] {
  const versions: string[] = [];
  for (let end = size; end < text.length; end += size) versions.push(text.slice(0, end));
  versions.push(text);
  return versions;
}

describe("createIncrementalMarkdownParser", () => {
  it("returns the blocks a whole parse returns for every streamed version", () => {
    const text = reply(40);
    const whole = createFakeParser();
    const incremental = createFakeParser();
    const parse = createIncrementalMarkdownParser(incremental.parse);
    for (const version of streamed(text, 17)) {
      expect(parse(version).children).toEqual(whole.parse(version).children);
    }
  });

  it("parses a streamed reply in time linear in its length", () => {
    // Before: every delta parsed the whole text, ~n²/(2·delta) characters (about 170× the length
    // of this 9 KB reply in 24-character deltas).
    const text = reply(120);
    const whole = createFakeParser();
    const incremental = createFakeParser();
    const parse = createIncrementalMarkdownParser(incremental.parse);
    for (const version of streamed(text, 24)) {
      whole.parse(version);
      parse(version);
    }
    expect(whole.counter.characters).toBeGreaterThan(text.length * 100);
    expect(incremental.counter.characters).toBeLessThan(text.length * 5);
  });

  it("starts over for a text that is not a continuation", () => {
    const fake = createFakeParser();
    const parse = createIncrementalMarkdownParser(fake.parse);
    parse("First.\n\nSecond.\n\nThird");
    expect(parse("Other.\n\nText").children).toEqual(fake.parse("Other.\n\nText").children);
  });
});

describe("createMarkdownChunker", () => {
  it("keeps finished chunks as the same objects while the last one grows", () => {
    const fake = createFakeParser();
    const chunks = createMarkdownChunker(fake.parse, []);
    const text = reply(30);
    let previous: ReadonlyArray<MarkdownChunk> = [];
    let rerenderedChunks = 0;
    for (const version of streamed(text, 24)) {
      const next = chunks(version);
      const byKey = new Map(previous.map((chunk) => [chunk.key, chunk]));
      rerenderedChunks += next.filter((chunk) => byKey.get(chunk.key) !== chunk).length;
      // A chunk's key never changes while its text grows, so its view never mounts again.
      for (const chunk of previous.slice(0, -1)) {
        expect(next.some((candidate) => candidate.key === chunk.key)).toBe(true);
      }
      previous = next;
    }
    const versions = streamed(text, 24).length;
    // About one chunk per delta (the growing one) plus one per finished block.
    expect(rerenderedChunks).toBeLessThan(versions + 60);
  });
});

describe("rendered markdown chunks", () => {
  beforeEach(() => {
    clearRenderedMarkdownChunksForTests();
  });

  it("keeps one entry per view however often its text changes", () => {
    let last: string | null = null;
    for (const version of streamed(reply(10), 10)) {
      rememberRenderedMarkdownChunks(version, [], last);
      last = version;
    }
    expect(readRenderedMarkdownChunks(reply(10))).toEqual([]);
    expect(readRenderedMarkdownChunks(reply(10).slice(0, 10))).toBeUndefined();
  });

  it("drops the least recently used entries past its character budget", () => {
    const big = "x".repeat(600_000);
    rememberRenderedMarkdownChunks(`a${big}`, []);
    rememberRenderedMarkdownChunks(`b${big}`, []);
    readRenderedMarkdownChunks(`a${big}`);
    rememberRenderedMarkdownChunks(`c${big}`, []);
    expect(readRenderedMarkdownChunks(`a${big}`)).toBeDefined();
    expect(readRenderedMarkdownChunks(`b${big}`)).toBeUndefined();
  });
});
