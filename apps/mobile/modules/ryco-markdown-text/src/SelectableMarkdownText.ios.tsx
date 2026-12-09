import { memo, useMemo, useRef } from "react";
import { View } from "react-native";
import { parseMarkdownWithOptions } from "react-native-nitro-markdown/headless";

import {
  createMarkdownChunker,
  readRenderedMarkdownChunks,
  rememberRenderedMarkdownChunks,
  type MarkdownChunk,
} from "./markdownChunker";
import {
  nativeMarkdownChunkSpacing,
  nativeMarkdownWithPreservedSoftBreaks,
} from "./nativeMarkdownText";
import { NativeMarkdownBlock } from "./NativeMarkdownBlock.ios";
import { NativeMarkdownSelectableText } from "./NativeMarkdownSelectableText.ios";
import type {
  SelectableMarkdownSkill,
  SelectableMarkdownTextProps,
} from "./SelectableMarkdownText.types";

const EMPTY_SKILLS: ReadonlyArray<SelectableMarkdownSkill> = [];

export type {
  MarkdownCodeHighlighter,
  MarkdownHighlightedToken,
  NativeMarkdownTextStyle,
  SelectableMarkdownSkill,
  SelectableMarkdownTextProps,
} from "./SelectableMarkdownText.types";

export function hasNativeSelectableMarkdownText(): boolean {
  return true;
}

const PARSER_OPTIONS = { gfm: true, html: true, math: false } as const;

function parseDocument(markdown: string) {
  return parseMarkdownWithOptions(markdown, PARSER_OPTIONS);
}

function parseDocumentPreservingSoftBreaks(markdown: string) {
  return nativeMarkdownWithPreservedSoftBreaks(parseMarkdownWithOptions(markdown, PARSER_OPTIONS));
}

type Chunker = {
  readonly preserveSoftBreaks: boolean;
  readonly skills: ReadonlyArray<SelectableMarkdownSkill>;
  readonly chunks: (markdown: string) => ReadonlyArray<MarkdownChunk>;
  /** The rendered-chunks cache entry this view wrote last. */
  cacheKey: string | null;
};

/**
 * The view's chunks. A row mounting again with text drawn before reads them from the rendered
 * cache; a growing text (a streaming reply) goes through this view's own chunker, which parses
 * only what changed and keeps unchanged chunks as the same objects. Each view keeps one cache
 * entry, so a streaming reply does not fill the cache with its intermediate versions.
 */
function useMarkdownChunks(
  markdown: string,
  preserveSoftBreaks: boolean,
  skills: ReadonlyArray<SelectableMarkdownSkill>,
): ReadonlyArray<MarkdownChunk> {
  const chunker = useRef<Chunker | null>(null);
  return useMemo(() => {
    const cacheKey =
      skills === EMPTY_SKILLS ? `${preserveSoftBreaks ? "b" : "s"}${markdown}` : null;
    const cached = cacheKey === null ? undefined : readRenderedMarkdownChunks(cacheKey);
    if (cached) {
      return cached;
    }
    let current = chunker.current;
    if (
      current === null ||
      current.preserveSoftBreaks !== preserveSoftBreaks ||
      current.skills !== skills
    ) {
      current = {
        preserveSoftBreaks,
        skills,
        chunks: createMarkdownChunker(
          preserveSoftBreaks ? parseDocumentPreservingSoftBreaks : parseDocument,
          skills,
        ),
        cacheKey: null,
      };
      chunker.current = current;
    }
    const chunks = current.chunks(markdown);
    if (cacheKey !== null) {
      rememberRenderedMarkdownChunks(cacheKey, chunks, current.cacheKey);
      current.cacheKey = cacheKey;
    }
    return chunks;
  }, [markdown, preserveSoftBreaks, skills]);
}

// A chunk's view renders again only when its chunk object changes: while a reply streams, only
// the growing last chunk does.
const MarkdownChunkView = memo(function MarkdownChunkView(props: {
  readonly chunk: MarkdownChunk;
  readonly paddingTop: number;
  readonly textStyle: SelectableMarkdownTextProps["textStyle"];
  readonly highlightCode: SelectableMarkdownTextProps["highlightCode"];
  readonly onLinkPress: SelectableMarkdownTextProps["onLinkPress"];
}) {
  const { chunk } = props;
  return (
    <View style={{ paddingTop: props.paddingTop }}>
      {chunk.kind === "rich" ? (
        <NativeMarkdownBlock
          node={chunk.node}
          textStyle={props.textStyle}
          highlightCode={props.highlightCode}
          onLinkPress={props.onLinkPress}
        />
      ) : (
        <NativeMarkdownSelectableText
          runs={chunk.runs}
          textStyle={props.textStyle}
          onLinkPress={props.onLinkPress}
        />
      )}
    </View>
  );
});

export function SelectableMarkdownText({
  markdown,
  skills = EMPTY_SKILLS,
  textStyle,
  highlightCode,
  preserveSoftBreaks = false,
  onLinkPress,
  marginTop = 0,
  marginBottom = 0,
}: SelectableMarkdownTextProps) {
  const chunks = useMarkdownChunks(markdown, preserveSoftBreaks, skills);

  return (
    // A percentage width here creates a cyclic intrinsic measurement inside
    // shrink-to-fit containers such as user-message bubbles. Yoga then gives
    // the native text node an unbounded second pass and the parent only clips
    // the resulting single-line width instead of reflowing it.
    <View style={{ flexShrink: 1, minWidth: 0, marginTop, marginBottom }}>
      {chunks.map((chunk, index) => (
        <MarkdownChunkView
          key={chunk.key}
          chunk={chunk}
          paddingTop={nativeMarkdownChunkSpacing(chunks[index - 1], chunk)}
          textStyle={textStyle}
          highlightCode={highlightCode}
          onLinkPress={onLinkPress}
        />
      ))}
    </View>
  );
}
