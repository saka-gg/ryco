import * as Schema from "effect/Schema";
import { NonNegativeInt, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Voice: dictation into composers (speech to text) and read aloud (text to
 * speech).
 *
 * Speech either stays on the device (iOS speech recognition, Apple Speech on
 * the Mac desktop app, a browser's on-device recognizer, system voices) or,
 * only when the person picks one on that device, a finished recording goes to
 * a cloud transcription service through the environment. The environment
 * holds the API key (one already saved for a provider instance, or its own
 * process environment); no client ever receives or stores it.
 *
 * Recordings travel as 16 kHz mono 16-bit little-endian PCM in numbered
 * chunks small enough for one relay frame, so a hosted (relay) client can
 * dictate like a direct one. The environment wraps them in WAV for the
 * provider.
 *
 * @module voice
 */

/** Cloud transcription services the environment can call with a key it already has. */
export const VoiceCloudProvider = Schema.Literals(["openai", "xai", "openrouter"]);
export type VoiceCloudProvider = typeof VoiceCloudProvider.Type;

/** The environment variable each provider's key is read from. */
export const VOICE_CLOUD_PROVIDER_KEY_VARIABLES: Readonly<Record<VoiceCloudProvider, string>> = {
  openai: "OPENAI_API_KEY",
  xai: "XAI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

/** Sample rate of uploaded recordings. */
export const VOICE_PCM_SAMPLE_RATE = 16_000;
/** The longest recording one dictation may upload. */
export const VOICE_RECORDING_MAX_SECONDS = 5 * 60;
/** 16-bit mono PCM bytes for the longest recording. */
export const VOICE_RECORDING_MAX_PCM_BYTES =
  VOICE_PCM_SAMPLE_RATE * 2 * VOICE_RECORDING_MAX_SECONDS;
/** Raw bytes per upload chunk; base64 keeps one chunk inside a single relay data frame. */
export const VOICE_UPLOAD_CHUNK_BYTES = 160 * 1_024;
/** Base64 characters per chunk (4 per 3 bytes, rounded up). */
export const VOICE_UPLOAD_CHUNK_BASE64_MAX_LENGTH = Math.ceil(VOICE_UPLOAD_CHUNK_BYTES / 3) * 4;

/** A client-minted id for one recording's upload. */
export const VoiceUploadId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(64),
  Schema.isPattern(/^[A-Za-z0-9_-]+$/),
);
export type VoiceUploadId = typeof VoiceUploadId.Type;

/** A BCP 47 language tag, or `null` for the provider's own detection. */
export const VoiceLanguage = Schema.NullOr(
  TrimmedNonEmptyString.check(Schema.isMaxLength(35), Schema.isPattern(/^[A-Za-z0-9-]+$/)),
);
export type VoiceLanguage = typeof VoiceLanguage.Type;

/** An OpenRouter model id such as `openai/whisper-large-v3-turbo`. */
export const VoiceCloudModelId = TrimmedNonEmptyString.check(
  Schema.isMaxLength(128),
  Schema.isPattern(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/),
);
export type VoiceCloudModelId = typeof VoiceCloudModelId.Type;

export const DEFAULT_OPENROUTER_TRANSCRIPTION_MODEL: VoiceCloudModelId =
  "openai/whisper-large-v3-turbo";

/** Where the environment found a provider's key; nothing about the key itself. */
export const VoiceKeySource = Schema.Literals(["provider-instance", "server-environment"]);
export type VoiceKeySource = typeof VoiceKeySource.Type;

export const VoiceCloudProviderStatus = Schema.Struct({
  provider: VoiceCloudProvider,
  /** The environment variable the key is read from (`OPENAI_API_KEY`). */
  keyVariable: TrimmedNonEmptyString,
  keySource: Schema.NullOr(VoiceKeySource),
});
export type VoiceCloudProviderStatus = typeof VoiceCloudProviderStatus.Type;

export const VoiceStatusInput = Schema.Struct({});
export type VoiceStatusInput = typeof VoiceStatusInput.Type;

export const VoiceStatus = Schema.Struct({
  cloud: Schema.Array(VoiceCloudProviderStatus),
});
export type VoiceStatus = typeof VoiceStatus.Type;

/** One chunk of a recording, at its byte offset. Resending a chunk at the same offset is harmless. */
export const VoiceUploadChunkInput = Schema.Struct({
  uploadId: VoiceUploadId,
  offset: NonNegativeInt.check(Schema.isLessThanOrEqualTo(VOICE_RECORDING_MAX_PCM_BYTES - 1)),
  chunk: Schema.String.check(
    Schema.isMinLength(1),
    Schema.isMaxLength(VOICE_UPLOAD_CHUNK_BASE64_MAX_LENGTH),
  ),
});
export type VoiceUploadChunkInput = typeof VoiceUploadChunkInput.Type;

export const VoiceUploadChunkResult = Schema.Struct({
  /** Contiguous bytes the environment holds for this upload. */
  receivedBytes: NonNegativeInt,
});
export type VoiceUploadChunkResult = typeof VoiceUploadChunkResult.Type;

export const VoiceTranscribeInput = Schema.Struct({
  uploadId: VoiceUploadId,
  /** Every byte of the recording; the environment refuses a transcription missing any. */
  totalBytes: NonNegativeInt.check(Schema.isLessThanOrEqualTo(VOICE_RECORDING_MAX_PCM_BYTES)),
  provider: VoiceCloudProvider,
  /** OpenRouter only: the model to transcribe with. */
  model: Schema.optionalKey(VoiceCloudModelId),
  language: VoiceLanguage,
});
export type VoiceTranscribeInput = typeof VoiceTranscribeInput.Type;

export const VoiceTranscribeResult = Schema.Struct({ text: Schema.String });
export type VoiceTranscribeResult = typeof VoiceTranscribeResult.Type;

export const VoiceCancelUploadInput = Schema.Struct({ uploadId: VoiceUploadId });
export type VoiceCancelUploadInput = typeof VoiceCancelUploadInput.Type;

export const VoiceErrorReason = Schema.Literals([
  /** The environment has no key for the provider. */
  "missing-key",
  /** The provider refused the key (401, 402, 403). */
  "rejected-key",
  "rate-limit",
  /** The provider could not be reached or answered with something unusable. */
  "unavailable",
  "model-unavailable",
  /** The upload is unknown, incomplete or malformed. */
  "invalid-audio",
  "too-long",
  /** Too many recordings are uploading on this connection. */
  "busy",
  "cancelled",
]);
export type VoiceErrorReason = typeof VoiceErrorReason.Type;

export class VoiceError extends Schema.TaggedError<VoiceError>()("VoiceError", {
  reason: VoiceErrorReason,
  provider: Schema.optionalKey(VoiceCloudProvider),
}) {
  override get message(): string {
    return `Voice ${this.reason}${this.provider ? ` (${this.provider})` : ""}`;
  }
}

/**
 * Where dictation on this device sends speech. `device` never leaves it: iOS
 * on-device recognition, Apple Speech on the Mac app, or a browser's
 * on-device recognizer. `browser-service` is the browser's own recognition
 * service (Google for Chrome, Apple for Safari). The cloud providers go
 * through the environment. Each device chooses for itself.
 */
export const DictationSource = Schema.Literals([
  "device",
  "browser-service",
  "openai",
  "xai",
  "openrouter",
  "off",
]);
export type DictationSource = typeof DictationSource.Type;
export const DEFAULT_DICTATION_SOURCE: DictationSource = "device";

export function dictationCloudProvider(source: DictationSource): VoiceCloudProvider | null {
  return source === "openai" || source === "xai" || source === "openrouter" ? source : null;
}

/** Read-aloud speed bounds (a speech synthesis rate). */
export const READ_ALOUD_MIN_RATE = 0.5;
export const READ_ALOUD_MAX_RATE = 2;
export const ReadAloudRate = Schema.Number.check(
  Schema.isGreaterThanOrEqualTo(READ_ALOUD_MIN_RATE),
  Schema.isLessThanOrEqualTo(READ_ALOUD_MAX_RATE),
);
export type ReadAloudRate = typeof ReadAloudRate.Type;
