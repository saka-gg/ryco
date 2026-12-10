// Sends a finished recording to the environment for cloud transcription.
// Chunks fit one relay frame each, so a hosted client dictates through the
// relay like a direct one; the environment holds the provider key.

import {
  VOICE_RECORDING_MAX_PCM_BYTES,
  VOICE_UPLOAD_CHUNK_BYTES,
  type VoiceCancelUploadInput,
  type VoiceCloudModelId,
  type VoiceCloudProvider,
  type VoiceErrorReason,
  type VoiceTranscribeInput,
  type VoiceTranscribeResult,
  type VoiceUploadChunkInput,
  type VoiceUploadChunkResult,
} from "@ryco/contracts/voice";

import type { DictationErrorCode } from "./model.ts";
import { bytesToBase64 } from "@ryco/shared/voicePcm";

/** The environment's voice RPCs (`WsRpcClient.voice`). */
export interface VoiceTranscriptionPort {
  readonly uploadChunk: (input: VoiceUploadChunkInput) => Promise<VoiceUploadChunkResult>;
  readonly transcribe: (input: VoiceTranscribeInput) => Promise<VoiceTranscribeResult>;
  readonly cancelUpload: (input: VoiceCancelUploadInput) => Promise<unknown>;
}

/** A dictation failure with the code `describeDictationError` explains. */
export class DictationFailure extends Error {
  readonly code: DictationErrorCode;
  constructor(code: DictationErrorCode) {
    super(`Dictation failed: ${code}`);
    this.name = "DictationFailure";
    this.code = code;
  }
}

const VOICE_ERROR_REASONS: ReadonlySet<VoiceErrorReason> = new Set<VoiceErrorReason>([
  "missing-key",
  "rejected-key",
  "rate-limit",
  "unavailable",
  "model-unavailable",
  "invalid-audio",
  "too-long",
  "busy",
  "cancelled",
]);

/** The dictation code for whatever an RPC rejected with. */
export function dictationCodeForRpcError(error: unknown): DictationErrorCode {
  if (error instanceof DictationFailure) return error.code;
  if (typeof error === "object" && error !== null && "_tag" in error) {
    const tag = (error as { readonly _tag: unknown })._tag;
    if (tag === "VoiceError") {
      const reason = (error as { readonly reason?: unknown }).reason;
      if (typeof reason === "string" && VOICE_ERROR_REASONS.has(reason as VoiceErrorReason)) {
        return reason as VoiceErrorReason;
      }
      return "unavailable";
    }
    // Authorization failed or the role cannot operate the environment.
    if (tag === "AuthRpcError") return "disconnected";
  }
  return "disconnected";
}

function randomUploadId(): string {
  // Web, React Native (Hermes) and Node all provide `crypto.randomUUID`; client-runtime's lib
  // has no DOM types.
  return (globalThis as unknown as { readonly crypto: { randomUUID(): string } }).crypto
    .randomUUID()
    .replaceAll("-", "");
}

/**
 * Uploads `pcm` (16 kHz mono 16-bit) and returns the transcript. An abort
 * stops between chunks, tells the environment to drop what it holds, and
 * throws `DictationFailure("cancelled")`.
 */
export async function transcribeThroughEnvironment(
  port: VoiceTranscriptionPort,
  input: {
    readonly pcm: Uint8Array;
    readonly provider: VoiceCloudProvider;
    readonly model?: VoiceCloudModelId | undefined;
    readonly language: string | null;
    readonly signal: AbortSignal;
    readonly uploadId?: string;
  },
): Promise<string> {
  if (input.pcm.byteLength === 0) return "";
  if (input.pcm.byteLength > VOICE_RECORDING_MAX_PCM_BYTES) throw new DictationFailure("too-long");
  const uploadId = input.uploadId ?? randomUploadId();
  const checkAborted = () => {
    if (input.signal.aborted) throw new DictationFailure("cancelled");
  };
  // Settles on abort at once, so a cancel releases the composer without waiting for the RPC;
  // the `finally` below then tells the environment to stop.
  const abortable = <T>(promise: Promise<T>) =>
    new Promise<T>((resolve, reject) => {
      const onAbort = () => reject(new DictationFailure("cancelled"));
      if (input.signal.aborted) return onAbort();
      input.signal.addEventListener("abort", onAbort, { once: true });
      promise.then(
        (value) => {
          input.signal.removeEventListener("abort", onAbort);
          resolve(value);
        },
        (error: unknown) => {
          input.signal.removeEventListener("abort", onAbort);
          reject(error);
        },
      );
    });
  let uploaded = false;
  try {
    for (let offset = 0; offset < input.pcm.byteLength; offset += VOICE_UPLOAD_CHUNK_BYTES) {
      checkAborted();
      const chunk = input.pcm.subarray(offset, offset + VOICE_UPLOAD_CHUNK_BYTES);
      uploaded = true;
      const result = await abortable(
        port.uploadChunk({ uploadId, offset, chunk: bytesToBase64(chunk) }),
      );
      if (result.receivedBytes !== offset + chunk.byteLength) {
        throw new DictationFailure("invalid-audio");
      }
    }
    checkAborted();
    const result = await abortable(
      port.transcribe({
        uploadId,
        totalBytes: input.pcm.byteLength,
        provider: input.provider,
        ...(input.provider === "openrouter" && input.model ? { model: input.model } : {}),
        language: input.language,
      }),
    );
    uploaded = false;
    checkAborted();
    return result.text.trim();
  } catch (error) {
    throw error instanceof DictationFailure
      ? error
      : new DictationFailure(dictationCodeForRpcError(error));
  } finally {
    // The environment drops a finished upload itself; an abandoned one is released here
    // instead of waiting for its expiry.
    if (uploaded) void port.cancelUpload({ uploadId }).catch(() => undefined);
  }
}
