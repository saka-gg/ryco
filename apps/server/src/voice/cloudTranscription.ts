/**
 * Cloud transcription of a dictation recording with a key this environment
 * already has. Ryco stores no separate voice key: a provider's key is read
 * from the environment variables saved for a provider instance (sensitive
 * ones come out of the secret store) or from this server's own environment.
 * Clients only learn whether a key exists and where it was found.
 *
 * Request shapes follow T3 Code's CloudSpeech (MIT).
 *
 * @module cloudTranscription
 */
import {
  VOICE_CLOUD_PROVIDER_KEY_VARIABLES,
  VoiceCloudProvider,
  VoiceError,
  type ServerSettings,
  type VoiceCloudProviderStatus,
  type VoiceKeySource,
} from "@ryco/contracts";
import { Effect, Schema } from "effect";

const isVoiceError = Schema.is(VoiceError);

export interface VoiceProviderKey {
  readonly key: string;
  readonly source: VoiceKeySource;
}

/** Longest a provider may take to answer, model downloads on its side included. */
export const VOICE_TRANSCRIPTION_TIMEOUT_MS = 120_000;
/** Largest transcript accepted from a provider. */
const MAX_TRANSCRIPT_RESPONSE_BYTES = 1024 * 1024;

const ENDPOINTS = {
  openai: { url: "https://api.openai.com/v1/audio/transcriptions", model: "gpt-transcribe" },
  xai: { url: "https://api.x.ai/v1/stt", model: "grok-voice-transcribe-2.0" },
  openrouter: { url: "https://openrouter.ai/api/v1/audio/transcriptions" },
} as const;

function usableKey(value: string | undefined): string | null {
  const trimmed = value?.trim();
  // A key is one printable token; anything else (a redaction marker, a stray newline) is no key.
  return trimmed && /^[\x21-\x7e]{8,512}$/.test(trimmed) ? trimmed : null;
}

/**
 * The key for `provider`: an enabled provider instance's environment variable
 * first (in settings order), then a disabled one's, then this server's own
 * environment. `settings` must be materialized (sensitive values read).
 */
export function resolveVoiceProviderKey(
  provider: VoiceCloudProvider,
  settings: Pick<ServerSettings, "providerInstances">,
  processEnvironment: Readonly<Record<string, string | undefined>>,
): VoiceProviderKey | null {
  const variable = VOICE_CLOUD_PROVIDER_KEY_VARIABLES[provider];
  const instances = Object.values(settings.providerInstances);
  for (const enabled of [true, false]) {
    for (const instance of instances) {
      if ((instance.enabled !== false) !== enabled) continue;
      const entry = instance.environment?.find((candidate) => candidate.name === variable);
      const key = usableKey(entry?.value);
      if (key) return { key, source: "provider-instance" };
    }
  }
  const key = usableKey(processEnvironment[variable]);
  return key ? { key, source: "server-environment" } : null;
}

export function voiceProviderStatuses(
  settings: Pick<ServerSettings, "providerInstances">,
  processEnvironment: Readonly<Record<string, string | undefined>>,
): ReadonlyArray<VoiceCloudProviderStatus> {
  return VoiceCloudProvider.literals.map((provider) => ({
    provider,
    keyVariable: VOICE_CLOUD_PROVIDER_KEY_VARIABLES[provider],
    keySource: resolveVoiceProviderKey(provider, settings, processEnvironment)?.source ?? null,
  }));
}

/** `de-AT` → `de`: the providers take an ISO 639-1 language. */
export function providerLanguage(language: string | null): string | null {
  const primary = language?.split("-")[0]?.toLowerCase();
  return primary && /^[a-z]{2,3}$/.test(primary) ? primary : null;
}

export type VoiceFetch = (url: string, init: RequestInit) => Promise<Response>;

function requestFor(
  provider: VoiceCloudProvider,
  key: string,
  wav: Uint8Array,
  language: string | null,
  model: string | undefined,
): { readonly url: string; readonly init: RequestInit } {
  const headers: Record<string, string> = { authorization: `Bearer ${key}` };
  if (provider === "openrouter") {
    headers["content-type"] = "application/json";
    return {
      url: ENDPOINTS.openrouter.url,
      init: {
        method: "POST",
        headers,
        body: JSON.stringify({
          model,
          input_audio: { data: Buffer.from(wav).toString("base64"), format: "wav" },
          ...(language ? { language } : {}),
          // Ask OpenRouter for a zero-data-retention route.
          provider: { zdr: true },
        }),
      },
    };
  }
  const form = new FormData();
  form.set("model", ENDPOINTS[provider].model);
  if (language) {
    form.set(provider === "openai" ? "languages[]" : "language", language);
    if (provider === "xai") form.set("format", "true");
  }
  // xAI ignores options that follow the file part.
  form.set("file", new Blob([wav], { type: "audio/wav" }), "dictation.wav");
  return { url: ENDPOINTS[provider].url, init: { method: "POST", headers, body: form } };
}

function reasonForStatus(provider: VoiceCloudProvider, status: number): VoiceError["reason"] {
  if (status === 429) return "rate-limit";
  if (status === 401 || status === 402 || status === 403) return "rejected-key";
  if (status === 404 && provider === "openrouter") return "model-unavailable";
  return "unavailable";
}

async function readTranscript(response: Response): Promise<string | null> {
  const length = Number(response.headers.get("content-length") ?? "0");
  if (length > MAX_TRANSCRIPT_RESPONSE_BYTES) return null;
  const body = await response.text();
  if (body.length > MAX_TRANSCRIPT_RESPONSE_BYTES) return null;
  try {
    const parsed: unknown = JSON.parse(body);
    if (typeof parsed === "object" && parsed !== null && "text" in parsed) {
      const text = (parsed as { readonly text: unknown }).text;
      return typeof text === "string" ? text : null;
    }
  } catch {
    // Not JSON: unusable.
  }
  return null;
}

/**
 * Sends `wav` to the provider and returns its transcript. Interrupting the
 * effect aborts the request. The key never appears in an error.
 */
export const transcribeWithProvider = (input: {
  readonly provider: VoiceCloudProvider;
  readonly key: string;
  readonly wav: Uint8Array;
  readonly language: string | null;
  readonly model?: string | undefined;
  readonly fetch: VoiceFetch;
}) => {
  const { provider } = input;
  const failure = (reason: VoiceError["reason"]) => new VoiceError({ reason, provider });
  return Effect.tryPromise({
    try: async (signal) => {
      const { url, init } = requestFor(
        provider,
        input.key,
        input.wav,
        providerLanguage(input.language),
        input.model,
      );
      const response = await input.fetch(url, { ...init, redirect: "error", signal });
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined);
        throw failure(reasonForStatus(provider, response.status));
      }
      const text = await readTranscript(response);
      if (text === null) throw failure("unavailable");
      return text.replace(/\s+/g, " ").trim();
    },
    catch: (error) => (isVoiceError(error) ? error : failure("unavailable")),
  }).pipe(
    Effect.timeoutOrElse({
      duration: VOICE_TRANSCRIPTION_TIMEOUT_MS,
      orElse: () => Effect.fail(failure("unavailable")),
    }),
  );
};
