import {
  ProviderDriverKind,
  ProviderInstanceId,
  WS_METHODS,
  type ProviderInstanceConfig,
  type ServerSettings,
} from "@ryco/contracts";
import { describe, expect, it } from "@effect/vitest";
import { Deferred, Effect, Exit, Fiber } from "effect";

import {
  providerLanguage,
  resolveVoiceProviderKey,
  voiceProviderStatuses,
} from "../voice/cloudTranscription.ts";
import { decodeVoiceChunk, makeVoiceUploads, VOICE_UPLOAD_IDLE_MS } from "../voice/voiceUploads.ts";
import { makeVoiceHandlers, type VoiceHandlerContext } from "./voiceRpc.ts";

const KEY = "sk-test-0123456789";

const reasonOf = (error: { readonly _tag: string; readonly reason?: string }) =>
  error.reason ?? error._tag;

function settingsWith(
  instances: Record<
    string,
    { enabled?: boolean; environment?: Array<{ name: string; value: string; sensitive: boolean }> }
  >,
): Pick<ServerSettings, "providerInstances"> {
  return {
    providerInstances: Object.fromEntries(
      Object.entries(instances).map(
        ([id, instance]): [ProviderInstanceId, ProviderInstanceConfig] => [
          ProviderInstanceId.make(id),
          { driver: ProviderDriverKind.make("codex"), ...instance },
        ],
      ),
    ),
  };
}

function base64(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64");
}

function makeFixture(input: {
  readonly settings?: Pick<ServerSettings, "providerInstances">;
  readonly env?: Record<string, string>;
  readonly fetch?: (url: string, init: RequestInit) => Promise<Response>;
}) {
  const settings = input.settings ?? settingsWith({});
  const ctx: VoiceHandlerContext = {
    ownerEffect: (_method, effect) => effect,
    serverSettings: { getSettings: Effect.succeed(settings) },
  };
  const requests: Array<{ url: string; init: RequestInit }> = [];
  const handlers = makeVoiceHandlers(ctx, {
    processEnvironment: input.env ?? {},
    fetch: async (url, init) => {
      requests.push({ url, init });
      return input.fetch
        ? input.fetch(url, init)
        : Response.json({ text: "  add a test   for the microphone " });
    },
  });
  return { handlers, requests };
}

describe("voice key resolution", () => {
  it("prefers enabled provider instances, then disabled ones, then the server environment", () => {
    const settings = settingsWith({
      off: {
        enabled: false,
        environment: [{ name: "OPENAI_API_KEY", value: "sk-disabled-instance", sensitive: true }],
      },
      on: { environment: [{ name: "OPENAI_API_KEY", value: KEY, sensitive: true }] },
    });
    expect(resolveVoiceProviderKey("openai", settings, {})).toEqual({
      key: KEY,
      source: "provider-instance",
    });
    expect(
      resolveVoiceProviderKey("xai", settings, { XAI_API_KEY: "xai-from-environment" }),
    ).toEqual({ key: "xai-from-environment", source: "server-environment" });
    expect(resolveVoiceProviderKey("openrouter", settings, {})).toBeNull();
  });

  it("ignores values that cannot be a key", () => {
    const settings = settingsWith({
      a: { environment: [{ name: "OPENAI_API_KEY", value: "has space in it", sensitive: true }] },
    });
    expect(resolveVoiceProviderKey("openai", settings, { OPENAI_API_KEY: "short" })).toBeNull();
  });

  it("reports only where keys are found", () => {
    const statuses = voiceProviderStatuses(settingsWith({}), { OPENROUTER_API_KEY: KEY });
    expect(statuses).toEqual([
      { provider: "openai", keyVariable: "OPENAI_API_KEY", keySource: null },
      { provider: "xai", keyVariable: "XAI_API_KEY", keySource: null },
      {
        provider: "openrouter",
        keyVariable: "OPENROUTER_API_KEY",
        keySource: "server-environment",
      },
    ]);
    expect(JSON.stringify(statuses)).not.toContain(KEY);
  });

  it("sends providers the primary language subtag", () => {
    expect(providerLanguage("de-AT")).toBe("de");
    expect(providerLanguage(null)).toBeNull();
    expect(providerLanguage("not a tag")).toBeNull();
  });
});

