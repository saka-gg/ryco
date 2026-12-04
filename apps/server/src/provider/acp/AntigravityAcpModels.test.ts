import type { ModelCapabilities, ProviderOptionSelection } from "@ryco/contracts";
import * as Effect from "effect/Effect";
import type * as EffectAcpSchema from "effect-acp/schema";
import { describe, expect, it } from "vite-plus/test";

import {
  ANTIGRAVITY_THINKING_OPTION_ID,
  antigravityCurrentModelId,
  antigravityModelsFromSessionSetup,
  applyAntigravityModelSelection,
} from "./AntigravityAcpModels.ts";

type ConfigOption = EffectAcpSchema.SessionConfigOption;

const BASE_MODELS = [
  ["gemini-4-neon", "Gemini 4 Neon", ["low", "medium", "high", "xhigh"]],
  ["gemini-4-carbon", "Gemini 4 Carbon", ["low", "medium", "high"]],
  ["gemini-pro-orchestrator", "Orchestrator (Carbon)", []],
  ["claude-opus-5-5", "Claude Opus 5.5", ["low", "medium", "high"]],
] as const;

const LEVEL_NAMES: Record<string, string> = {
  low: "Low",
  medium: "Medium",
  high: "High",
  xhigh: "Extra",
};

const modelConfig = (currentValue: string): ConfigOption => ({
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue,
  options: BASE_MODELS.map(([value, name]) => ({ value, name })),
});

const thinkingConfig = (currentValue: string, levels: ReadonlyArray<string>): ConfigOption => ({
  id: "thought_level",
  name: "Thinking Level",
  category: "thought_level",
  type: "select",
  currentValue,
  options: levels.map((value) => ({ value, name: LEVEL_NAMES[value] ?? value })),
});

/** A new `agy acp` 1.5 session: Neon at high, every model and level pair in the flat list. */
const NEW_SESSION = {
  configOptions: [modelConfig("gemini-4-neon"), thinkingConfig("high", BASE_MODELS[0][2])],
  models: {
    currentModelId: "gemini-4-neon-high",
    availableModels: BASE_MODELS.flatMap(([base, name, levels]) =>
      levels.length === 0
        ? [{ modelId: base, name }]
        : levels.map((level) => ({ modelId: `${base}-${level}`, name: `${name} (${level})` })),
    ),
  },
} satisfies Pick<EffectAcpSchema.NewSessionResponse, "configOptions" | "models">;

function thinkingOf(capabilities: ModelCapabilities | null | undefined) {
  const descriptor = capabilities?.optionDescriptors?.find(
    (entry) => entry.id === ANTIGRAVITY_THINKING_OPTION_ID,
  );
  if (descriptor?.type !== "select") return undefined;
  return {
    label: descriptor.label,
    levels: descriptor.options.map((option) => option.id),
    labels: descriptor.options.map((option) => option.label),
    defaultLevel: descriptor.currentValue,
  };
}

describe("antigravityModelsFromSessionSetup", () => {
  it("lists base models with the thinking levels the flat list names for each", () => {
    const { models, defaultCapabilities } = antigravityModelsFromSessionSetup(NEW_SESSION);
    expect(models.map((model) => [model.slug, model.name])).toEqual(
      BASE_MODELS.map(([slug, name]) => [slug, name]),
    );
    const levelsBySlug = Object.fromEntries(
      models.map((model) => [model.slug, thinkingOf(model.capabilities)]),
    );
    expect(levelsBySlug["gemini-4-neon"]).toEqual({
      label: "Thinking Level",
      levels: ["low", "medium", "high", "xhigh"],
      labels: ["Low", "Medium", "High", "Extra"],
      defaultLevel: "high",
    });
    expect(levelsBySlug["gemini-4-carbon"]?.levels).toEqual(["low", "medium", "high"]);
    expect(levelsBySlug["gemini-4-carbon"]?.defaultLevel).toBe("high");
    expect(levelsBySlug["claude-opus-5-5"]?.levels).toEqual(["low", "medium", "high"]);
    expect(levelsBySlug["gemini-pro-orchestrator"]).toBeUndefined();
    expect(thinkingOf(defaultCapabilities)?.levels).toEqual(["low", "medium", "high", "xhigh"]);
  });

  it("falls back to the flat list when the CLI reports no model option", () => {
    const { models } = antigravityModelsFromSessionSetup({ models: NEW_SESSION.models });
    expect(models.map((model) => model.slug)).toContain("gemini-4-neon-high");
    expect(models.every((model) => thinkingOf(model.capabilities) === undefined)).toBe(true);
  });

  it("names the session's base model as current", () => {
    expect(antigravityCurrentModelId(NEW_SESSION)).toBe("gemini-4-neon");
    expect(antigravityCurrentModelId({ models: NEW_SESSION.models })).toBe("gemini-4-neon-high");
  });
});

