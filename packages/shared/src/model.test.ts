import { describe, expect, it } from "vite-plus/test";
import {
  DEFAULT_MODEL,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelCapabilities,
} from "@ryco/contracts";

import {
  applyClaudePromptEffortPrefix,
  buildProviderOptionSelectionsFromDescriptors,
  CLAUDE_PROMPT_EFFORT_PREFIX_PATTERN,
  createModelCapabilities,
  createModelSelection,
  getModelDisplayLabel,
  getModelDisplayName,
  getModelSelectionBooleanOptionValue,
  getModelSelectionStringOptionValue,
  getProviderOptionDescriptors,
  getProviderOptionBooleanSelectionValue,
  getProviderOptionStringSelectionValue,
  isClaudeUltrathinkPrompt,
  modelSelectionRequiresContextHandoff,
  modelSelectionSpeed,
  normalizeModelSlug,
  offeredFasterSpeeds,
  resolveModelSlugForProvider,
  resolveSelectableModel,
  sameModelSelection,
  trimOrNull,
  withModelSelectionSpeed,
} from "./model.ts";

describe("model presentation", () => {
  it("uses the picker-compatible short name and sub-provider label", () => {
    const model = {
      slug: "claude-fable-5",
      name: "Claude Fable 5",
      shortName: "Fable 5",
      subProvider: "Anthropic",
    };

    expect(getModelDisplayName(model)).toBe("Claude Fable 5");
    expect(getModelDisplayName(model, { preferShortName: true })).toBe("Fable 5");
    expect(getModelDisplayLabel(model, { preferShortName: true })).toBe("Anthropic · Fable 5");
  });

  it("trims catalog labels and falls back through name to slug", () => {
    expect(
      getModelDisplayLabel(
        { slug: "vendor/model", name: " Friendly Model ", shortName: "  ", subProvider: "  " },
        { preferShortName: true },
      ),
    ).toBe("Friendly Model");
    expect(
      getModelDisplayLabel(
        { slug: "vendor/model", name: " ", shortName: " ", subProvider: "Vendor" },
        { preferShortName: true },
      ),
    ).toBe("Vendor · vendor/model");
  });
});

describe("sameModelSelection", () => {
  const instanceId = ProviderInstanceId.make("claude_work");

  it("ignores key order and option order", () => {
    expect(
      sameModelSelection(
        {
          instanceId,
          model: "claude-opus-5",
          options: [
            { id: "effort", value: "high" },
            { id: "fastMode", value: true },
          ],
        },
        JSON.parse(
          '{"options":[{"value":true,"id":"fastMode"},{"value":"high","id":"effort"}],"model":"claude-opus-5","instanceId":"claude_work"}',
        ),
      ),
    ).toBe(true);
  });

  it("treats absent options as an empty list", () => {
    expect(
      sameModelSelection(
        { instanceId, model: "claude-opus-5" },
        {
          instanceId,
          model: "claude-opus-5",
          options: [],
        },
      ),
    ).toBe(true);
  });

  it("detects a different model, instance or option value", () => {
    const base = { instanceId, model: "claude-opus-5", options: [{ id: "effort", value: "high" }] };
    expect(sameModelSelection(base, { ...base, model: "claude-fable-5" })).toBe(false);
    expect(
      sameModelSelection(base, { ...base, instanceId: ProviderInstanceId.make("claude_personal") }),
    ).toBe(false);
    expect(sameModelSelection(base, { ...base, options: [{ id: "effort", value: "low" }] })).toBe(
      false,
    );
    expect(sameModelSelection(base, { ...base, options: [] })).toBe(false);
  });
});

describe("context handoff boundary", () => {
  const canonicalSelection = createModelSelection(
    ProviderInstanceId.make("claude_work"),
    "claude-fable-5",
  );

  it("requires a handoff only when the configured provider instance changes", () => {
    expect(
      modelSelectionRequiresContextHandoff({
        canonicalSelection,
        targetSelection: createModelSelection(
          ProviderInstanceId.make("claude_work"),
          "claude-opus-5",
        ),
      }),
    ).toBe(false);
    expect(
      modelSelectionRequiresContextHandoff({
        canonicalSelection,
        targetSelection: createModelSelection(
          ProviderInstanceId.make("claude_personal"),
          "claude-opus-5",
        ),
      }),
    ).toBe(true);
  });
});

const codexCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "reasoningEffort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "xhigh", label: "Extra High" },
        { id: "high", label: "High", isDefault: true },
      ],
      currentValue: "high",
    },
    {
      id: "fastMode",
      label: "Fast Mode",
      type: "boolean",
    },
  ],
});

