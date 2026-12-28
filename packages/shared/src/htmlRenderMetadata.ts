import { isHiddenAt, MARK, MAX_MARKS_PER_CHARACTER } from "./hiddenCharacters.ts";
import type { ThemeAppearance } from "./themePalettes.ts";

/**
 * What a client keeps about a page it shows in a thread: its size, its title
 * and its answers to the page. The page's own side, its theme, its guides and
 * the reading of its requests, is in `htmlRender.ts`, which re-exports this and
 * which the thread loads with the first page.
 */

export const HTML_RENDER_TOOL_NAME = "ryco_html_render";
export const HTML_PREVIEW_TOOL_NAME = "ryco_html_preview";
export const HTML_RENDER_MIN_HEIGHT = 80;
export const HTML_RENDER_MAX_HEIGHT = 2000;
export const HTML_RENDER_MAX_TITLE_LENGTH = 200;
/** Upper bound on the `html` an agent passes to the tools, in UTF-16 code units. */
export const HTML_RENDER_MAX_HTML_CHARS = 512_000;
/** A stored page, local images inlined, may be at most this many bytes. */
export const HTML_RENDER_MAX_PAGE_BYTES = 25 * 1024 * 1024;
/** Each inlined local image may be at most this many bytes. */
export const HTML_RENDER_MAX_IMAGE_BYTES = 10 * 1024 * 1024;

/** What a client needs to size and label a render; carried on its attachment. */
export interface HtmlRenderMetadata {
  readonly title: string;
  /** The agent's frame height in CSS pixels, and the cap on any measured height. */
  readonly height: number;
  /**
   * `[width, contentHeight]` pairs the server measured at publish, ascending by
   * width. Absent when the preview browser was not installed yet.
   */
  readonly heights?: ReadonlyArray<readonly [width: number, height: number]>;
  /**
   * Small screenshots of the page's top, as `data:image/...;base64` URLs, in
   * Ryco's default dark and light themes. Absent when the preview browser was
   * not installed at publish.
   */
  readonly thumbnails?: HtmlRenderThumbnails;
}

export interface HtmlRenderThumbnails {
  readonly dark?: string;
  readonly light?: string;
}

/** Thumbnail width in CSS pixels; the server stores them at twice this. */
export const HTML_RENDER_THUMBNAIL_WIDTH = 240;
/** Thumbnail height cap in CSS pixels: the top of the page. */
export const HTML_RENDER_THUMBNAIL_MAX_HEIGHT = 150;
/** Each thumbnail data URL may be at most this many characters. */
export const HTML_RENDER_MAX_THUMBNAIL_CHARS = 48_000;
const THUMBNAIL_DATA_URL = /^data:image\/(?:webp|png|jpeg);base64,[A-Za-z0-9+/]+={0,2}$/;

function readThumbnails(value: unknown): HtmlRenderThumbnails | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const thumbnails: { dark?: string; light?: string } = {};
  for (const appearance of ["dark", "light"] as const) {
    const url = (value as Record<string, unknown>)[appearance];
    if (
      typeof url === "string" &&
      url.length <= HTML_RENDER_MAX_THUMBNAIL_CHARS &&
      THUMBNAIL_DATA_URL.test(url)
    ) {
      thumbnails[appearance] = url;
    }
  }
  return thumbnails.dark === undefined && thumbnails.light === undefined ? undefined : thumbnails;
}

/** The thumbnail that fits an appearance, else the other one. */
export function htmlRenderThumbnail(
  render: HtmlRenderMetadata,
  appearance: ThemeAppearance,
): string | undefined {
  const thumbnails = render.thumbnails;
  if (thumbnails === undefined) return undefined;
  return appearance === "light"
    ? (thumbnails.light ?? thumbnails.dark)
    : (thumbnails.dark ?? thumbnails.light);
}

/**
 * The reply column's width in the web timeline (`max-w-3xl` less the message
 * row's `px-1`). Agents preview at it, and it picks the measured height when a
 * client cannot know its width.
 */
export const HTML_RENDER_COLUMN_WIDTH = 760;

