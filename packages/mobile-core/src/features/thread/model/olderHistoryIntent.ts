import type { ThreadHistoryLoadPriority } from "@ryco/client-runtime/connection";

/** Why the conversation asks for older messages. */
export type OlderHistoryTrigger =
  /** The reader tapped the loader at the top. */
  | "tap"
  /** The list reached its start: a scroll, or a first layout shorter than the screen. */
  | "start-reached";

export interface OlderHistoryRead {
  readonly priority: ThreadHistoryLoadPriority;
  readonly limit: number;
}

/** What a scroll or tap asks for: the reader waits for it. */
const READER_PAGE = 100;
/**
 * What a layout shorter than the screen asks for before the reader has
 * scrolled: enough to fill a phone screen, behind anything the reader waits for.
 */
const LAYOUT_FILL_PAGE = 30;

/**
 * A list reaching its start before the reader ever dragged it is its layout
 * (a first window shorter than the screen, or the jump to the end settling),
 * not the reader asking for history: it reads a screen's worth speculatively.
 * A tap, or reaching the start after a drag, is the reader's own demand.
 */
export function olderHistoryRead(
  trigger: OlderHistoryTrigger,
  readerHasScrolled: boolean,
): OlderHistoryRead {
  return trigger === "tap" || readerHasScrolled
    ? { priority: "foreground", limit: READER_PAGE }
    : { priority: "speculative", limit: LAYOUT_FILL_PAGE };
}