const claudeCaps: ModelCapabilities = createModelCapabilities({
  optionDescriptors: [
    {
      id: "effort",
      label: "Reasoning",
      type: "select",
      options: [
        { id: "medium", label: "Medium" },
        { id: "high", label: "High", isDefault: true },
        { id: "ultrathink", label: "Ultrathink" },
      ],
      currentValue: "high",
      promptInjectedValues: ["ultrathink"],
    },
    {
      id: "contextWindow",
      label: "Context Window",
      type: "select",
      options: [
        { id: "200k", label: "200k" },
        { id: "1m", label: "1M", isDefault: true },
      ],
      currentValue: "1m",
    },
  ],
});

describe("normalizeModelSlug", () => {
  it("maps known aliases to canonical slugs", () => {
    const claude = ProviderDriverKind.make("claudeAgent");
    expect(normalizeModelSlug("gpt-5.6")).toBe("gpt-5.6-sol");
    expect(normalizeModelSlug("5.6")).toBe("gpt-5.6-sol");
    expect(normalizeModelSlug("sol")).toBe("gpt-6.2-sol");
    expect(normalizeModelSlug("astra")).toBe("gpt-6.3-astra");
    expect(normalizeModelSlug("5.6-terra")).toBe("gpt-6.1-terra");
    expect(normalizeModelSlug("gpt-5.6-terra")).toBe("gpt-6.1-terra");
    expect(normalizeModelSlug("terra")).toBe("gpt-6.1-terra");
    expect(normalizeModelSlug("luna")).toBe("gpt-5.6-luna");
    expect(normalizeModelSlug("gpt-5-codex")).toBe("gpt-5.4");
    expect(normalizeModelSlug("5.3")).toBe("gpt-5.3-codex");
    expect(normalizeModelSlug("opus", claude)).toBe("claude-opus-5-6");
    expect(normalizeModelSlug("opus-4.8", claude)).toBe("claude-opus-4-8");
    expect(normalizeModelSlug("sonnet", claude)).toBe("claude-sonnet-5-6");
    expect(normalizeModelSlug("haiku", claude)).toBe("claude-haiku-5-5");
  });

  it("returns null for empty or missing values", () => {
    expect(normalizeModelSlug("")).toBeNull();
    expect(normalizeModelSlug("   ")).toBeNull();
    expect(normalizeModelSlug(null)).toBeNull();
    expect(normalizeModelSlug(undefined)).toBeNull();
  });
});

describe("resolveModelSlugForProvider", () => {
  it("returns defaults when the model is missing", () => {
    expect(resolveModelSlugForProvider(ProviderDriverKind.make("codex"), undefined)).toBe(
      DEFAULT_MODEL,
    );
    expect(resolveModelSlugForProvider(ProviderDriverKind.make("ollama"), undefined)).toBe(
      DEFAULT_MODEL,
    );
  });

  it("preserves normalized unknown models", () => {
    expect(
      resolveModelSlugForProvider(ProviderDriverKind.make("codex"), "custom/internal-model"),
    ).toBe("custom/internal-model");
  });
});

