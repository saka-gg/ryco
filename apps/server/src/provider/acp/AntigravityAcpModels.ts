/**
 * Antigravity's models as `agy acp` reports them, and how a turn's selection is applied.
 *
 * A session reports its models twice: the `model` config option lists the base models
 * (`gemini-4-neon`, `claude-opus-5-5`, …) and the `thought_level` option the selected model's
 * thinking levels, while the flat ACP model list names every pair (`gemini-4-neon-high`). Ryco
 * lists the base models with their thinking levels as an option, the way the CLI's own picker
 * does, and reads each model's levels off the flat list. Flat ids stored by older threads still
 * run, through `session/set_model`.
 */
import {
  ANTIGRAVITY_DEFAULT_MODEL,
  type ModelCapabilities,
  type ModelSelection,
  type ServerProviderModel,
} from "@ryco/contracts";
import { createModelCapabilities, getProviderOptionStringSelectionValue } from "@ryco/shared/model";
import * as Effect from "effect/Effect";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/schema";

import { buildSelectOptionDescriptor } from "../providerSnapshot.ts";
import { collectSessionConfigOptionValues } from "./AcpRuntimeModel.ts";
import type { AcpSessionRuntimeShape } from "./AcpSessionRuntime.ts";
import { resolveAntigravityAcpModelId } from "./AntigravityAcpSupport.ts";

/** Ryco's reasoning option id, so pickers show the level as the model's effort. */
export const ANTIGRAVITY_THINKING_OPTION_ID = "reasoning";

const EMPTY_CAPABILITIES: ModelCapabilities = createModelCapabilities({ optionDescriptors: [] });

type ConfigOptions = ReadonlyArray<EffectAcpSchema.SessionConfigOption> | null | undefined;
type SelectConfigOption = Extract<EffectAcpSchema.SessionConfigOption, { readonly type: "select" }>;

function selectConfigOption(configOptions: ConfigOptions, id: string) {
  return configOptions?.find(
    (option): option is SelectConfigOption =>
      option.type === "select" && (option.id === id || option.category === id),
  );
}

export const antigravityModelConfig = (configOptions: ConfigOptions) =>
  selectConfigOption(configOptions, "model");

export const antigravityThinkingConfig = (configOptions: ConfigOptions) =>
  selectConfigOption(configOptions, "thought_level");

function selectChoices(option: SelectConfigOption) {
  return option.options.flatMap((entry) => ("value" in entry ? [entry] : entry.options));
}

function thinkingCapabilities(
  thinking: SelectConfigOption,
  levels: ReadonlyArray<string>,
  defaultLevel: string | undefined,
): ModelCapabilities {
  const choices = selectChoices(thinking).filter((choice) => levels.includes(choice.value));
  if (choices.length === 0) return EMPTY_CAPABILITIES;
  return createModelCapabilities({
    optionDescriptors: [
      buildSelectOptionDescriptor({
        id: ANTIGRAVITY_THINKING_OPTION_ID,
        label: thinking.name.trim() || "Thinking Level",
        options: choices.map((choice) => ({
          value: choice.value,
          label: choice.name.trim() || choice.value,
          isDefault: choice.value === defaultLevel,
        })),
      }),
    ],
  });
}

/** The models of a CLI that reports no `model` option: its flat list as it stands. */
function flatModels(modelState: EffectAcpSchema.SessionModelState | null | undefined) {
  const seen = new Set<string>([ANTIGRAVITY_DEFAULT_MODEL]);
  return (modelState?.availableModels ?? []).flatMap((model): ServerProviderModel[] => {
    const slug = model.modelId.trim();
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [
      { slug, name: model.name.trim() || slug, isCustom: false, capabilities: EMPTY_CAPABILITIES },
    ];
  });
}

export interface AntigravitySessionModels {
  readonly models: ReadonlyArray<ServerProviderModel>;
  /** The capabilities of the model a new session starts on, for the "Antigravity default" entry. */
  readonly defaultCapabilities: ModelCapabilities;
}

/**
 * The account's models from a new session: each base model with the thinking levels the flat
 * list names for it. A new session's current level is each level's default, as the CLI keeps the
 * level when the model changes and the new model offers it.
 */
