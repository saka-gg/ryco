/**
 * Images a provider generates itself. Its adapter stores the bytes as a thread attachment and
 * names it on the item's `item.completed` (`ItemLifecyclePayload.generatedImage`); ingestion shows
 * it on an assistant message of its own. The bytes never enter the event log.
 *
 * @module generatedImage
 */
import {
  type ChatImageAttachment,
  type GeneratedImageReference,
  MessageId,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
} from "@ryco/contracts";

import { persistGeneratedImageAttachment } from "./assistantAttachments.ts";
import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "./attachmentStore.ts";
import { inferImageExtension } from "./imageMime.ts";
import { jpegDimensions } from "./jpegHeader.ts";
import { pngDimensions } from "./pngHeader.ts";

const IMAGE_NAME_MAX_CHARS = 60;

/** A short file name from the prompt the image was made from, or "Image". */
export function generatedImageName(prompt: string | null | undefined, mimeType: string): string {
  const words = (prompt ?? "")
    .replace(/[\p{C}/\\:*?"<>|]+/gu, " ")
    .replace(/\s+/g, " ")
    .replace(/^[\s.]+/, "")
    .trim();
  const cut =
    words.length > IMAGE_NAME_MAX_CHARS
      ? words.slice(0, IMAGE_NAME_MAX_CHARS + 1).replace(/\s+\S*$/, "")
      : words;
  // A single word longer than the limit has no space to end at.
  const base = Array.from(cut)
    .slice(0, IMAGE_NAME_MAX_CHARS)
    .join("")
    .replace(/[\s.,;:!-]+$/, "");
  return `${base || "Image"}${inferImageExtension({ mimeType })}`;
}

/**
 * Stores a generated image given as base64. Null when it is not an inline raster image within the
 * limit. The same item stores the same attachment again, so a replay adds none.
 */
export async function persistGeneratedImage(input: {
  readonly attachmentsDir: string;
  readonly threadId: string;
  /** The provider's id of the item that made the image. */
  readonly itemId: string;
  readonly base64: string;
  readonly prompt: string | null | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<GeneratedImageReference | null> {
  // Checked before decoding: four characters hold three bytes.
  if (input.base64.length > Math.ceil(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES / 3) * 4 + 4) return null;
  const bytes = Buffer.from(input.base64, "base64");
  const published = await persistGeneratedImageAttachment({
    attachmentsDir: input.attachmentsDir,
    threadId: input.threadId,
    deliveryId: `generated-image:${input.itemId}`,
    name: (mimeType) => generatedImageName(input.prompt, mimeType),
    bytes,
    signal: input.signal,
  });
  if (published === null) return null;
  const { id, name, mimeType, sizeBytes } = published.attachment;
  const dimensions = pngDimensions(bytes) ?? jpegDimensions(bytes);
  return { attachmentId: id, name, mimeType, sizeBytes, ...dimensions };
}

/** The attachment a reference names, or undefined when it is not this thread's. */
export function generatedImageAttachment(
  threadId: string,
  reference: GeneratedImageReference,
): ChatImageAttachment | undefined {
  const thread = toSafeThreadAttachmentSegment(threadId);
  if (thread === null || parseThreadSegmentFromAttachmentId(reference.attachmentId) !== thread) {
    return undefined;
  }
  const { attachmentId, ...fields } = reference;
  return { type: "image", id: attachmentId, ...fields };
}

/** The assistant message that shows an item's image: one per item, so a replay finds it. */
export function generatedImageMessageId(itemId: string): MessageId {
  return MessageId.make(`assistant:${itemId}:generated-image`);
}
