import * as Effect from "effect/Effect";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";

export function currentAcpModelIdFromSessionSetup(
  sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse,
): string | undefined {
  const option = sessionSetupResult.configOptions?.find(
    (entry) => entry.category === "model" && entry.type === "select",
  );
  return (
    sessionSetupResult.models?.currentModelId?.trim() ||
    (typeof option?.currentValue === "string" ? option.currentValue : undefined)
  );
}

/**
 * The models a session offers: its ACP model list, or else the choices of its `model` session
 * config option (agents that publish models only as a session option).
 */
export function acpSessionModelChoices(
  sessionSetupResult:
    | EffectAcpSchema.LoadSessionResponse
    | EffectAcpSchema.NewSessionResponse
    | EffectAcpSchema.ResumeSessionResponse,
): ReadonlyArray<{ readonly slug: string; readonly name: string }> {
  const fromModels = (sessionSetupResult.models?.availableModels ?? []).flatMap((model) =>
    model.modelId.trim() ? [{ slug: model.modelId, name: model.name || model.modelId }] : [],
  );
  if (fromModels.length > 0) return fromModels;
  const option = sessionSetupResult.configOptions?.find(
    (entry) => entry.category === "model" && entry.type === "select",
  );
  if (option?.type !== "select") return [];
  return option.options
    .flatMap((entry) => ("value" in entry ? [entry] : entry.options))
    .flatMap((choice) =>
      choice.value.trim() ? [{ slug: choice.value, name: choice.name || choice.value }] : [],
    );
}

export function applyAcpModelSelection<E>(input: {
  readonly runtime: Pick<AcpSessionRuntimeShape, "setSessionModel">;
  readonly currentModelId: string | undefined;
  readonly requestedModelId: string | undefined;
  readonly mapError: (cause: EffectAcpErrors.AcpError) => E;
}): Effect.Effect<string | undefined, E> {
  const shouldSwitchModel =
    input.requestedModelId !== undefined && input.requestedModelId !== input.currentModelId;
  if (!shouldSwitchModel) {
    return Effect.succeed(input.currentModelId);
  }
  return input.runtime
    .setSessionModel(input.requestedModelId)
    .pipe(Effect.mapError(input.mapError), Effect.as(input.requestedModelId));
}
