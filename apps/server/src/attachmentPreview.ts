/**
 * attachmentPreview - Smaller copies of image attachments, to show them in a
 * thread.
 *
 * A thread shows an image at most a few hundred pixels tall, while the
 * original is often a multi-megabyte screenshot. A preview is a WebP whose
 * longest edge is one of `CHAT_ATTACHMENT_PREVIEW_SIZES`, made on first
 * request and kept on disk beside the attachments
 * (`<attachmentsDir>/.previews/<attachment id>/<size>.webp`), so later reads
 * cost one stat. Attachments never change once stored, so neither does a
 * preview. The preview folder goes with its attachment (`removeAttachmentPreviews`,
 * `removeThreadAttachmentPreviews`).
 *
 * sharp loads on first use (`loadSharp`), so importing this module costs
 * nothing until a preview is actually made.
 *
 * A sent image's previews are made ahead (`warmAttachmentPreviews`), in the
 * background, so the first device that shows the thread reads them at once:
 * both sizes from one decode, one image at a time, behind every preview a
 * thread is waiting for. A send never waits for them, and a thread that asks
 * for a preview still waiting there moves it to the front.
 *
 * @module attachmentPreview
 */
import { randomUUID } from "node:crypto";
import { mkdir, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { CHAT_ATTACHMENT_PREVIEW_SIZES, type ChatAttachmentPreviewSize } from "@ryco/contracts";

import { normalizeAttachmentRelativePath } from "./attachmentPaths.ts";
import { loadSharp, type SharpFactory } from "./loadSharp.ts";

export const ATTACHMENT_PREVIEWS_DIRECTORY = ".previews";
export const ATTACHMENT_PREVIEW_CONTENT_TYPE = "image/webp";

/** Still images sharp decodes. GIFs are often animated; SVGs and icons are small. */
const PREVIEWABLE_EXTENSIONS = new Set([
  ".png",
  ".jpg",
  ".jpeg",
  ".webp",
  ".avif",
  ".tif",
  ".tiff",
]);
/** A smaller original is served as it is: a preview would save too little. */
export const ATTACHMENT_PREVIEW_MIN_SOURCE_BYTES = 96 * 1024;
/** A preview is kept only when it is at most this share of the original's bytes. */
const PREVIEW_MAX_SHARE_OF_SOURCE = 0.75;
const PREVIEW_WEBP_QUALITY = 80;
/** Making a preview takes a core for a moment; a thread full of screenshots queues. */
const MAX_CONCURRENT_GENERATIONS = 2;
/** Previews made ahead take one of those at most, so a thread being read always has one. */
const MAX_BACKGROUND_GENERATIONS = 1;
/** Previews waiting to be made ahead; past this a send's images wait for their first read. */
const MAX_BACKGROUND_PENDING = 256;
const GENERATION_TIMEOUT_MS = 20_000;
const UNHELPFUL_MEMO_MAX_ENTRIES = 1024;

/** The folder of one attachment's previews; null for an id that could leave the folder. */
export function attachmentPreviewDirectory(
  attachmentsDir: string,
  attachmentId: string,
): string | null {
  const normalized = normalizeAttachmentRelativePath(attachmentId);
  if (!normalized || normalized !== attachmentId || /[/\\.]/.test(normalized)) return null;
  return path.join(path.resolve(attachmentsDir), ATTACHMENT_PREVIEWS_DIRECTORY, normalized);
}

export type AttachmentPreviewOutcome =
  /** The preview file, to serve instead of the original. */
  | { readonly kind: "preview"; readonly path: string; readonly sizeBytes: number }
  /** For good: the original is small already, or not an image a preview is made of. */
  | { readonly kind: "original" }
  /** For now: making the preview failed or took too long; the original stands in. */
  | { readonly kind: "unavailable" };

const ORIGINAL: AttachmentPreviewOutcome = { kind: "original" };
const UNAVAILABLE: AttachmentPreviewOutcome = { kind: "unavailable" };

/** Originals found not worth a preview, by path and size: they are not decoded again. */
const unhelpful = new Map<string, number>();

// ---------------------------------------------------------------------------
// Generation slots: a thread's reads first, previews made ahead behind them.
// ---------------------------------------------------------------------------

interface SlotRequest {
  /** Made ahead: waits behind every read. Cleared when a read starts waiting for it. */
  background: boolean;
  grant: () => void;
}

const slotQueue: SlotRequest[] = [];
let running = 0;
let backgroundRunning = 0;

function grantSlots(): void {
  while (running < MAX_CONCURRENT_GENERATIONS) {
    let index = slotQueue.findIndex((request) => !request.background);
    if (index === -1 && backgroundRunning < MAX_BACKGROUND_GENERATIONS) index = 0;
    const request = index === -1 ? undefined : slotQueue[index];
    if (request === undefined) return;
    slotQueue.splice(index, 1);
    running += 1;
    if (request.background) backgroundRunning += 1;
    request.grant();
  }
}

function backgroundPending(): number {
  let count = 0;
  for (const request of slotQueue) if (request.background) count += 1;
  return count;
}

/** Runs `run` in a generation slot; `promote` moves a waiting background run to the front. */
function runInSlot<T>(
  run: () => Promise<T>,
  background: boolean,
): { readonly result: Promise<T>; readonly promote: () => void } {
  const request: SlotRequest = { background, grant: () => undefined };
  const granted = new Promise<boolean>((resolve) => {
    request.grant = () => resolve(request.background);
  });
  slotQueue.push(request);
  grantSlots();
  const result = granted.then(async (asBackground) => {
    try {
      return await run();
    } finally {
      running -= 1;
      if (asBackground) backgroundRunning -= 1;
      grantSlots();
    }
  });
  return {
    result,
    promote: () => {
      if (!request.background || !slotQueue.includes(request)) return;
      request.background = false;
      grantSlots();
    },
  };
}

// ---------------------------------------------------------------------------
// Making previews.
// ---------------------------------------------------------------------------

interface InflightPreview {
  readonly outcome: Promise<AttachmentPreviewOutcome>;
  readonly promote: () => void;
}

/** Previews being made, by preview path: a read joins the generation already running. */
const inflight = new Map<string, InflightPreview>();

function rememberUnhelpful(key: string, sourceBytes: number) {
  if (unhelpful.size >= UNHELPFUL_MEMO_MAX_ENTRIES) unhelpful.clear();
  unhelpful.set(key, sourceBytes);
}

function memoKeyOf(sourcePath: string, size: ChatAttachmentPreviewSize): string {
  return `${sourcePath}\u0000${size}`;
}

async function statFile(filePath: string) {
  try {
    const info = await stat(filePath);
    return info.isFile() ? info : null;
  } catch {
    return null;
  }
}

const fitInside = (size: number) =>
  ({ width: size, height: size, fit: "inside", withoutEnlargement: true }) as const;

/**
 * Every size of `sizes` encoded, from a single decode of the original: the
 * largest is resized from it once, the others from that. Null for an
 * animation, of which only the first frame would survive.
 */
async function encodePreviews(
  sharp: SharpFactory,
  sourcePath: string,
  sizes: ReadonlyArray<ChatAttachmentPreviewSize>,
): Promise<Map<ChatAttachmentPreviewSize, Buffer> | null> {
  const image = sharp(sourcePath);
  const metadata = await image.metadata();
  if ((metadata.pages ?? 1) > 1) return null;
  const webp = (pipeline: ReturnType<SharpFactory>) =>
    pipeline.webp({ quality: PREVIEW_WEBP_QUALITY }).toBuffer();
  if (sizes.length === 1) {
    const size = sizes[0]!;
    return new Map([[size, await webp(image.autoOrient().resize(fitInside(size)))]]);
  }
  const largest = Math.max(...sizes);
  const { data, info } = await image
    .autoOrient()
    .resize(fitInside(largest))
    .raw()
    .toBuffer({ resolveWithObject: true });
  const raw = { raw: { width: info.width, height: info.height, channels: info.channels } };
  const encoded = await Promise.all(
    sizes.map(
      async (size) => [size, await webp(sharp(data, raw).resize(fitInside(size)))] as const,
    ),
  );
  return new Map(encoded);
}

async function writePreview(previewPath: string, encoded: Buffer): Promise<void> {
  await mkdir(path.dirname(previewPath), { recursive: true });
  const staging = `${previewPath}.${randomUUID()}.part`;
  try {
    await writeFile(staging, encoded, { flag: "wx" });
    await rename(staging, previewPath);
  } catch (cause) {
    await rm(staging, { force: true });
    throw cause;
  }
}

/**
 * Makes the previews of `sizes` for one original, in a generation slot, and
 * registers each while it is made. Never fails: a size that cannot be made is
 * `unavailable`.
 */
function startGeneration(input: {
  readonly sourcePath: string;
  readonly sourceBytes: number;
  readonly directory: string;
  readonly sizes: ReadonlyArray<ChatAttachmentPreviewSize>;
  readonly background: boolean;
}): Map<ChatAttachmentPreviewSize, InflightPreview> {
  const previewPathOf = (size: ChatAttachmentPreviewSize) =>
    path.join(input.directory, `${size}.webp`);
  const slot = runInSlot(async () => {
    const sharp = await loadSharp();
    return encodePreviews(sharp, input.sourcePath, input.sizes);
  }, input.background);
  const outcomes = slot.result
    .then(async (encoded) => {
      const result = new Map<ChatAttachmentPreviewSize, AttachmentPreviewOutcome>();
      for (const size of input.sizes) {
        const buffer = encoded?.get(size);
        if (
          buffer === undefined ||
          buffer.byteLength > input.sourceBytes * PREVIEW_MAX_SHARE_OF_SOURCE
        ) {
          rememberUnhelpful(memoKeyOf(input.sourcePath, size), input.sourceBytes);
          result.set(size, ORIGINAL);
          continue;
        }
        await writePreview(previewPathOf(size), buffer);
        result.set(size, {
          kind: "preview",
          path: previewPathOf(size),
          sizeBytes: buffer.byteLength,
        });
      }
      // The attachment was deleted while its previews were being made.
      if ((await statFile(input.sourcePath)) === null) {
        await rm(input.directory, { recursive: true, force: true });
        return new Map(input.sizes.map((size) => [size, UNAVAILABLE] as const));
      }
      return result;
    })
    .catch(() => new Map(input.sizes.map((size) => [size, UNAVAILABLE] as const)));
  const started = new Map<ChatAttachmentPreviewSize, InflightPreview>();
  for (const size of input.sizes) {
    const previewPath = previewPathOf(size);
    const entry: InflightPreview = {
      outcome: outcomes
        .then((result) => result.get(size) ?? UNAVAILABLE)
        .finally(() => {
          if (inflight.get(previewPath) === entry) inflight.delete(previewPath);
        }),
      promote: slot.promote,
    };
    inflight.set(previewPath, entry);
    started.set(size, entry);
  }
  return started;
}

/** Where a preview of an original goes, or null when none is made of it (`ORIGINAL`). */
function previewTarget(input: {
  readonly attachmentsDir: string;
  readonly attachmentId: string;
  readonly sourcePath: string;
  readonly extension?: string | null | undefined;
}): string | null {
  const extension = (path.extname(input.sourcePath) || input.extension || "").toLowerCase();
  if (!PREVIEWABLE_EXTENSIONS.has(extension)) return null;
  return attachmentPreviewDirectory(input.attachmentsDir, input.attachmentId);
}

/**
 * The preview of `size` for the attachment stored at `sourcePath`, made now
 * when it does not exist yet. Never fails: a preview that cannot be made is
 * `unavailable`, and the caller serves the original.
 */
export async function resolveAttachmentPreview(input: {
  readonly attachmentsDir: string;
  readonly attachmentId: string;
  /** The stored original; its extension tells whether it is an image a preview is made of. */
  readonly sourcePath: string;
  /** The original's extension when its file name has none (streamed-upload ids). */
  readonly extension?: string | null | undefined;
  readonly size: ChatAttachmentPreviewSize;
}): Promise<AttachmentPreviewOutcome> {
  const directory = previewTarget(input);
  if (directory === null) return ORIGINAL;
  const previewPath = path.join(directory, `${input.size}.webp`);
  const existing = await statFile(previewPath);
  if (existing) return { kind: "preview", path: previewPath, sizeBytes: existing.size };
  const source = await statFile(input.sourcePath);
  if (source === null) return UNAVAILABLE;
  if (source.size < ATTACHMENT_PREVIEW_MIN_SOURCE_BYTES) return ORIGINAL;
  if (unhelpful.get(memoKeyOf(input.sourcePath, input.size)) === source.size) return ORIGINAL;
  // One generation per preview; it runs on past a caller that stopped waiting. One made ahead
  // and still waiting for its slot goes first now that a thread waits for it.
  let generation = inflight.get(previewPath);
  if (generation) generation.promote();
  else {
    generation = startGeneration({
      sourcePath: input.sourcePath,
      sourceBytes: source.size,
      directory,
      sizes: [input.size],
      background: false,
    }).get(input.size)!;
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    generation.outcome,
    new Promise<AttachmentPreviewOutcome>((resolve) => {
      timer = setTimeout(() => resolve(UNAVAILABLE), GENERATION_TIMEOUT_MS);
    }),
  ]).finally(() => clearTimeout(timer));
}