describe("voice uploads", () => {
  it("appends in order, acknowledges resends, refuses gaps and drops idle uploads", () => {
    let now = 0;
    const uploads = makeVoiceUploads({ now: () => now });
    expect(uploads.append("a", 4, new Uint8Array(2))).toEqual({
      ok: false,
      reason: "invalid-audio",
    });
    expect(uploads.append("a", 0, new Uint8Array(4))).toEqual({ ok: true, receivedBytes: 4 });
    expect(uploads.append("a", 0, new Uint8Array(4))).toEqual({ ok: true, receivedBytes: 4 });
    expect(uploads.append("a", 8, new Uint8Array(2)).ok).toBe(false);
    expect(uploads.append("a", 4, new Uint8Array([1, 2]))).toEqual({ ok: true, receivedBytes: 6 });
    expect(uploads.take("a", 4)).toBeNull();
    expect(uploads.size).toBe(0);
    uploads.append("b", 0, new Uint8Array(2));
    uploads.append("c", 0, new Uint8Array(2));
    expect(uploads.append("d", 0, new Uint8Array(2))).toEqual({ ok: false, reason: "busy" });
    now += VOICE_UPLOAD_IDLE_MS + 1;
    expect(uploads.append("d", 0, new Uint8Array(2)).ok).toBe(true);
    expect(uploads.take("d", 2)).toEqual(new Uint8Array(2));
  });

  it("decodes only canonical base64", () => {
    expect(decodeVoiceChunk("AAEC")).toEqual(new Uint8Array([0, 1, 2]));
    expect(decodeVoiceChunk("AA=")).toBeNull();
    expect(decodeVoiceChunk("A$==")).toBeNull();
    expect(decodeVoiceChunk("")).toBeNull();
  });
});

