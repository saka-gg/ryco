/**
 * The phone's unsent composer text, handed from one thread to another. The phone keeps a
 * thread's draft in its open thread screen only (no per-thread draft store), so a thread moved to
 * another machine ("Continue on another computer") takes its draft along through here: the open
 * screen of the original registers a reader for its text, the move hands that text to the moved
 * thread, and the moved thread's screen takes it once when it opens. Keys are scoped thread keys.
 */

const readers = new Map<string, () => string>();
const handedOff = new Map<string, string>();

/** The open screen's reader of its unsent text; unregisters when called. */
export function registerComposerTextReader(threadKey: string, read: () => string): () => void {
  readers.set(threadKey, read);
  return () => {
    if (readers.get(threadKey) === read) readers.delete(threadKey);
  };
}

/**
 * Hands the source thread's unsent text to the target thread, unless there is none, or the
 * target already holds text handed to it. Returns whether text was handed.
 */
export function handOffComposerText(sourceKey: string, targetKey: string): boolean {
  if (handedOff.has(targetKey)) return false;
  // A move can fail after navigation but before the destination mounts. Take
  // its unclaimed draft back then. Once mounted, the reader has the latest edits.
  const text = takeHandedOffComposerText(sourceKey) ?? readers.get(sourceKey)?.() ?? "";
  if (text.trim().length === 0) return false;
  handedOff.set(targetKey, text);
  return true;
}

/** The text handed to this thread, once; null when there is none. */
export function takeHandedOffComposerText(threadKey: string): string | null {
  const text = handedOff.get(threadKey);
  if (text === undefined) return null;
  handedOff.delete(threadKey);
  return text;
}

export function resetComposerDraftHandoffForTests(): void {
  readers.clear();
  handedOff.clear();
}