/** Frame widths the server measures a page at, from phones to the reply column. */
export const HTML_RENDER_MEASURE_WIDTHS = [
  320,
  375,
  430,
  520,
  640,
  HTML_RENDER_COLUMN_WIDTH,
] as const;

const MAX_MEASURED_HEIGHTS = 24;

export function clampHtmlRenderHeight(height: number): number {
  return Math.min(HTML_RENDER_MAX_HEIGHT, Math.max(HTML_RENDER_MIN_HEIGHT, Math.round(height)));
}

// Title characters that read as a gap: white space (line breaks included) and
// blank-looking letters, the Braille blank and the Hangul fillers.
const TITLE_GAP_CHARACTER = /[\s\u2800\u115f\u1160\u3164\uffa0]/u;
const TITLE_GAPS = /[\s\u2800\u115f\u1160\u3164\uffa0]+/gu;

/** `text` cut to at most `max` UTF-16 code units, never inside a surrogate pair. */
function truncateUtf16(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return /[\ud800-\udbff]$/.test(cut) ? cut.slice(0, -1) : cut;
}

/**
 * A display title: one line, as a reader sees it. Gaps (white space, line
 * breaks, blank-looking characters) collapse to single spaces; characters a
 * reader cannot see (controls, zero-width and other default-ignorable
 * characters, emoji joiners and selectors aside) and accents stacked past a
 * few per letter are dropped; it is bounded and never empty. The server
 * applies it when a page is published and clients again when they read its
 * metadata, so a title can never pass for lines of the text around it, such
 * as the message a page asks to send.
 */
export function normalizeHtmlRenderTitle(title: string): string {
  // Bounded before the per-character pass; a title is at most 200 code units when stored.
  const characters = Array.from(title.slice(0, HTML_RENDER_MAX_TITLE_LENGTH * 4));
  let marks = 0;
  const shown = characters
    .filter((character, index) => {
      if (TITLE_GAP_CHARACTER.test(character)) {
        marks = 0;
        return true;
      }
      if (isHiddenAt(characters, index)) return false;
      marks = MARK.test(character) ? marks + 1 : 0;
      return marks <= MAX_MARKS_PER_CHARACTER;
    })
    .join("")
    .replace(TITLE_GAPS, " ")
    .trim();
  return truncateUtf16(shown, HTML_RENDER_MAX_TITLE_LENGTH).trim() || "HTML";
}

function readMeasuredHeights(value: unknown) {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_MEASURED_HEIGHTS) {
    return undefined;
  }
  const heights = value.flatMap((entry) =>
    Array.isArray(entry) &&
    entry.length === 2 &&
    Number.isInteger(entry[0]) &&
    entry[0] >= 1 &&
    entry[0] <= 10_000 &&
    typeof entry[1] === "number" &&
    Number.isFinite(entry[1])
      ? [[entry[0] as number, clampHtmlRenderHeight(entry[1])] as const]
      : [],
  );
  return heights.length === value.length
    ? heights.toSorted((left, right) => left[0] - right[0])
    : undefined;
}

// Reading validates thumbnails (data URLs of tens of KB) against a pattern,
// and clients read every page on each streamed update. Metadata objects are
// replaced, never changed in place, so each one is read once.
const metadataByValue = new WeakMap<object, HtmlRenderMetadata | null>();

/** Validated, clamped render metadata, or undefined when `value` is not render metadata. */
export function readHtmlRenderMetadata(value: unknown): HtmlRenderMetadata | undefined {
  if (typeof value !== "object" || value === null) return undefined;
  const cached = metadataByValue.get(value);
  if (cached !== undefined) return cached ?? undefined;
  const metadata = parseHtmlRenderMetadata(value);
  metadataByValue.set(value, metadata ?? null);
  return metadata;
}

