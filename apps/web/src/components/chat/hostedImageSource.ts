/**
 * Thread images read over a connection (on Hub web, where no URL reaches the
 * node). Loaded lazily by `useAttachmentSource`, so only a client that shows
 * images this way pays for it.
 *
 * - A thread shows an image's preview (`readAttachmentPreviewFromTransport`),
 *   the original only once the image is opened.
 * - What was read is kept for this session only: in memory, capped by bytes,
 *   dropped once its machine's state goes (sign-out, a machine leaving the
 *   account). Never the service worker, never disk. A thread scrolled back to,
 *   or opened again, shows its images without another read through the relay.
 *   The cache owns every URL it hands out and revokes it as it goes; an image
 *   already on screen keeps its pixels.
 */
import type {
  ChatAttachmentPreviewSize,
  EnvironmentApi,
  EnvironmentId,
  MessageId,
  ThreadId,
} from "@ryco/contracts";
import { readAttachmentBytesFromTransport } from "@ryco/client-runtime/rpc";
import { readAttachmentPreviewFromTransport } from "@ryco/client-runtime/rpc/attachmentPreviewRead";
import { readEnvironmentApi } from "../../environmentApi";
import { useStore } from "../../store";
import { attachmentUrlPolicy } from "./attachmentPreview";

/** The sizes a thread shows, largest first: a kept larger preview serves a smaller tile. */
const PREVIEW_SIZES_LARGEST_FIRST: ReadonlyArray<ChatAttachmentPreviewSize> = [1024, 512];
/** A preview larger than this (an older node sends the original) waits for a click. */
const AUTO_PREVIEW_MAX_BYTES = 1024 * 1024;
const MAX_BYTES = 64 * 1024 * 1024;

export interface HostedImageReference {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly messageId: MessageId;
  readonly attachmentId: string;
  readonly sizeBytes: number;
  readonly mimeType: string | undefined;
}

export interface HostedImageSource {
  readonly url: string;
  /** The original, not a preview. */
  readonly original: boolean;
}

interface Kept {
  readonly url: string;
  readonly bytes: number;
  readonly environmentId: EnvironmentId;
}

interface PendingImage {
  readonly environmentId: EnvironmentId;
  readonly reader: NonNullable<EnvironmentApi["attachments"]>["readChunk"];
  readonly controller: AbortController;
  readonly result: Promise<HostedImageSource | undefined>;
  consumers: number;
}

const pending = new Map<string, PendingImage>();

// In use order, oldest first.
const kept = new Map<string, Kept>();
let keptBytes = 0;
let unsubscribe: (() => void) | undefined;

function revoke(url: string) {
  if (url.startsWith("blob:")) URL.revokeObjectURL(url);
}

function drop(key: string) {
  const entry = kept.get(key);
  if (entry === undefined) return;
  kept.delete(key);
  keptBytes -= entry.bytes;
  revoke(entry.url);
}

/** Forget every image read: for tests, and once no machine is left. */
export function clearHostedImageSources(): void {
  for (const read of pending.values()) read.controller.abort();
  pending.clear();
  for (const key of Array.from(kept.keys())) drop(key);
  unsubscribe?.();
  unsubscribe = undefined;
}

function watchMachines() {
  if (unsubscribe) return;
  unsubscribe = useStore.subscribe((state, previous) => {
    if (state.environmentStateById === previous.environmentStateById) return;
    for (const [key, read] of pending) {
      if (!(read.environmentId in state.environmentStateById)) {
        read.controller.abort();
        pending.delete(key);
      }
    }
    for (const [key, entry] of Array.from(kept)) {
      if (!(entry.environmentId in state.environmentStateById)) drop(key);
    }
  });
}

/** `0` is the original. */
function keyOf(reference: HostedImageReference, size: ChatAttachmentPreviewSize | 0) {
  return JSON.stringify([
    reference.environmentId,
    reference.threadId,
    reference.messageId,
    reference.attachmentId,
    reference.sizeBytes,
    reference.mimeType,
    size,
  ]);
}

function take(key: string): string | undefined {
  const entry = kept.get(key);
  if (entry === undefined) return undefined;
  kept.delete(key);
  kept.set(key, entry);
  return entry.url;
}

/** Keeps `url`, dropping the least recently used beyond the cap (an image is at most 10 MB). */
function keep(key: string, url: string, bytes: number, environmentId: EnvironmentId): void {
  drop(key);
  kept.set(key, { url, bytes, environmentId });
  keptBytes += bytes;
  for (const oldest of Array.from(kept.keys())) {
    if (keptBytes <= MAX_BYTES || oldest === key) break;
    drop(oldest);
  }
  watchMachines();
}

