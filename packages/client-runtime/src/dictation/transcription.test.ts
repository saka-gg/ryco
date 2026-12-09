import { VOICE_UPLOAD_CHUNK_BYTES, VoiceError } from "@ryco/contracts/voice";
import { describe, expect, it } from "vite-plus/test";

import {
  dictationCodeForRpcError,
  DictationFailure,
  transcribeThroughEnvironment,
  type VoiceTranscriptionPort,
} from "./transcription.ts";

function fakePort(overrides: Partial<VoiceTranscriptionPort> = {}) {
  const calls: string[] = [];
  let received = 0;
  const port: VoiceTranscriptionPort = {
    uploadChunk: async (input) => {
      calls.push(`chunk:${input.offset}`);
      received = input.offset + Buffer.from(input.chunk, "base64").byteLength;
      return { receivedBytes: received };
    },
    transcribe: async (input) => {
      calls.push(`transcribe:${input.totalBytes}:${input.provider}:${input.model ?? "-"}`);
      return { text: " hello there " };
    },
    cancelUpload: async () => {
      calls.push("cancel");
      return {};
    },
    ...overrides,
  };
  return { port, calls };
}

describe("transcribeThroughEnvironment", () => {
  it("uploads relay-sized chunks in order, then transcribes", async () => {
    const { port, calls } = fakePort();
    const pcm = new Uint8Array(VOICE_UPLOAD_CHUNK_BYTES * 2 + 10);
    const text = await transcribeThroughEnvironment(port, {
      pcm,
      provider: "openrouter",
      model: "openai/whisper-large-v3-turbo",
      language: "en-US",
      signal: new AbortController().signal,
      uploadId: "id",
    });
    expect(text).toBe("hello there");
    expect(calls).toEqual([
      "chunk:0",
      `chunk:${VOICE_UPLOAD_CHUNK_BYTES}`,
      `chunk:${VOICE_UPLOAD_CHUNK_BYTES * 2}`,
      `transcribe:${pcm.byteLength}:openrouter:openai/whisper-large-v3-turbo`,
    ]);
  });

  it("returns nothing for an empty recording without calling the environment", async () => {
    const { port, calls } = fakePort();
    await expect(
      transcribeThroughEnvironment(port, {
        pcm: new Uint8Array(),
        provider: "openai",
        language: null,
        signal: new AbortController().signal,
      }),
    ).resolves.toBe("");
    expect(calls).toEqual([]);
  });

  it("an abort during transcription settles at once and releases the upload", async () => {
    const controller = new AbortController();
    const { port, calls } = fakePort({
      transcribe: () => {
        controller.abort();
        return new Promise(() => undefined);
      },
    });
    await expect(
      transcribeThroughEnvironment(port, {
        pcm: new Uint8Array(4),
        provider: "openai",
        language: null,
        signal: controller.signal,
      }),
    ).rejects.toEqual(new DictationFailure("cancelled"));
    expect(calls).toEqual(["chunk:0", "cancel"]);
  });

  it("maps the environment's refusals to dictation codes", async () => {
    const { port } = fakePort({
      transcribe: () => Promise.reject(new VoiceError({ reason: "missing-key", provider: "xai" })),
    });
    const failure = await transcribeThroughEnvironment(port, {
      pcm: new Uint8Array(4),
      provider: "xai",
      language: null,
      signal: new AbortController().signal,
    }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(DictationFailure);
    expect((failure as DictationFailure).code).toBe("missing-key");
    expect(dictationCodeForRpcError({ _tag: "AuthRpcError" })).toBe("disconnected");
    expect(dictationCodeForRpcError(new Error("socket closed"))).toBe("disconnected");
  });
});
