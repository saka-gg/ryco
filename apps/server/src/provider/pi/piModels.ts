/**
 * Pi's model catalog as Ryco models. A Pi model is a `{provider, id}` pair; its Ryco slug is
 * `<provider>/<id>`, as `pi --model` accepts it. Provider names and model ids may both contain
 * `/`, so a slug is split back through the pairs Pi reported whenever it can.
 *
 * @module piModels
 */
import {
  PI_DEFAULT_MODEL,
  type ModelCapabilities,
  type ModelSelection,
  type ServerProviderModel,
} from "@ryco/contracts";
import { createModelCapabilities, getModelSelectionStringOptionValue } from "@ryco/shared/model";

/** Pi's thinking levels, lowest first. `xhigh` and `max` exist only where a model maps them. */
export const PI_THINKING_LEVELS = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
] as const;
export type PiThinkingLevel = (typeof PI_THINKING_LEVELS)[number];
const BASE_THINKING_LEVELS: ReadonlyArray<PiThinkingLevel> = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
];
const EXTENDED_THINKING_LEVELS: ReadonlyArray<PiThinkingLevel> = ["xhigh", "max"];

/** The model option that carries Pi's thinking level. */
export const PI_THINKING_OPTION_ID = "thinking";

const THINKING_LABELS: Readonly<Record<PiThinkingLevel, string>> = {
  off: "Off",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra high",
  max: "Max",
};

export const EMPTY_PI_CAPABILITIES: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [],
});

export interface PiModelRef {
  readonly provider: string;
  readonly modelId: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function nonEmpty(value: unknown): string | undefined {
  return typeof value === "string" && value.trim().length > 0 ? value.trim() : undefined;
}

export function isPiThinkingLevel(value: unknown): value is PiThinkingLevel {
  return typeof value === "string" && (PI_THINKING_LEVELS as ReadonlyArray<string>).includes(value);
}

export function piModelSlug(ref: PiModelRef): string {
  return `${ref.provider}/${ref.modelId}`;
}

/** The `{provider, id}` of a Pi model object (from `get_state`, `set_model`, the catalog). */
export function piModelRef(model: unknown): PiModelRef | undefined {
  if (!isRecord(model)) return undefined;
  const provider = nonEmpty(model.provider);
  const modelId = nonEmpty(model.id);
  return provider && modelId ? { provider, modelId } : undefined;
}

/** The thinking levels a model takes, from its `reasoning` flag and `thinkingLevelMap`. */
export function piModelThinkingLevels(model: unknown): ReadonlyArray<PiThinkingLevel> {
  if (!isRecord(model) || model.reasoning !== true) return [];
  const map = isRecord(model.thinkingLevelMap) ? model.thinkingLevelMap : {};
  return [
    ...BASE_THINKING_LEVELS.filter((level) => map[level] !== null),
    ...EXTENDED_THINKING_LEVELS.filter((level) => level in map && map[level] !== null),
  ];
}

function capabilitiesForLevels(levels: ReadonlyArray<PiThinkingLevel>): ModelCapabilities {
  if (levels.length === 0) return EMPTY_PI_CAPABILITIES;
  const defaultLevel = levels.includes("medium") ? "medium" : levels[levels.length - 1];
  return createModelCapabilities({
    optionDescriptors: [
      {
        id: PI_THINKING_OPTION_ID,
        label: "Thinking",
        type: "select",
        options: levels.map((level) =>
          level === defaultLevel
            ? { id: level, label: THINKING_LABELS[level], isDefault: true }
            : { id: level, label: THINKING_LABELS[level] },
        ),
        ...(defaultLevel ? { currentValue: defaultLevel } : {}),
      },
    ],
  });
}

/** Pi's own default model: the session keeps whatever Pi starts with. */
export const PI_DEFAULT_MODEL_ENTRY: ServerProviderModel = {
  slug: PI_DEFAULT_MODEL,
  name: "Pi default",
  isCustom: false,
  capabilities: EMPTY_PI_CAPABILITIES,
};

/** The chat models of a `get_available_models` answer (`{models: Model[]}`). */
export function piModelsFromCatalog(data: unknown): ReadonlyArray<ServerProviderModel> {
  const models = isRecord(data) && Array.isArray(data.models) ? data.models : [];
  const seen = new Set<string>([PI_DEFAULT_MODEL]);
  const result: ServerProviderModel[] = [];
  for (const model of models) {
    if (!isRecord(model)) continue;
    // Image and classifier models cannot run a coding session.
    if (model.type !== undefined && model.type !== "chat") continue;
    const ref = piModelRef(model);
    if (ref === undefined) continue;
    const slug = piModelSlug(ref);
    if (seen.has(slug)) continue;
    seen.add(slug);
    const contextWindow =
      typeof model.contextWindow === "number" &&
      Number.isInteger(model.contextWindow) &&
      model.contextWindow > 0
        ? model.contextWindow
        : undefined;
    result.push({
      slug,
      name: nonEmpty(model.name) ?? ref.modelId,
      subProvider: ref.provider,
      ...(contextWindow !== undefined ? { maxContextTokens: contextWindow } : {}),
      isCustom: false,
      capabilities: capabilitiesForLevels(piModelThinkingLevels(model)),
    });
  }
  return result;
}

/**
 * The Pi model a slug names: through the pairs Pi reported first, then split at the first `/`.
 * Undefined for Pi's default and for slugs that name no provider.
 */
export function resolvePiModelSlug(
  slug: string,
  reported: ReadonlyArray<PiModelRef> = [],
): PiModelRef | undefined {
  const trimmed = slug.trim();
  if (trimmed.length === 0 || trimmed === PI_DEFAULT_MODEL) return undefined;
  const known = reported.find((ref) => piModelSlug(ref) === trimmed);
  if (known !== undefined) return known;
  const separator = trimmed.indexOf("/");
  if (separator <= 0 || separator === trimmed.length - 1) return undefined;
  return { provider: trimmed.slice(0, separator), modelId: trimmed.slice(separator + 1) };
}

/** The thinking level a selection asks for, if it names one Pi knows. */
export function piThinkingLevelFromSelection(
  selection: ModelSelection | undefined,
): PiThinkingLevel | undefined {
  const value = getModelSelectionStringOptionValue(selection, PI_THINKING_OPTION_ID);
  return isPiThinkingLevel(value) ? value : undefined;
}