/** The kept original, else a kept preview at least `previewSize`, without a read. */
export function peekHostedImage(
  reference: HostedImageReference,
  previewSize: ChatAttachmentPreviewSize,
): HostedImageSource | undefined {
  const original = take(keyOf(reference, 0));
  if (original !== undefined) return { url: original, original: true };
  for (const size of PREVIEW_SIZES_LARGEST_FIRST) {
    if (size < previewSize) break;
    const preview = take(keyOf(reference, size));
    if (preview !== undefined) return { url: preview, original: false };
  }
  return undefined;
}

/**
 * The image's original, or (`original` false) its preview of `previewSize`:
 * kept from earlier this session, else read over its machine's connection.
 * Undefined when the preview would be too large to load without a click.
 */
export async function loadHostedImage(
  reference: HostedImageReference,
  request: { readonly original: boolean; readonly previewSize: ChatAttachmentPreviewSize },
  signal: AbortSignal,
): Promise<HostedImageSource | undefined> {
  const { original, previewSize } = request;
  const known = peekHostedImage(reference, previewSize);
  if (known && (known.original || !original)) return known;
  if (signal.aborted) return undefined;
  // The thread and its Artifacts panel can mount the same image together.
  // Share one read and URL, but never across a change of authorized reader.
  const reader = readEnvironmentApi(reference.environmentId)?.attachments?.readChunk;
  if (!reader) throw new Error("Attachment connection unavailable.");
  const key = keyOf(reference, original ? 0 : previewSize);
  let read = pending.get(key);
  if (!read || read.reader !== reader) {
    read?.controller.abort();
    const controller = new AbortController();
    const result = readHostedImage(reference, original, previewSize, controller.signal).finally(
      () => {
        if (pending.get(key)?.controller === controller) pending.delete(key);
      },
    );
    read = { environmentId: reference.environmentId, reader, controller, result, consumers: 0 };
    pending.set(key, read);
    watchMachines();
  }
  const shared = read;
  shared.consumers++;
  const release = () => {
    if (--shared.consumers === 0 && pending.get(key) === shared) {
      pending.delete(key);
      shared.controller.abort();
    }
  };
  signal.addEventListener("abort", release, { once: true });
  try {
    const source = await shared.result;
    return signal.aborted ? undefined : source;
  } finally {
    signal.removeEventListener("abort", release);
  }
}

async function readHostedImage(
  reference: HostedImageReference,
  original: boolean,
  previewSize: ChatAttachmentPreviewSize,
  signal: AbortSignal,
): Promise<HostedImageSource | undefined> {
  const common = {
    reference: {
      threadId: reference.threadId,
      messageId: reference.messageId,
      attachmentId: reference.attachmentId,
    },
    sizeBytes: reference.sizeBytes,
    signal,
    currentTransport: () => readEnvironmentApi(reference.environmentId)?.attachments,
  };
  let bytes: Uint8Array<ArrayBuffer>;
  let isOriginal = original;
  if (original) {
    bytes = await readAttachmentBytesFromTransport(common);
  } else {
    const preview = await readAttachmentPreviewFromTransport({
      ...common,
      size: previewSize,
      maxBytes: AUTO_PREVIEW_MAX_BYTES,
    });
    if (preview === null) return undefined;
    bytes = preview.bytes;
    isOriginal = !preview.preview;
  }
  if (signal.aborted) return undefined;
  // Different preview sizes can both return the same original. Never revoke
  // a URL another component has just received.
  const known = peekHostedImage(reference, previewSize);
  if (known && (known.original || !isOriginal)) return known;
  const policy = attachmentUrlPolicy({ mimeType: reference.mimeType, image: true });
  const blob = new Blob([bytes], { type: policy.type });
  const url =
    policy.scheme === "data"
      ? await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result));
          reader.onerror = () => reject(reader.error);
          reader.readAsDataURL(blob);
        })
      : URL.createObjectURL(blob);
  if (signal.aborted) {
    revoke(url);
    return undefined;
  }
  // An original sent for a preview is the original, and kept as one.
  keep(
    keyOf(reference, isOriginal ? 0 : previewSize),
    url,
    bytes.byteLength,
    reference.environmentId,
  );
  return { url, original: isOriginal };
}