/** A session that answers like `agy acp`: a new model keeps the level when it offers it. */
function fakeRuntime() {
  let model = "gemini-4-neon";
  let level: string | undefined = "high";
  const calls: Array<string> = [];
  const levelsOf = (slug: string) => BASE_MODELS.find(([base]) => base === slug)?.[2] ?? [];
  const configOptions = (): ReadonlyArray<ConfigOption> => {
    const levels = levelsOf(model);
    return levels.length === 0
      ? [modelConfig(model)]
      : [modelConfig(model), thinkingConfig(level ?? "medium", levels)];
  };
  const runtime = {
    getConfigOptions: Effect.sync(configOptions),
    setConfigOption: (configId: string, value: string | boolean) =>
      Effect.sync(() => {
        calls.push(`${configId}=${String(value)}`);
        if (configId === "model") {
          model = String(value);
          if (level && !(levelsOf(model) as ReadonlyArray<string>).includes(level)) {
            level = undefined;
          }
        } else level = String(value);
        return { configOptions: configOptions() };
      }),
    setSessionModel: (modelId: string) =>
      Effect.sync(() => {
        calls.push(`set_model ${modelId}`);
        return {};
      }),
  };
  return { runtime, calls };
}

const apply = (
  model: string,
  options?: ReadonlyArray<ProviderOptionSelection>,
  currentModelId = "gemini-4-neon",
) => {
  const { runtime, calls } = fakeRuntime();
  const current = Effect.runSync(
    applyAntigravityModelSelection({
      runtime,
      currentModelId,
      modelSelection: { model, ...(options ? { options } : {}) },
      mapError: (cause) => cause,
    }),
  );
  return { current, calls };
};

const level = (value: string) => [{ id: ANTIGRAVITY_THINKING_OPTION_ID, value }];

describe("applyAntigravityModelSelection", () => {
  it("sets a base model and its thinking level through their config options", () => {
    expect(apply("gemini-4-carbon", level("low"))).toEqual({
      current: "gemini-4-carbon",
      calls: ["model=gemini-4-carbon", "thought_level=low"],
    });
  });

  it("sets only the level for the default model", () => {
    expect(apply("default", level("xhigh"))).toEqual({
      current: "gemini-4-neon",
      calls: ["thought_level=xhigh"],
    });
  });

  it("skips a level the model does not offer", () => {
    expect(apply("gemini-pro-orchestrator", level("high")).calls).toEqual([
      "model=gemini-pro-orchestrator",
    ]);
    expect(apply("gemini-4-carbon", level("xhigh")).calls).toEqual(["model=gemini-4-carbon"]);
  });

  it("runs a flat id an older thread stored as its base model and level", () => {
    expect(apply("gemini-4-carbon-low")).toEqual({
      current: "gemini-4-carbon",
      calls: ["model=gemini-4-carbon", "thought_level=low"],
    });
    // The orchestrator's own id is a base model, not Orchestrator with level "neon".
    expect(apply("gemini-pro-orchestrator").calls).toEqual(["model=gemini-pro-orchestrator"]);
  });

  it("runs an id the model option does not know through set_model", () => {
    expect(apply("gemini-5-preview", level("high"))).toEqual({
      current: "gemini-5-preview",
      calls: ["set_model gemini-5-preview"],
    });
    expect(apply("gemini-5-preview", undefined, "gemini-5-preview").calls).toEqual([]);
  });
});
