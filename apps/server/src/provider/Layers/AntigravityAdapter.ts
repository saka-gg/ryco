/**
 * AntigravityAdapter — Google Antigravity (`agy acp`) through the shared ACP adapter
 * (`makeAcpAdapter`): models through the ACP model API, and the session mode set from the
 * thread's access and interaction modes before every turn.
 *
 * @module AntigravityAdapter
 */
import {
  type AntigravitySettings,
  type ModelSelection,
  type ProviderInteractionMode,
  ProviderDriverKind,
  type RuntimeMode,
  type ThreadId,
} from "@ryco/contracts";
import * as Effect from "effect/Effect";

import { mapAcpToAdapterError } from "../acp/AcpAdapterSupport.ts";
import {
  applyAcpModelSelection,
  currentAcpModelIdFromSessionSetup,
} from "../acp/AcpModelSelection.ts";
import type { AcpSessionRuntimeShape } from "../acp/AcpSessionRuntime.ts";
import {
  antigravitySessionModeId,
  makeAntigravityAcpRuntime,
  resolveAntigravityAcpModelId,
} from "../acp/AntigravityAcpSupport.ts";
import {
  type AcpAdapterLiveOptions,
  type AcpModelState,
  type AcpSessionConfiguration,
  makeAcpAdapter,
} from "./AcpAdapter.ts";

const PROVIDER = ProviderDriverKind.make("antigravity");

export type AntigravityAdapterLiveOptions = Pick<
  AcpAdapterLiveOptions,
  "environment" | "nativeEventLogPath" | "nativeEventLogger" | "instanceId" | "processPriority"
>;

/**
 * Antigravity commands the composer does not offer: `/logout` signs the CLI out for every client
 * on the node, which Ryco leaves to the terminal.
 */
export const ANTIGRAVITY_HIDDEN_SLASH_COMMANDS: ReadonlySet<string> = new Set(["logout"]);

export const ANTIGRAVITY_REFUSED_SLASH_COMMANDS: ReadonlyMap<string, string> = new Map([
  ["logout", "Sign the Antigravity CLI out in a terminal with `agy` instead of /logout."],
]);

const configureAntigravitySession = (input: {
  readonly runtime: AcpSessionRuntimeShape;
  readonly threadId: ThreadId;
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode | undefined;
  readonly modelSelection: ModelSelection | undefined;
  readonly currentModelId: string | undefined;
}): Effect.Effect<AcpModelState, ReturnType<typeof mapAcpToAdapterError>> =>
  Effect.gen(function* () {
    const currentModelId = yield* applyAcpModelSelection({
      runtime: input.runtime,
      currentModelId: input.currentModelId,
      requestedModelId: resolveAntigravityAcpModelId(input.modelSelection?.model) || undefined,
      mapError: (cause) =>
        mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_model", cause),
    });
    const modeId = antigravitySessionModeId({
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      modeState: yield* input.runtime.getModeState,
    });
    if (modeId !== undefined) {
      yield* input.runtime
        .setMode(modeId)
        .pipe(
          Effect.mapError((cause) =>
            mapAcpToAdapterError(PROVIDER, input.threadId, "session/set_mode", cause),
          ),
        );
    }
    return { model: currentModelId, currentModelId };
  });

const antigravitySessionConfiguration: AcpSessionConfiguration = {
  start: ({ runtime, threadId, runtimeMode, modelSelection, started }) =>
    configureAntigravitySession({
      runtime,
      threadId,
      runtimeMode,
      interactionMode: undefined,
      modelSelection,
      currentModelId: currentAcpModelIdFromSessionSetup(started.sessionSetupResult),
    }),
  turn: ({ runtime, threadId, session, interactionMode, modelSelection, currentModelId }) =>
    configureAntigravitySession({
      runtime,
      threadId,
      runtimeMode: session.runtimeMode,
      interactionMode,
      modelSelection,
      currentModelId,
    }),
};

export function makeAntigravityAdapter(
  settings: AntigravitySettings,
  options?: AntigravityAdapterLiveOptions,
) {
  return makeAcpAdapter({
    ...options,
    provider: PROVIDER,
    normalizeModel: resolveAntigravityAcpModelId,
    respectPromptCapabilities: true,
    hiddenCommands: ANTIGRAVITY_HIDDEN_SLASH_COMMANDS,
    refusedCommands: ANTIGRAVITY_REFUSED_SLASH_COMMANDS,
    sessionConfiguration: antigravitySessionConfiguration,
    makeRuntime: (input) =>
      makeAntigravityAcpRuntime({
        ...input,
        antigravitySettings: settings,
        ...(options?.environment ? { environment: options.environment } : {}),
      }),
    labels: {
      readyReason: "Antigravity ACP session ready",
      rollbackUnsupportedDetail: "Antigravity does not support conversation rollback.",
    },
  });
}