function parseHtmlRenderMetadata(value: object): HtmlRenderMetadata | undefined {
  const { title, height, heights, thumbnails } = value as Record<string, unknown>;
  if (typeof title !== "string" || typeof height !== "number" || !Number.isFinite(height)) {
    return undefined;
  }
  const measured = readMeasuredHeights(heights);
  const pictures = readThumbnails(thumbnails);
  return {
    title: normalizeHtmlRenderTitle(title),
    height: clampHtmlRenderHeight(height),
    ...(measured === undefined ? {} : { heights: measured }),
    ...(pictures === undefined ? {} : { thumbnails: pictures }),
  };
}

/** Whether two renders show at the same sizes under the same title and thumbnails. */
export function htmlRenderMetadataEqual(left: HtmlRenderMetadata, right: HtmlRenderMetadata) {
  return (
    left.title === right.title &&
    left.height === right.height &&
    left.thumbnails?.dark === right.thumbnails?.dark &&
    left.thumbnails?.light === right.thumbnails?.light &&
    (left.heights ?? []).length === (right.heights ?? []).length &&
    (left.heights ?? []).every(
      ([width, height], index) =>
        right.heights?.[index]?.[0] === width && right.heights[index][1] === height,
    )
  );
}

/** The render metadata of an attachment, when it is an HTML render. */
export function htmlRenderOfAttachment(attachment: {
  readonly type: string;
  readonly mimeType?: string | undefined;
  readonly htmlRender?: unknown;
}): HtmlRenderMetadata | undefined {
  if (attachment.type !== "file" || attachment.htmlRender === undefined) return undefined;
  if (attachment.mimeType !== undefined && !/^text\/html\b/i.test(attachment.mimeType)) {
    return undefined;
  }
  return readHtmlRenderMetadata(attachment.htmlRender);
}

// The taller of the heights measured at the nearest widths on each side. A
// breakpoint between two measured widths can make the page as tall as either.
function measuredHeight(heights: NonNullable<HtmlRenderMetadata["heights"]>, width: number) {
  const above = heights.findIndex(([measuredWidth]) => measuredWidth >= width);
  const high = above === -1 ? heights.length - 1 : above;
  const low = heights[high]![0] === width ? high : Math.max(0, high - 1);
  return Math.max(heights[low]![1], heights[high]![1]);
}

/**
 * The frame height for a page at a frame width. It is the page's own reported
 * `contentHeight` when the client has one, else the server's measurement for
 * that width. A page even a few pixels taller than its frame scrolls inside it
 * and takes the reader's scroll, so the frame fits the page. The agent's height
 * caps it only when it is below the page's height at the column width (the
 * agent asked for a scrolling frame) or when the page was never measured.
 */
export function htmlRenderFrameHeight(
  render: HtmlRenderMetadata,
  width: number,
  contentHeight?: number,
) {
  const heights = render.heights;
  if (heights === undefined || heights.length === 0) {
    return clampHtmlRenderHeight(Math.min(render.height, contentHeight ?? render.height));
  }
  const cap =
    measuredHeight(heights, HTML_RENDER_COLUMN_WIDTH) > render.height
      ? render.height
      : HTML_RENDER_MAX_HEIGHT;
  return clampHtmlRenderHeight(Math.min(cap, contentHeight ?? measuredHeight(heights, width)));
}

/** How much of a render's source a client shows; the download has all of it. */
export const HTML_RENDER_SOURCE_PREVIEW_MAX_CHARS = 512 * 1024;

/** A readable file name for a render: the title without characters file systems reject. */
export function htmlRenderFileName(title: string) {
  const name = title
    .replace(/[\\/:*?"<>|\p{Cc}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120)
    .trim();
  return `${name || "Page"}.html`;
}

/** The empty result a client sends back for a render's request. */
export function htmlRenderResult(id: string | number) {
  return { jsonrpc: "2.0", id, result: {} } as const;
}

/** The error a client sends back for a render's request; the page shows `message`. */
export function htmlRenderError(id: string | number, message: string) {
  return { jsonrpc: "2.0", id, error: { code: -32000, message } } as const;
}

/** A page's `ui/message` request: the text to send, or why it cannot go out. */
export type HtmlRenderMessageRequest =
  | { readonly id: string | number; readonly text: string }
  | { readonly id: string | number; readonly refusal: string };
