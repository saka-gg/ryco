import type { MarkdownNode } from "react-native-nitro-markdown/headless";

import { markdownStablePrefixEnd } from "./markdownStablePrefix";
import {
  nativeMarkdownDocumentChunks,
  nativeMarkdownDocumentRuns,
  type NativeMarkdownDocumentChunk,
  type NativeMarkdownTextRun,
} from "./nativeMarkdownText";
import type { SelectableMarkdownSkill } from "./SelectableMarkdownText.types";

/** Parses a markdown text into a document whose node offsets are relative to that text. */
export type MarkdownBlockParser = (markdown: string) => MarkdownNode;

export type MarkdownChunk =
  | (NativeMarkdownDocumentChunk & { readonly kind: "rich" })
  | (NativeMarkdownDocumentChunk & {
      readonly kind: "selectable";
      readonly runs: ReadonlyArray<NativeMarkdownTextRun>;
    });

function shiftOffsets(node: MarkdownNode, by: number): MarkdownNode {
  const children = node.children?.map((child) => shiftOffsets(child, by));
  return {
    ...node,
    ...(node.beg === undefined ? {} : { beg: node.beg + by }),
    ...(node.end === undefined ? {} : { end: node.end + by }),
    ...(children ? { children } : {}),
  };
}

function parseBlocksAt(
  parse: MarkdownBlockParser,
  markdown: string,
  offset: number,
): ReadonlyArray<MarkdownNode> {
  const children = parse(markdown).children ?? [];
  return offset === 0 ? children : children.map((child) => shiftOffsets(child, offset));
}

/**
 * Parses successive versions of one growing markdown text (a streaming reply) into documents.
 * The finished blocks (`markdownStablePrefixEnd`) are parsed once and kept, with their node
 * objects, so each version parses only the blocks finished since the last one plus the open tail.
 * Any other text (an edit, a recycled row showing another message) starts over.
 */
export function createIncrementalMarkdownParser(parse: MarkdownBlockParser) {
  let frozenText = "";
  let frozen: ReadonlyArray<MarkdownNode> = [];

  return (markdown: string): MarkdownNode => {
    if (!markdown.startsWith(frozenText)) {
      frozenText = "";
      frozen = [];
    }
    const end = markdownStablePrefixEnd(markdown, frozenText.length);
    if (end === 0) {
      frozenText = "";
      frozen = [];
      return parse(markdown);
    }
    if (end > frozenText.length) {
      frozen = [
        ...frozen,
        ...parseBlocksAt(parse, markdown.slice(frozenText.length, end), frozenText.length),
      ];
      frozenText = markdown.slice(0, end);
    }
    const tail = end < markdown.length ? parseBlocksAt(parse, markdown.slice(end), end) : [];
    return {
      type: "document",
      beg: 0,
      end: markdown.length,
      children: tail.length === 0 ? [...frozen] : [...frozen, ...tail],
    };
  };
}

function sameChunkContent(previous: MarkdownChunk, next: NativeMarkdownDocumentChunk): boolean {
  if (previous.kind !== next.kind) {
    return false;
  }
  if (previous.kind === "rich") {
    return previous.node === next.node;
  }
  const previousChildren = previous.node.children ?? [];
  const nextChildren = next.node.children ?? [];
  return (
    previousChildren.length === nextChildren.length &&
    previousChildren.every((child, index) => child === nextChildren[index])
  );
}

/**
 * Turns successive versions of one markdown text into render chunks. A chunk whose blocks are the
 * same node objects as last time is returned as the same object, so the views drawing finished
 * blocks of a streaming reply skip rendering while its last block grows.
 */
export function createMarkdownChunker(
  parse: MarkdownBlockParser,
  skills: ReadonlyArray<SelectableMarkdownSkill>,
) {
  const parseIncrementally = createIncrementalMarkdownParser(parse);
  let previous = new Map<string, MarkdownChunk>();

  return (markdown: string): ReadonlyArray<MarkdownChunk> => {
    const chunks = nativeMarkdownDocumentChunks(parseIncrementally(markdown)).map(
      (chunk): MarkdownChunk => {
        const earlier = previous.get(chunk.key);
        if (earlier && sameChunkContent(earlier, chunk)) {
          return earlier;
        }
        return chunk.kind === "selectable"
          ? { ...chunk, kind: "selectable", runs: nativeMarkdownDocumentRuns(chunk.node, skills) }
          : { ...chunk, kind: "rich" };
      },
    );
    previous = new Map(chunks.map((chunk) => [chunk.key, chunk]));
    return chunks;
  };
}

const RENDERED_CACHE_CHARACTER_BUDGET = 1_500_000;
const renderedChunks = new Map<string, ReadonlyArray<MarkdownChunk>>();
let renderedCharacters = 0;

/**
 * Chunks of texts drawn before, so a message row that mounts again (scrolled back into view,
 * reopened thread) does not parse its markdown again. Bounded by the characters of markdown held,
 * least recently used first out.
 */
export function readRenderedMarkdownChunks(key: string): ReadonlyArray<MarkdownChunk> | undefined {
  const chunks = renderedChunks.get(key);
  if (chunks) {
    renderedChunks.delete(key);
    renderedChunks.set(key, chunks);
  }
  return chunks;
}

/**
 * Remembers `key`'s chunks; `replacing` is the entry the same view wrote before, dropped so a
 * view holds one entry however often its text changes.
 */
export function rememberRenderedMarkdownChunks(
  key: string,
  chunks: ReadonlyArray<MarkdownChunk>,
  replacing: string | null = null,
): void {
  if (replacing !== null && replacing !== key) {
    forget(replacing);
  }
  forget(key);
  if (key.length > RENDERED_CACHE_CHARACTER_BUDGET) {
    return;
  }
  renderedChunks.set(key, chunks);
  renderedCharacters += key.length;
  for (const oldest of renderedChunks.keys()) {
    if (renderedCharacters <= RENDERED_CACHE_CHARACTER_BUDGET) {
      break;
    }
    forget(oldest);
  }
}

function forget(key: string): void {
  if (renderedChunks.delete(key)) {
    renderedCharacters -= key.length;
  }
}

export function clearRenderedMarkdownChunksForTests(): void {
  renderedChunks.clear();
  renderedCharacters = 0;
}