export function antigravityModelsFromSessionSetup(setup: {
  readonly configOptions?: ConfigOptions;
  readonly models?: EffectAcpSchema.SessionModelState | null | undefined;
}): AntigravitySessionModels {
  const modelConfig = antigravityModelConfig(setup.configOptions);
  if (!modelConfig)
    return { models: flatModels(setup.models), defaultCapabilities: EMPTY_CAPABILITIES };
  const thinking = antigravityThinkingConfig(setup.configOptions);
  const flatIds = new Set((setup.models?.availableModels ?? []).map((model) => model.modelId));
  const capabilitiesOf = (slug: string) => {
    if (!thinking) return EMPTY_CAPABILITIES;
    const levels = collectSessionConfigOptionValues(thinking);
    return thinkingCapabilities(
      thinking,
      slug === modelConfig.currentValue
        ? levels
        : levels.filter((level) => flatIds.has(`${slug}-${level}`)),
      thinking.currentValue,
    );
  };
  const seen = new Set<string>([ANTIGRAVITY_DEFAULT_MODEL]);
  const models = selectChoices(modelConfig).flatMap((choice): ServerProviderModel[] => {
    const slug = choice.value.trim();
    if (!slug || seen.has(slug)) return [];
    seen.add(slug);
    return [
      {
        slug,
        name: choice.name.trim() || slug,
        isCustom: false,
        capabilities: capabilitiesOf(slug),
      },
    ];
  });
  return { models, defaultCapabilities: capabilitiesOf(modelConfig.currentValue) };
}

/** The session's current model: the base model, or the flat id a CLI without the option reports. */
export function antigravityCurrentModelId(
  setup: Pick<EffectAcpSchema.NewSessionResponse, "configOptions" | "models">,
): string | undefined {
  return (
    antigravityModelConfig(setup.configOptions)?.currentValue ||
    setup.models?.currentModelId?.trim() ||
    undefined
  );
}

export type AntigravityModelSelectionStep = "session/set_config_option" | "session/set_model";

/** A flat id (`gemini-4-neon-low`) as its base model and level; the longest base wins. */
function splitFlatModelId(id: string, baseModels: ReadonlyArray<string>) {
  const base = baseModels
    .filter((value) => id.startsWith(`${value}-`))
    .toSorted((left, right) => right.length - left.length)[0];
  return base ? { model: base, level: id.slice(base.length + 1) } : undefined;
}

/**
 * Switches the session to the selection's model and thinking level, and returns the session's
 * model afterwards. Both go through their config options, a flat id an older thread stored
 * included; only an id the `model` option does not know (a custom model) goes through
 * `session/set_model`.
 */
export function applyAntigravityModelSelection<E>(input: {
  readonly runtime: Pick<
    AcpSessionRuntimeShape,
    "getConfigOptions" | "setConfigOption" | "setSessionModel"
  >;
  readonly currentModelId: string | undefined;
  readonly modelSelection: Pick<ModelSelection, "model" | "options"> | undefined;
  readonly mapError: (cause: EffectAcpErrors.AcpError, step: AntigravityModelSelectionStep) => E;
}): Effect.Effect<string | undefined, E> {
  return Effect.gen(function* () {
    const { runtime } = input;
    const setConfig = (configId: string, value: string) =>
      runtime
        .setConfigOption(configId, value)
        .pipe(Effect.mapError((cause) => input.mapError(cause, "session/set_config_option")));
    const requested = resolveAntigravityAcpModelId(input.modelSelection?.model);
    const modelConfig = antigravityModelConfig(yield* runtime.getConfigOptions);
    const baseModels = modelConfig ? collectSessionConfigOptionValues(modelConfig) : [];
    const target =
      !requested || baseModels.includes(requested)
        ? { model: requested, level: undefined }
        : splitFlatModelId(requested, baseModels);
    if (!target) {
      if (requested === input.currentModelId) return requested;
      yield* runtime
        .setSessionModel(requested)
        .pipe(Effect.mapError((cause) => input.mapError(cause, "session/set_model")));
      return requested;
    }
    if (target.model && modelConfig) yield* setConfig(modelConfig.id, target.model);

    const level =
      getProviderOptionStringSelectionValue(
        input.modelSelection?.options,
        ANTIGRAVITY_THINKING_OPTION_ID,
      ) ?? target.level;
    const thinking = antigravityThinkingConfig(yield* runtime.getConfigOptions);
    if (level && thinking && collectSessionConfigOptionValues(thinking).includes(level)) {
      yield* setConfig(thinking.id, level);
    }
    return (
      antigravityModelConfig(yield* runtime.getConfigOptions)?.currentValue ?? input.currentModelId
    );
  });
}
