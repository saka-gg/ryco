import { Deferred, Effect } from "effect";
import {
  VoiceError,
  WS_METHODS,
  type ServerSettings,
  type ServerSettingsError,
} from "@ryco/contracts";

import type { VoiceFetch } from "../voice/cloudTranscription.ts";
import { decodeVoiceChunk, makeVoiceUploads } from "../voice/voiceUploads.ts";
import { defineWsHandlers, type WsRpcContext } from "./context.ts";

/**
 * The cloud providers' clients and the WAV encoder load with the first status read or
 * transcription, so a node nobody dictates on never evaluates them (serverBundleBoundaries.test.ts).
 */
const loadCloudTranscription = Effect.promise(() => import("../voice/cloudTranscription.ts"));
const loadVoicePcm = Effect.promise(() => import("@ryco/shared/voicePcm"));

/** Transcriptions running at once on this server, across connections. */
const MAX_CONCURRENT_TRANSCRIPTIONS = 4;
let runningTranscriptions = 0;

const voiceFailure = (reason: VoiceError["reason"], provider?: VoiceError["provider"]) =>
  new VoiceError({ reason, ...(provider ? { provider } : {}) });

/**
 * Cloud dictation for one authenticated connection: recordings arrive in
 * chunks, then one transcription sends the whole recording to the chosen
 * provider with a key this environment already holds. Upload state lives as
 * long as the connection and is dropped when taken, cancelled or idle;
 * closing the connection interrupts a transcription in flight.
 */
export interface VoiceHandlerContext {
  readonly ownerEffect: WsRpcContext["ownerEffect"];
  readonly serverSettings: {
    /** Materialized: sensitive environment variables hold their values. */
    readonly getSettings: Effect.Effect<
      Pick<ServerSettings, "providerInstances">,
      ServerSettingsError
    >;
  };
}

export const makeVoiceHandlers = (
  ctx: VoiceHandlerContext,
  options: {
    readonly fetch?: VoiceFetch;
    readonly processEnvironment?: Readonly<Record<string, string | undefined>>;
  } = {},
) => {
  const fetch: VoiceFetch = options.fetch ?? ((url, init) => globalThis.fetch(url, init));
  const environment = options.processEnvironment ?? process.env;
  const uploads = makeVoiceUploads();
  const inFlight = new Map<string, Deferred.Deferred<never, VoiceError>>();
  const settings = ctx.serverSettings.getSettings.pipe(
    Effect.mapError(() => voiceFailure("unavailable")),
  );

  return defineWsHandlers({
    [WS_METHODS.voiceGetStatus]: () =>
      ctx.ownerEffect(
        WS_METHODS.voiceGetStatus,
        Effect.all([loadCloudTranscription, settings]).pipe(
          Effect.map(([cloud, current]) => ({
            cloud: cloud.voiceProviderStatuses(current, environment),
          })),
        ),
      ),
    [WS_METHODS.voiceUploadChunk]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.voiceUploadChunk,
        Effect.suspend(() => {
          if (inFlight.has(input.uploadId)) return Effect.fail(voiceFailure("invalid-audio"));
          const bytes = decodeVoiceChunk(input.chunk);
          if (!bytes) return Effect.fail(voiceFailure("invalid-audio"));
          const appended = uploads.append(input.uploadId, input.offset, bytes);
          return appended.ok
            ? Effect.succeed({ receivedBytes: appended.receivedBytes })
            : Effect.fail(voiceFailure(appended.reason));
        }),
      ),
    [WS_METHODS.voiceTranscribe]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.voiceTranscribe,
        Effect.acquireUseRelease(
          Effect.gen(function* () {
            if (inFlight.size > 0 || runningTranscriptions >= MAX_CONCURRENT_TRANSCRIPTIONS) {
              uploads.cancel(input.uploadId);
              return yield* voiceFailure("busy", input.provider);
            }
            const pcm = uploads.take(input.uploadId, input.totalBytes);
            if (!pcm) return yield* voiceFailure("invalid-audio", input.provider);
            if (input.provider === "openrouter" && !input.model) {
              return yield* voiceFailure("model-unavailable", input.provider);
            }
            const cancelled = yield* Deferred.make<never, VoiceError>();
            inFlight.set(input.uploadId, cancelled);
            runningTranscriptions += 1;
            return { pcm, cancelled };
          }),
          ({ pcm, cancelled }) =>
            Effect.gen(function* () {
              const cloud = yield* loadCloudTranscription;
              const key = cloud.resolveVoiceProviderKey(
                input.provider,
                yield* settings,
                environment,
              );
              if (!key) return yield* voiceFailure("missing-key", input.provider);
              const { pcm16ToWav } = yield* loadVoicePcm;
              const text = yield* Effect.raceFirst(
                cloud.transcribeWithProvider({
                  provider: input.provider,
                  key: key.key,
                  wav: pcm16ToWav(pcm),
                  language: input.language,
                  model: input.model,
                  fetch,
                }),
                Deferred.await(cancelled),
              );
              return { text };
            }),
          () =>
            Effect.sync(() => {
              inFlight.delete(input.uploadId);
              runningTranscriptions -= 1;
            }),
        ),
      ),
    [WS_METHODS.voiceCancelUpload]: (input) =>
      ctx.ownerEffect(
        WS_METHODS.voiceCancelUpload,
        Effect.gen(function* () {
          uploads.cancel(input.uploadId);
          const running = inFlight.get(input.uploadId);
          if (running) yield* Deferred.fail(running, voiceFailure("cancelled"));
          return {};
        }),
      ),
  });
};
