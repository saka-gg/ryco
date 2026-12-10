// What read aloud says for an assistant reply: its markdown as plain sentences,
// with syntax, link targets and (optionally) code left out, cut into segments
// short enough for any speech engine. Chrome's synthesizer, for one, drops an
// utterance that runs much past fifteen seconds.

/** Longest segment handed to a speech engine, in characters. */
export const READ_ALOUD_SEGMENT_MAX_CHARS = 220;

export interface SpeakableOptions {
  /** Pass over fenced and indented code blocks instead of spelling them out. */
  readonly skipCode: boolean;
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;

function linkLabel(url: string): string {
  try {
    const host = new URL(url).hostname.replace(/^www\./, "");
    return host ? `link to ${host}` : "link";
  } catch {
    return "link";
  }
}

/** One line of markdown prose as spoken text. */
function speakInline(line: string): string {
  return (
    line
      // Images: their description, if any.
      .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
      // Links: their text; autolinks and bare URLs: where they go.
      .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
      .replace(/<(https?:\/\/[^>\s]+)>/g, (_, url: string) => linkLabel(url))
      .replace(/\bhttps?:\/\/[^\s)>\]]+/g, (url) => linkLabel(url))
      // Inline code keeps its text.
      .replace(/`+([^`]*)`+/g, "$1")
      // HTML tags.
      .replace(/<\/?[A-Za-z][^>]*>/g, "")
      // Emphasis and strikethrough markers.
      .replace(/(\*{1,3}|_{1,3}|~~)(\S(?:.*?\S)?)\1/g, "$2")
      // Inline math delimiters.
      .replace(/\$\$?([^$]+)\$\$?/g, "$1")
      // Footnote references.
      .replace(/\[\^[^\]]+\]/g, "")
      // Escapes.
      .replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1")
      .replace(/\s+/g, " ")
      .trim()
  );
}

/** A table row's cells, read as a list. */
function speakTableRow(line: string): string | null {
  const cells = line
    .trim()
    .replace(/^\|/, "")
    .replace(/\|$/, "")
    .split("|")
    .map((cell) => speakInline(cell));
  if (cells.every((cell) => /^:?-{2,}:?$/.test(cell) || cell.length === 0)) return null;
  return cells.filter((cell) => cell.length > 0).join(", ");
}

/**
 * The reply's paragraphs as spoken text, in order. Headings, list items and
 * table rows each make their own paragraph so they are read with a pause.
 */
export function speakableParagraphs(markdown: string, options: SpeakableOptions): string[] {
  const paragraphs: string[] = [];
  let current: string[] = [];
  const flush = () => {
    const text = current.join(" ").replace(/\s+/g, " ").trim();
    if (text.length > 0) paragraphs.push(text);
    current = [];
  };
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  let fence: string | null = null;
  let code: string[] = [];
  for (const raw of lines) {
    if (fence !== null) {
      if (raw.trim().startsWith(fence)) {
        if (!options.skipCode) {
          const text = code.join(" ").replace(/\s+/g, " ").trim();
          if (text) paragraphs.push(text);
        }
        fence = null;
        code = [];
      } else {
        code.push(raw);
      }
      continue;
    }
    const opening = FENCE.exec(raw);
    if (opening) {
      flush();
      fence = opening[1]!.slice(0, 3);
      continue;
    }
    // Display math fences and horizontal rules carry nothing to read.
    if (/^\s*(\$\$|\\\[|\\\])\s*$/.test(raw) || /^ {0,3}([-*_])( *\1){2,} *$/.test(raw)) {
      flush();
      continue;
    }
    if (raw.trim().length === 0) {
      flush();
      continue;
    }
    if (/^( {4}|\t)/.test(raw) && current.length === 0) {
      if (!options.skipCode) paragraphs.push(raw.trim());
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(raw)) {
      flush();
      const row = speakTableRow(raw);
      if (row) paragraphs.push(row);
      continue;
    }
    const heading = /^ {0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(raw);
    if (heading) {
      flush();
      current.push(speakInline(heading[1]!));
      flush();
      continue;
    }
    const item = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?(.*)$/.exec(raw);
    if (item) {
      flush();
      current.push(speakInline(item[1]!));
      continue;
    }
    current.push(speakInline(raw.replace(/^\s*>+\s?/, "")));
  }
  if (fence !== null && !options.skipCode) {
    const text = code.join(" ").replace(/\s+/g, " ").trim();
    if (text) paragraphs.push(text);
  }
  flush();
  return paragraphs;
}

function sentences(paragraph: string, locale: string | undefined): string[] {
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    const segmenter = new Segmenter(locale, { granularity: "sentence" });
    return Array.from(segmenter.segment(paragraph), (part) => part.segment.trim()).filter(
      (part) => part.length > 0,
    );
  }
  return (
    paragraph.match(/[^.!?。！？]+(?:[.!?。！？]+["')\]]*|$)/g)?.map((part) => part.trim()) ?? [
      paragraph,
    ]
  );
}

/** Cuts an over-long sentence at clause breaks, then spaces, then anywhere. */
function splitLong(sentence: string, max: number): string[] {
  if (sentence.length <= max) return [sentence];
  const parts: string[] = [];
  let rest = sentence;
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    const breakAt = Math.max(
      window.lastIndexOf(", "),
      window.lastIndexOf("; "),
      window.lastIndexOf(": "),
      window.lastIndexOf("、"),
      window.lastIndexOf("，"),
    );
    const at =
      breakAt > max / 3
        ? breakAt + 1
        : window.lastIndexOf(" ") > max / 3
          ? window.lastIndexOf(" ")
          : max;
    parts.push(rest.slice(0, at).trim());
    rest = rest.slice(at).trim();
  }
  if (rest.length > 0) parts.push(rest);
  return parts;
}

/**
 * The reply as segments to speak in order: whole sentences, short ones of a
 * paragraph joined, none longer than `READ_ALOUD_SEGMENT_MAX_CHARS`.
 */
export function speakableSegments(
  markdown: string,
  options: SpeakableOptions & { readonly locale?: string },
): string[] {
  const segments: string[] = [];
  for (const paragraph of speakableParagraphs(markdown, options)) {
    let pending = "";
    for (const sentence of sentences(paragraph, options.locale)) {
      for (const part of splitLong(sentence, READ_ALOUD_SEGMENT_MAX_CHARS)) {
        if (
          pending.length > 0 &&
          pending.length + 1 + part.length <= READ_ALOUD_SEGMENT_MAX_CHARS
        ) {
          pending = `${pending} ${part}`;
        } else {
          if (pending.length > 0) segments.push(pending);
          pending = part;
        }
      }
    }
    if (pending.length > 0) segments.push(pending);
  }
  return segments;
}
