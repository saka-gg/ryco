import type {
  ChatAttachmentPreviewSize,
  ChatAttachmentReadChunkInput,
  ChatAttachmentReadChunkResult,
} from "@ryco/contracts/orchestration";
import {
  assertAttachmentSize,
  assertNotAborted,
  decodeAttachmentChunk,
  readOverPinnedTransport,
  readRemainingChunks,
  type AttachmentReadTransport,
} from "./attachmentRead.ts";

// Image previews read over a connection. A subpath of its own, apart from the
// `rpc` barrel, so a client loads it only where it shows previews this way.

export interface AttachmentPreviewBytes {
  readonly bytes: Uint8Array<ArrayBuffer>;
  /** False when the server sent the original: the image is small, or it makes no previews. */
  readonly preview: boolean;
}

/**
 * Reads an image attachment's preview of `size`, or the original where there
 * is none. Null when what the server would send is larger than `maxBytes`
 * (known after the first chunk): too large to load without being asked.
 */
export async function readAttachmentPreviewBytes(input: {
  reference: Omit<ChatAttachmentReadChunkInput, "offset" | "preview">;
  size: ChatAttachmentPreviewSize;
  /** The original's size. */
  sizeBytes: number;
  maxBytes?: number;
  readChunk: (input: ChatAttachmentReadChunkInput) => Promise<ChatAttachmentReadChunkResult>;
  signal?: AbortSignal;
  /** The server answered as one that makes no previews (an older one). */
  onServerWithoutPreviews?: () => void;
  /** What the server would send was larger than `maxBytes`: this many bytes. */
  onTooLarge?: (totalBytes: number) => void;
}): Promise<AttachmentPreviewBytes | null> {
  assertAttachmentSize(input.sizeBytes);
  assertNotAborted(input.signal);
  const result = await input.readChunk({ ...input.reference, offset: 0, preview: input.size });
  assertNotAborted(input.signal);
  // An older server ignores `preview` and answers without it: the original.
  if (result.preview === undefined) input.onServerWithoutPreviews?.();
  const preview = result.preview === true;
  const totalBytes = preview ? result.totalBytes : input.sizeBytes;
  if (!Number.isSafeInteger(totalBytes) || totalBytes <= 0)
    throw new Error("Invalid attachment size.");
  if (input.maxBytes !== undefined && totalBytes > input.maxBytes) {
    input.onTooLarge?.(totalBytes);
    return null;
  }
  const bytes = await readRemainingChunks({
    first: decodeAttachmentChunk(result, 0, totalBytes),
    totalBytes,
    // The rest comes from the same file the first chunk did: a preview made
    // meanwhile must not mix into an original.
    readAt: (offset) =>
      input.readChunk({ ...input.reference, offset, ...(preview ? { preview: input.size } : {}) }),
    signal: input.signal,
  });
  return { bytes, preview };
}

/** Connections (their chunk readers) whose server answered a preview read with the original. */
const transportsWithoutPreviews = new WeakSet<object>();

/**
 * Per connection (its chunk reader): the attachments whose preview read found what the server
 * would send too large to load without being asked (a large GIF, an image whose preview could not
 * be made), with that size and when it was learned. A row that scrolls back into view, or mounts
 * again, then reads nothing instead of a first chunk it would throw away (up to 256 KiB, a third
 * more as base64 on the relay). Remembered for a while only, so a preview made later is found.
 */
const tooLargeByTransport = new WeakMap<object, Map<string, TooLargePreview>>();
interface TooLargePreview {
  readonly totalBytes: number;
  readonly learnedAt: number;
}
export const TOO_LARGE_PREVIEW_MEMORY_MS = 5 * 60_000;
const TOO_LARGE_PREVIEW_MEMORY_MAX_ENTRIES = 256;

function tooLargePreviewKey(
  reference: Omit<ChatAttachmentReadChunkInput, "offset" | "preview">,
  size: ChatAttachmentPreviewSize,
): string {
  return JSON.stringify([reference.threadId, reference.messageId, reference.attachmentId, size]);
}

function knownTooLarge(transport: object, key: string, maxBytes: number, now: number): boolean {
  const entries = tooLargeByTransport.get(transport);
  const entry = entries?.get(key);
  if (entries === undefined || entry === undefined) return false;
  if (now - entry.learnedAt >= TOO_LARGE_PREVIEW_MEMORY_MS) {
    entries.delete(key);
    return false;
  }
  return entry.totalBytes > maxBytes;
}

function rememberTooLarge(transport: object, key: string, totalBytes: number, now: number) {
  let entries = tooLargeByTransport.get(transport);
  if (entries === undefined) {
    entries = new Map();
    tooLargeByTransport.set(transport, entries);
  }
  entries.delete(key);
  entries.set(key, { totalBytes, learnedAt: now });
  // Oldest first: drop beyond the cap.
  for (const oldest of entries.keys()) {
    if (entries.size <= TOO_LARGE_PREVIEW_MEMORY_MAX_ENTRIES) break;
    entries.delete(oldest);
  }
}

/**
 * Reads an image attachment's preview over the transport current when the
 * read starts (see `readAttachmentBytesFromTransport`).
 */
export async function readAttachmentPreviewFromTransport(input: {
  reference: Omit<ChatAttachmentReadChunkInput, "offset" | "preview">;
  size: ChatAttachmentPreviewSize;
  sizeBytes: number;
  maxBytes?: number;
  currentTransport: () => AttachmentReadTransport | undefined;
  signal?: AbortSignal;
  /** Wall clock for the too-large memory (tests). */
  now?: () => number;
}): Promise<AttachmentPreviewBytes | null> {
  const now = input.now ?? Date.now;
  // A connection to a server that makes no previews would send the original:
  // learned once, so a large original is not started again just to stop.
  const transport = input.currentTransport()?.readChunk;
  if (
    transport !== undefined &&
    input.maxBytes !== undefined &&
    input.sizeBytes > input.maxBytes &&
    transportsWithoutPreviews.has(transport)
  )
    return null;
  const tooLargeKey = tooLargePreviewKey(input.reference, input.size);
  if (
    transport !== undefined &&
    input.maxBytes !== undefined &&
    knownTooLarge(transport, tooLargeKey, input.maxBytes, now())
  )
    return null;
  return readOverPinnedTransport({
    current: () => input.currentTransport()?.readChunk,
    unavailable: "Attachment connection unavailable.",
    changed: "Attachment connection changed.",
    read: (readChunk) =>
      readAttachmentPreviewBytes({
        reference: input.reference,
        size: input.size,
        sizeBytes: input.sizeBytes,
        ...(input.maxBytes !== undefined ? { maxBytes: input.maxBytes } : {}),
        ...(input.signal ? { signal: input.signal } : {}),
        ...(transport
          ? {
              onServerWithoutPreviews: () => transportsWithoutPreviews.add(transport),
              onTooLarge: (totalBytes: number) =>
                rememberTooLarge(transport, tooLargeKey, totalBytes, now()),
            }
          : {}),
        readChunk,
      }),
  });
}