export interface WarmableAttachment {
  readonly attachmentId: string;
  /** The stored original. */
  readonly sourcePath: string;
  /** The original's extension when its file name has none (streamed-upload ids). */
  readonly extension?: string | null | undefined;
}

/**
 * Makes every preview size of the attachments ahead, in the background, so a
 * thread showing them reads previews at once. Returns at once and never fails:
 * what is not made here is made on first read, as before. Settles when the
 * previews it started are made (for tests; a send never waits for it).
 */
export function warmAttachmentPreviews(input: {
  readonly attachmentsDir: string;
  readonly attachments: ReadonlyArray<WarmableAttachment>;
}): Promise<void> {
  return Promise.all(
    input.attachments.map((attachment) =>
      warmOne(input.attachmentsDir, attachment).catch(() => undefined),
    ),
  ).then(() => undefined);
}

async function warmOne(attachmentsDir: string, attachment: WarmableAttachment): Promise<void> {
  const directory = previewTarget({ attachmentsDir, ...attachment });
  if (directory === null) return;
  const source = await statFile(attachment.sourcePath);
  if (source === null || source.size < ATTACHMENT_PREVIEW_MIN_SOURCE_BYTES) return;
  const missing: ChatAttachmentPreviewSize[] = [];
  for (const size of CHAT_ATTACHMENT_PREVIEW_SIZES) {
    const previewPath = path.join(directory, `${size}.webp`);
    if (inflight.has(previewPath)) continue;
    if (unhelpful.get(memoKeyOf(attachment.sourcePath, size)) === source.size) continue;
    if (await statFile(previewPath)) continue;
    missing.push(size);
  }
  if (missing.length === 0 || backgroundPending() >= MAX_BACKGROUND_PENDING) return;
  // Checked again: a read may have started one of them meanwhile.
  const sizes = missing.filter((size) => !inflight.has(path.join(directory, `${size}.webp`)));
  if (sizes.length === 0) return;
  const started = startGeneration({
    sourcePath: attachment.sourcePath,
    sourceBytes: source.size,
    directory,
    sizes,
    background: true,
  });
  await Promise.all([...started.values()].map((entry) => entry.outcome));
}

/** Removes one attachment's previews; a missing folder counts as removed. */
export async function removeAttachmentPreviews(
  attachmentsDir: string,
  attachmentId: string,
): Promise<void> {
  const directory = attachmentPreviewDirectory(attachmentsDir, attachmentId);
  if (directory !== null) await rm(directory, { recursive: true, force: true });
}

/** Removes the previews of every attachment `inThread` accepts (its thread is deleted). */
export async function removeThreadAttachmentPreviews(
  attachmentsDir: string,
  inThread: (attachmentId: string) => boolean,
): Promise<void> {
  let entries: string[];
  try {
    entries = await readdir(path.join(attachmentsDir, ATTACHMENT_PREVIEWS_DIRECTORY));
  } catch {
    return;
  }
  for (const attachmentId of entries) {
    if (inThread(attachmentId)) await removeAttachmentPreviews(attachmentsDir, attachmentId);
  }
}

/** For tests: forget what was found not worth a preview. */
export function resetAttachmentPreviewMemoForTests(): void {
  unhelpful.clear();
}