describe("voice handlers", () => {
  it.effect("uploads in chunks and transcribes with the instance key as WAV", () =>
    Effect.gen(function* () {
      const { handlers, requests } = makeFixture({
        settings: settingsWith({
          codex: { environment: [{ name: "OPENAI_API_KEY", value: KEY, sensitive: true }] },
        }),
      });
      const pcm = new Uint8Array([1, 0, 2, 0, 3, 0, 4, 0]);
      yield* handlers[WS_METHODS.voiceUploadChunk]({
        uploadId: "u1",
        offset: 0,
        chunk: base64(pcm.subarray(0, 4)),
      });
      const second = yield* handlers[WS_METHODS.voiceUploadChunk]({
        uploadId: "u1",
        offset: 4,
        chunk: base64(pcm.subarray(4)),
      });
      expect(second.receivedBytes).toBe(8);
      const result = yield* handlers[WS_METHODS.voiceTranscribe]({
        uploadId: "u1",
        totalBytes: 8,
        provider: "openai",
        language: "de-DE",
      });
      expect(result).toEqual({ text: "add a test for the microphone" });
      expect(requests).toHaveLength(1);
      const { url, init } = requests[0]!;
      expect(url).toBe("https://api.openai.com/v1/audio/transcriptions");
      expect((init.headers as Record<string, string>).authorization).toBe(`Bearer ${KEY}`);
      expect(init.redirect).toBe("error");
      const form = init.body as FormData;
      expect(form.get("languages[]")).toBe("de");
      const file = form.get("file") as Blob;
      const wav = new Uint8Array(yield* Effect.promise(() => file.arrayBuffer()));
      expect(String.fromCharCode(...wav.subarray(0, 4))).toBe("RIFF");
      expect(wav.subarray(44)).toEqual(pcm);
      // The upload is consumed: transcribing it again finds nothing.
      const again = yield* Effect.exit(
        handlers[WS_METHODS.voiceTranscribe]({
          uploadId: "u1",
          totalBytes: 8,
          provider: "openai",
          language: null,
        }),
      );
      expect(Exit.isFailure(again)).toBe(true);
    }),
  );

  it.effect("fails without a key and never calls the provider", () =>
    Effect.gen(function* () {
      const { handlers, requests } = makeFixture({});
      yield* handlers[WS_METHODS.voiceUploadChunk]({ uploadId: "u", offset: 0, chunk: "AAAA" });
      const odd = yield* Effect.flip(
        handlers[WS_METHODS.voiceTranscribe]({
          uploadId: "u",
          totalBytes: 3,
          provider: "xai",
          language: null,
        }),
      );
      // Three bytes are not 16-bit PCM.
      expect(reasonOf(odd)).toBe("invalid-audio");
      yield* handlers[WS_METHODS.voiceUploadChunk]({ uploadId: "v", offset: 0, chunk: "AAA=" });
      const missing = yield* Effect.flip(
        handlers[WS_METHODS.voiceTranscribe]({
          uploadId: "v",
          totalBytes: 2,
          provider: "xai",
          language: null,
        }),
      );
      expect(reasonOf(missing)).toBe("missing-key");
      expect(requests).toHaveLength(0);
    }),
  );

  it.effect("maps provider refusals and sends OpenRouter the chosen model with ZDR", () =>
    Effect.gen(function* () {
      let status = 401;
      const { handlers, requests } = makeFixture({
        env: { OPENROUTER_API_KEY: KEY },
        fetch: async () => new Response("{}", { status }),
      });
      const run = (uploadId: string) =>
        handlers[WS_METHODS.voiceUploadChunk]({ uploadId, offset: 0, chunk: "AAA=" }).pipe(
          Effect.andThen(
            handlers[WS_METHODS.voiceTranscribe]({
              uploadId,
              totalBytes: 2,
              provider: "openrouter",
              model: "openai/whisper-large-v3-turbo",
              language: "en-US",
            }),
          ),
          Effect.flip,
        );
      expect(reasonOf(yield* run("a"))).toBe("rejected-key");
      status = 429;
      expect(reasonOf(yield* run("b"))).toBe("rate-limit");
      status = 404;
      expect(reasonOf(yield* run("c"))).toBe("model-unavailable");
      const body = JSON.parse(String(requests[0]!.init.body)) as Record<string, unknown>;
      expect(body).toMatchObject({
        model: "openai/whisper-large-v3-turbo",
        language: "en",
        provider: { zdr: true },
        input_audio: { format: "wav" },
      });
    }),
  );

  it.effect("cancelling interrupts the provider request", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const started = yield* Deferred.make<void>();
        let aborted = false;
        const { handlers } = makeFixture({
          env: { OPENAI_API_KEY: KEY },
          fetch: (_url, init) =>
            new Promise<Response>((_resolve, reject) => {
              Effect.runSync(Deferred.succeed(started, undefined));
              init.signal?.addEventListener("abort", () => {
                aborted = true;
                reject(new Error("aborted"));
              });
            }),
        });
        yield* handlers[WS_METHODS.voiceUploadChunk]({ uploadId: "x", offset: 0, chunk: "AAA=" });
        const fiber = yield* handlers[WS_METHODS.voiceTranscribe]({
          uploadId: "x",
          totalBytes: 2,
          provider: "openai",
          language: null,
        }).pipe(Effect.flip, Effect.forkScoped);
        yield* Deferred.await(started);
        yield* handlers[WS_METHODS.voiceCancelUpload]({ uploadId: "x" });
        const error = yield* Fiber.join(fiber);
        expect(reasonOf(error)).toBe("cancelled");
        expect(aborted).toBe(true);
      }),
    ),
  );
});
