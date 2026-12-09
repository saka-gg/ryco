/**
 * Recordings a connection is uploading for transcription, held in memory
 * only and bounded: a few uploads per connection, each at most the longest
 * recording, each dropped when taken, cancelled, or left idle.
 *
 * @module voiceUploads
 */
import { VOICE_RECORDING_MAX_PCM_BYTES } from "@ryco/contracts";

export const VOICE_UPLOADS_PER_CONNECTION = 2;
/** An upload no chunk has touched for this long is dropped. */
export const VOICE_UPLOAD_IDLE_MS = 2 * 60_000;

interface Upload {
  readonly chunks: Uint8Array[];
  received: number;
  touchedAt: number;
}

export type VoiceUploadAppendResult =
  | { readonly ok: true; readonly receivedBytes: number }
  | { readonly ok: false; readonly reason: "busy" | "too-long" | "invalid-audio" };

export function makeVoiceUploads(options: { readonly now?: () => number } = {}) {
  const now = options.now ?? (() => Date.now());
  const uploads = new Map<string, Upload>();

  const prune = () => {
    const cutoff = now() - VOICE_UPLOAD_IDLE_MS;
    for (const [id, upload] of uploads) if (upload.touchedAt < cutoff) uploads.delete(id);
  };

  return {
    /**
     * Adds `bytes` at `offset`. A chunk the upload already holds (a resend) is
     * acknowledged without change; a gap is refused.
     */
    append: (id: string, offset: number, bytes: Uint8Array): VoiceUploadAppendResult => {
      prune();
      let upload = uploads.get(id);
      if (!upload) {
        if (offset !== 0) return { ok: false, reason: "invalid-audio" };
        if (uploads.size >= VOICE_UPLOADS_PER_CONNECTION) return { ok: false, reason: "busy" };
        upload = { chunks: [], received: 0, touchedAt: now() };
        uploads.set(id, upload);
      }
      upload.touchedAt = now();
      if (offset + bytes.byteLength <= upload.received) {
        return { ok: true, receivedBytes: upload.received };
      }
      if (offset !== upload.received) return { ok: false, reason: "invalid-audio" };
      if (upload.received + bytes.byteLength > VOICE_RECORDING_MAX_PCM_BYTES) {
        uploads.delete(id);
        return { ok: false, reason: "too-long" };
      }
      upload.chunks.push(bytes);
      upload.received += bytes.byteLength;
      return { ok: true, receivedBytes: upload.received };
    },
    /** Removes the upload and returns its bytes when it holds exactly `totalBytes`. */
    take: (id: string, totalBytes: number): Uint8Array | null => {
      prune();
      const upload = uploads.get(id);
      uploads.delete(id);
      if (!upload || upload.received !== totalBytes || totalBytes === 0 || totalBytes % 2 !== 0) {
        return null;
      }
      const joined = new Uint8Array(totalBytes);
      let at = 0;
      for (const chunk of upload.chunks) {
        joined.set(chunk, at);
        at += chunk.byteLength;
      }
      return joined;
    },
    cancel: (id: string) => {
      uploads.delete(id);
    },
    clear: () => uploads.clear(),
    get size() {
      prune();
      return uploads.size;
    },
  };
}

/** Decodes a base64 chunk strictly; null for anything that is not canonical base64. */
export function decodeVoiceChunk(chunk: string): Uint8Array | null {
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(chunk) || chunk.length % 4 !== 0) return null;
  const bytes = Buffer.from(chunk, "base64");
  return bytes.byteLength > 0
    ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)
    : null;
}