describe("resolveSelectableModel", () => {
  it("upgrades saved Terra selections even with a stale Codex catalog", () => {
    const options = [
      { slug: "gpt-5.6-terra", name: "GPT-5.6 Terra" },
      { slug: "gpt-6.1-terra", name: "GPT-6.1 Terra" },
    ];
    expect(resolveSelectableModel(ProviderDriverKind.make("codex"), "gpt-5.6-terra", options)).toBe(
      "gpt-6.1-terra",
    );
  });

  it("resolves exact slugs, labels, and aliases", () => {
    const options = [
      { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
      { slug: "claude-sonnet-5-6", name: "Claude Sonnet 5.6" },
    ];
    expect(resolveSelectableModel(ProviderDriverKind.make("codex"), "gpt-5.3-codex", options)).toBe(
      "gpt-5.3-codex",
    );
    expect(resolveSelectableModel(ProviderDriverKind.make("codex"), "gpt-5.3 codex", options)).toBe(
      "gpt-5.3-codex",
    );
    expect(resolveSelectableModel(ProviderDriverKind.make("claudeAgent"), "sonnet", options)).toBe(
      "claude-sonnet-5-6",
    );
  });
});

describe("misc helpers", () => {
  it("detects ultrathink prompts", () => {
    expect(isClaudeUltrathinkPrompt("Please ultrathink about this")).toBe(true);
    expect(isClaudeUltrathinkPrompt("Ultrathink:\nInvestigate")).toBe(true);
    expect(isClaudeUltrathinkPrompt("Investigate")).toBe(false);
  });

  it("prefixes ultrathink prompts once", () => {
    expect(applyClaudePromptEffortPrefix("Investigate", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate",
    );
    expect(applyClaudePromptEffortPrefix("Ultrathink:\nInvestigate", "ultrathink")).toBe(
      "Ultrathink:\nInvestigate",
    );
  });

  it("reads back the ultrathink prefix the send adds", () => {
    const sent = applyClaudePromptEffortPrefix("Investigate\nthe flake", "ultrathink");
    expect(CLAUDE_PROMPT_EFFORT_PREFIX_PATTERN.exec(sent)?.[0]).toBe("Ultrathink:\n");
    expect(sent.replace(CLAUDE_PROMPT_EFFORT_PREFIX_PATTERN, "")).toBe("Investigate\nthe flake");
    // As the composer's effort controls read it, typed in any case.
    expect(CLAUDE_PROMPT_EFFORT_PREFIX_PATTERN.test("ultrathink: fix it")).toBe(true);
    expect(CLAUDE_PROMPT_EFFORT_PREFIX_PATTERN.test("Please ultrathink: fix it")).toBe(false);
  });

  it("trims strings to null", () => {
    expect(trimOrNull("  hi  ")).toBe("hi");
    expect(trimOrNull("   ")).toBeNull();
  });
});

describe("descriptor helpers", () => {
  it("applies selection values to capability descriptors", () => {
    expect(
      getProviderOptionDescriptors({
        caps: claudeCaps,
        selections: [
          { id: "effort", value: "medium" },
          { id: "contextWindow", value: "200k" },
        ],
      }),
    ).toEqual([
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [
          { id: "medium", label: "Medium" },
          { id: "high", label: "High", isDefault: true },
          { id: "ultrathink", label: "Ultrathink" },
        ],
        currentValue: "medium",
        promptInjectedValues: ["ultrathink"],
      },
      {
        id: "contextWindow",
        label: "Context Window",
        type: "select",
        options: [
          { id: "200k", label: "200k" },
          { id: "1m", label: "1M", isDefault: true },
        ],
        currentValue: "200k",
      },
    ]);
  });

  it("builds wire-format option selections from descriptors", () => {
    const descriptors = getProviderOptionDescriptors({
      caps: codexCaps,
      selections: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    });

    expect(buildProviderOptionSelectionsFromDescriptors(descriptors)).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);
  });

  it("stores option selection arrays in model selections", () => {
    expect(
      createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ]),
    ).toEqual({
      instanceId: "codex",
      model: "gpt-5.4",
      options: [
        { id: "reasoningEffort", value: "high" },
        { id: "fastMode", value: true },
      ],
    });
  });

  it("reads typed option selection values", () => {
    const selection = createModelSelection(ProviderInstanceId.make("codex"), "gpt-5.4", [
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ]);

    expect(getProviderOptionStringSelectionValue(selection.options, "reasoningEffort")).toBe(
      "high",
    );
    expect(getProviderOptionStringSelectionValue(selection.options, "fastMode")).toBeUndefined();
    expect(getProviderOptionBooleanSelectionValue(selection.options, "fastMode")).toBe(true);
    expect(
      getProviderOptionBooleanSelectionValue(selection.options, "reasoningEffort"),
    ).toBeUndefined();
    expect(getModelSelectionStringOptionValue(selection, "reasoningEffort")).toBe("high");
    expect(getModelSelectionBooleanOptionValue(selection, "fastMode")).toBe(true);
  });
});

describe("speed tiers", () => {
  const selection = {
    instanceId: ProviderInstanceId.make("codex"),
    model: "gpt-5.6",
    options: [
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: true },
    ],
  };

  it("lists the faster tiers a model's options offer", () => {
    expect(offeredFasterSpeeds(undefined)).toEqual([]);
    expect(
      offeredFasterSpeeds([
        { id: "ultrafastMode", label: "Ultrafast", type: "boolean" },
        { id: "fastMode", label: "Fast Mode", type: "boolean" },
        { id: "reasoningEffort", label: "Reasoning", type: "select", options: [] },
      ]),
    ).toEqual(["fast", "ultrafast"]);
  });

  it("moves a selection to one tier and keeps its other options", () => {
    const both = ["fast", "ultrafast"] as const;
    const ultrafast = withModelSelectionSpeed(selection, "ultrafast", both);
    expect(ultrafast.options).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: false },
      { id: "ultrafastMode", value: true },
    ]);
    expect(modelSelectionSpeed(ultrafast)).toBe("ultrafast");
    // Off is said, not left out: a provider that keeps its flag has to be told.
    const standard = withModelSelectionSpeed(ultrafast, "standard", ["fast"]);
    expect(standard.options).toEqual([
      { id: "reasoningEffort", value: "high" },
      { id: "fastMode", value: false },
    ]);
    expect(modelSelectionSpeed(standard)).toBeUndefined();
    expect(
      withModelSelectionSpeed(
        { ...selection, options: [{ id: "fastMode", value: true }] },
        "standard",
        [],
      ),
    ).toEqual({ instanceId: "codex", model: "gpt-5.6" });
  });
});
