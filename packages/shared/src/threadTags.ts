import { THREAD_TAG_MAX_LENGTH, THREAD_TAGS_MAX_PER_THREAD } from "@ryco/contracts/thread-tags";

/**
 * Thread tag rules shared by the node (the `thread.tag.set` decider) and every client (the tag
 * editor, chips and the Inbox tag filter). Tags compare case-insensitively; the spelling a thread
 * got first is the one it keeps.
 */

export type ThreadTagInputResult =
  | { readonly ok: true; readonly tag: string }
  | { readonly ok: false; readonly reason: "empty" | "too-long" | "multiline" };

/** Typed text as a tag: trimmed, inner whitespace runs collapsed to one space. */
export function parseThreadTagInput(input: string): ThreadTagInputResult {
  if (/[\r\n]/.test(input)) return { ok: false, reason: "multiline" };
  const tag = input.trim().replace(/\s+/g, " ");
  // What `ThreadTag` refuses: any control character left once whitespace is collapsed.
  if (/\p{Cc}/u.test(tag)) return { ok: false, reason: "multiline" };
  if (tag.length === 0) return { ok: false, reason: "empty" };
  if (tag.length > THREAD_TAG_MAX_LENGTH) return { ok: false, reason: "too-long" };
  return { ok: true, tag };
}

/** What to tell the person when typed text is not a tag. */
export function threadTagInputMessage(
  reason: Extract<ThreadTagInputResult, { ok: false }>["reason"],
): string {
  switch (reason) {
    case "empty":
      return "Type a tag name.";
    case "too-long":
      return `A tag has at most ${THREAD_TAG_MAX_LENGTH} characters.`;
    case "multiline":
      return "A tag is a single line of text.";
  }
}

/** The key tags compare by. */
export function threadTagKey(tag: string): string {
  return tag.trim().toLowerCase();
}

export function hasThreadTag(tags: ReadonlyArray<string> | undefined, tag: string): boolean {
  if (!tags || tags.length === 0) return false;
  const key = threadTagKey(tag);
  return tags.some((candidate) => threadTagKey(candidate) === key);
}

export type ThreadTagChange =
  | { readonly ok: true; readonly changed: boolean; readonly tags: ReadonlyArray<string> }
  | { readonly ok: false; readonly reason: "limit" };

/**
 * The thread's tags after adding (`tagged`) or removing `tag`. Adding a tag the thread has in any
 * case, or removing one it lacks, changes nothing; adding past the per-thread limit is refused.
 */
export function setThreadTag(
  current: ReadonlyArray<string> | undefined,
  tag: string,
  tagged: boolean,
): ThreadTagChange {
  const tags = current ?? [];
  const key = threadTagKey(tag);
  if (tagged) {
    if (tags.some((candidate) => threadTagKey(candidate) === key)) {
      return { ok: true, changed: false, tags };
    }
    if (tags.length >= THREAD_TAGS_MAX_PER_THREAD) return { ok: false, reason: "limit" };
    return { ok: true, changed: true, tags: [...tags, tag] };
  }
  const next = tags.filter((candidate) => threadTagKey(candidate) !== key);
  return next.length === tags.length
    ? { ok: true, changed: false, tags }
    : { ok: true, changed: true, tags: next };
}

/** Whether a thread carries every tag of `filter` (none: every thread does). */
export function threadMatchesTagFilter(
  tags: ReadonlyArray<string> | undefined,
  filter: ReadonlyArray<string> | undefined,
): boolean {
  if (!filter || filter.length === 0) return true;
  if (!tags || tags.length === 0) return false;
  const keys = new Set(tags.map(threadTagKey));
  return filter.every((tag) => keys.has(threadTagKey(tag)));
}

export interface ThreadTagUsage {
  readonly tag: string;
  /** Threads carrying it. */
  readonly count: number;
}

/**
 * Every tag the threads carry, once per key in the spelling seen first, with how many threads
 * carry it: the most used first, then alphabetically.
 */
export function collectThreadTags(
  threads: Iterable<{ readonly tags?: ReadonlyArray<string> | undefined }>,
): ReadonlyArray<ThreadTagUsage> {
  const byKey = new Map<string, { tag: string; count: number }>();
  for (const thread of threads) {
    const tags = thread.tags;
    if (!tags || tags.length === 0) continue;
    const seen = new Set<string>();
    for (const tag of tags) {
      const key = threadTagKey(tag);
      if (key.length === 0 || seen.has(key)) continue;
      seen.add(key);
      const entry = byKey.get(key);
      if (entry) entry.count += 1;
      else byKey.set(key, { tag: tag.trim(), count: 1 });
    }
  }
  return [...byKey.values()].toSorted(
    (left, right) =>
      right.count - left.count ||
      left.tag.localeCompare(right.tag, undefined, { sensitivity: "base" }),
  );
}
