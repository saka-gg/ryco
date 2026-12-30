import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";
import { TrimmedNonEmptyString } from "./baseSchemas.ts";
import { ProviderDriverKind } from "./providerInstance.ts";

export const ProviderOptionDescriptorType = /* @__PURE__ */ Schema.Literals(["select", "boolean"]);
export type ProviderOptionDescriptorType = typeof ProviderOptionDescriptorType.Type;

export const ProviderOptionChoice = Schema.Struct({
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
  isDefault: Schema.optional(Schema.Boolean),
});
export type ProviderOptionChoice = typeof ProviderOptionChoice.Type;

const ProviderOptionDescriptorBase = {
  id: TrimmedNonEmptyString,
  label: TrimmedNonEmptyString,
  description: Schema.optional(TrimmedNonEmptyString),
} as const;

export const SelectProviderOptionDescriptor = Schema.Struct({
  ...ProviderOptionDescriptorBase,
  type: Schema.Literal("select"),
  options: Schema.Array(ProviderOptionChoice),
  currentValue: Schema.optional(TrimmedNonEmptyString),
  promptInjectedValues: Schema.optional(Schema.Array(TrimmedNonEmptyString)),
});
export type SelectProviderOptionDescriptor = typeof SelectProviderOptionDescriptor.Type;

export const BooleanProviderOptionDescriptor = Schema.Struct({
  ...ProviderOptionDescriptorBase,
  type: Schema.Literal("boolean"),
  currentValue: Schema.optional(Schema.Boolean),
});
export type BooleanProviderOptionDescriptor = typeof BooleanProviderOptionDescriptor.Type;

export const ProviderOptionDescriptor = Schema.Union([
  SelectProviderOptionDescriptor,
  BooleanProviderOptionDescriptor,
]);
export type ProviderOptionDescriptor = typeof ProviderOptionDescriptor.Type;

export const ProviderOptionSelectionValue = Schema.Union([TrimmedNonEmptyString, Schema.Boolean]);
export type ProviderOptionSelectionValue = typeof ProviderOptionSelectionValue.Type;

export const ProviderOptionSelection = Schema.Struct({
  id: TrimmedNonEmptyString,
  value: ProviderOptionSelectionValue,
});
export type ProviderOptionSelection = typeof ProviderOptionSelection.Type;

/**
 * Legacy on-disk shape for provider option selections, kept readable by the
 * decoder so we can tolerate stored data written before the v3 array shape.
 *
 * Persisted historically as `{ effort: "max", fastMode: true, ... }` inside
 * `modelSelection.options`. Migration 026 rewrites stored rows to the
 * canonical array shape, but we still see the legacy form in:
 *   - `settings.json` files from older client builds,
 *   - SQLite databases that have not yet run migration 026,
 *   - any future regression that re-introduces the legacy shape.
 */
const LegacyProviderOptionSelectionsObject = Schema.Record(Schema.String, Schema.Unknown);

const ProviderOptionSelectionsFromLegacyObject = LegacyProviderOptionSelectionsObject.pipe(
  Schema.decodeTo(
    Schema.Array(ProviderOptionSelection),
    SchemaTransformation.transformEffect({
      decode: (record) => Effect.succeed(coerceLegacyOptionsObjectToArray(record)),
      encode: (selections) => Effect.succeed(canonicalSelectionsToLegacyObject(selections)),
    }),
  ),
);

/**
 * Schema for the `options` field of every `ModelSelection` variant.
 *
 * Accepts both:
 *   - the canonical array shape `Array<{ id, value }>` (preferred), and
 *   - the legacy object shape `Record<string, string | boolean | …>` from
 *     pre-migration data.
 *
 * Always normalizes to the canonical array on decode and re-encodes as the
 * canonical array, so any legacy storage gets cleaned up the next time the
 * containing record is written back.
 */
export const ProviderOptionSelections = Schema.Union([
  Schema.Array(ProviderOptionSelection),
  ProviderOptionSelectionsFromLegacyObject,
]);
export type ProviderOptionSelections = typeof ProviderOptionSelections.Type;

function coerceLegacyOptionsObjectToArray(
  record: Record<string, unknown>,
): ReadonlyArray<ProviderOptionSelection> {
  const entries: Array<ProviderOptionSelection> = [];
  for (const [rawKey, rawValue] of Object.entries(record)) {
    const id = typeof rawKey === "string" ? rawKey.trim() : "";
    if (!id) continue;
    if (typeof rawValue === "string") {
      const trimmed = rawValue.trim();
      if (trimmed) entries.push({ id, value: trimmed });
    } else if (typeof rawValue === "boolean") {
      entries.push({ id, value: rawValue });
    }
    // Drop anything else (numbers, null, nested objects/arrays) to match the
    // permissive normalization performed by migration 026.
  }
  return entries;
}

function canonicalSelectionsToLegacyObject(
  selections: ReadonlyArray<ProviderOptionSelection>,
): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  for (const { id, value } of selections) {
    out[id] = value;
  }
  return out;
}

export const ModelCapabilities = Schema.Struct({
  optionDescriptors: Schema.optional(Schema.Array(ProviderOptionDescriptor)),
});
export type ModelCapabilities = typeof ModelCapabilities.Type;

const CODEX_DRIVER_KIND = ProviderDriverKind.make("codex");
const CLAUDE_DRIVER_KIND = ProviderDriverKind.make("claudeAgent");
const COPILOT_DRIVER_KIND = ProviderDriverKind.make("copilot");
const CURSOR_DRIVER_KIND = ProviderDriverKind.make("cursor");
const GROK_DRIVER_KIND = ProviderDriverKind.make("grok");
const OPENCODE_DRIVER_KIND = ProviderDriverKind.make("opencode");
const ANTIGRAVITY_DRIVER_KIND = ProviderDriverKind.make("antigravity");
const DEVIN_DRIVER_KIND = ProviderDriverKind.make("devin");
const PI_DRIVER_KIND = ProviderDriverKind.make("pi");

/** Keep the Antigravity session's current model. Never sent to the agent. */
export const ANTIGRAVITY_DEFAULT_MODEL = "default";

/** Keep the Devin session's current model (the account's default). Never sent to the agent. */
export const DEVIN_DEFAULT_MODEL = "default";

/**
 * Keep the model Pi itself starts with (its saved default). Never sent to Pi. Other Pi model
 * slugs are `<provider>/<model id>`, as Pi's own `--model` accepts them.
 */
export const PI_DEFAULT_MODEL = "default";

export const DEFAULT_MODEL = "gpt-6.1-terra";
export const DEFAULT_GIT_TEXT_GENERATION_MODEL = DEFAULT_MODEL;

export const DEFAULT_MODEL_BY_PROVIDER: Partial<Record<ProviderDriverKind, string>> = {
  [CODEX_DRIVER_KIND]: DEFAULT_MODEL,
  [CLAUDE_DRIVER_KIND]: "claude-opus-5-6",
  [COPILOT_DRIVER_KIND]: "gpt-5",
  [CURSOR_DRIVER_KIND]: "auto",
  [GROK_DRIVER_KIND]: "grok-build",
  [OPENCODE_DRIVER_KIND]: "openai/gpt-5",
  [ANTIGRAVITY_DRIVER_KIND]: ANTIGRAVITY_DEFAULT_MODEL,
  [DEVIN_DRIVER_KIND]: DEVIN_DEFAULT_MODEL,
  [PI_DRIVER_KIND]: PI_DEFAULT_MODEL,
};

/** Provider options paired with auxiliary text-generation defaults. */
export const DEFAULT_GIT_TEXT_GENERATION_OPTIONS: ReadonlyArray<ProviderOptionSelection> = [
  { id: "reasoningEffort", value: "low" },
];

export const DEFAULT_GIT_TEXT_GENERATION_OPTIONS_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, ReadonlyArray<ProviderOptionSelection>>
> = {
  [CODEX_DRIVER_KIND]: DEFAULT_GIT_TEXT_GENERATION_OPTIONS,
};

/** Per-provider text generation model defaults. */
export const DEFAULT_GIT_TEXT_GENERATION_MODEL_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, string>
> = {
  [CODEX_DRIVER_KIND]: DEFAULT_GIT_TEXT_GENERATION_MODEL,
  [CLAUDE_DRIVER_KIND]: "claude-haiku-5-5",
  [COPILOT_DRIVER_KIND]: "gpt-5-mini",
  [CURSOR_DRIVER_KIND]: "auto",
  [GROK_DRIVER_KIND]: "grok-build",
  [OPENCODE_DRIVER_KIND]: "openai/gpt-5",
  [ANTIGRAVITY_DRIVER_KIND]: ANTIGRAVITY_DEFAULT_MODEL,
  [DEVIN_DRIVER_KIND]: DEVIN_DEFAULT_MODEL,
  [PI_DRIVER_KIND]: PI_DEFAULT_MODEL,
};

export const MODEL_SLUG_ALIASES_BY_PROVIDER: Partial<
  Record<ProviderDriverKind, Record<string, string>>
> = {
  [CODEX_DRIVER_KIND]: {
    "5.6": "gpt-5.6-sol",
    "gpt-5.6": "gpt-5.6-sol",
    astra: "gpt-6.3-astra",
    "6.3-astra": "gpt-6.3-astra",
    "6.2-astra": "gpt-6.2-astra",
    sol: "gpt-6.2-sol",
    "6.2-sol": "gpt-6.2-sol",
    "5.6-sol": "gpt-5.6-sol",
    terra: DEFAULT_MODEL,
    "6.1-terra": DEFAULT_MODEL,
    luna: "gpt-5.6-luna",
    "5.6-luna": "gpt-5.6-luna",
    "gpt-5-codex": "gpt-5.4",
    "5.4": "gpt-5.4",
    "5.3": "gpt-5.3-codex",
    "gpt-5.3": "gpt-5.3-codex",
    "5.3-spark": "gpt-5.3-codex-spark",
    "gpt-5.3-spark": "gpt-5.3-codex-spark",
  },
  [CLAUDE_DRIVER_KIND]: {
    // `fable` follows Claude Code's own alias, which resolves to Fable 5.2
    // as of CLI 2.1.321. Older Fables stay reachable via their versioned aliases.
    fable: "claude-fable-5-2",
    "fable-5.2": "claude-fable-5-2",
    "claude-fable-5.2": "claude-fable-5-2",
    "fable-5.1": "claude-fable-5-1",
    "claude-fable-5.1": "claude-fable-5-1",
    "fable-5": "claude-fable-5",
    opus: "claude-opus-5-6",
    "opus-5.6": "claude-opus-5-6",
    "claude-opus-5.6": "claude-opus-5-6",
    "opus-4.8": "claude-opus-4-8",
    "claude-opus-4.8": "claude-opus-4-8",
    "opus-4.7": "claude-opus-4-7",
    "claude-opus-4.7": "claude-opus-4-7",
    "opus-4.6": "claude-opus-4-6",
    "claude-opus-4.6": "claude-opus-4-6",
    "claude-opus-4-6-20251117": "claude-opus-4-6",
    sonnet: "claude-sonnet-5-6",
    "sonnet-5.6": "claude-sonnet-5-6",
    "claude-sonnet-5.6": "claude-sonnet-5-6",
    "sonnet-5": "claude-sonnet-5",
    "claude-sonnet-5": "claude-sonnet-5",
    "sonnet-4.6": "claude-sonnet-4-6",
    "claude-sonnet-4.6": "claude-sonnet-4-6",
    "claude-sonnet-4-6-20251117": "claude-sonnet-4-6",
    haiku: "claude-haiku-5-5",
    "haiku-5.5": "claude-haiku-5-5",
    "claude-haiku-5.5": "claude-haiku-5-5",
    "haiku-4.5": "claude-haiku-4-5",
    "claude-haiku-4.5": "claude-haiku-4-5",
    "claude-haiku-4-5-20251001": "claude-haiku-4-5",
  },
  [COPILOT_DRIVER_KIND]: {
    "gpt-5.4": "gpt-5",
    "gpt-5-codex": "gpt-5",
    "5.4": "gpt-5",
    "gpt-5.4-mini": "gpt-5-mini",
    "gpt-5-codex-mini": "gpt-5-mini",
    "5.4-mini": "gpt-5-mini",
  },
  [CURSOR_DRIVER_KIND]: {
    composer: "composer-2",
    "composer-1.5": "composer-1.5",
    "composer-1": "composer-1.5",
    "opus-4.6-thinking": "claude-opus-4-6",
    "opus-4.6": "claude-opus-4-6",
    "sonnet-4.6-thinking": "claude-sonnet-4-6",
    "sonnet-4.6": "claude-sonnet-4-6",
    "opus-4.5-thinking": "claude-opus-4-5",
    "opus-4.5": "claude-opus-4-5",
  },
  [GROK_DRIVER_KIND]: {},
  [OPENCODE_DRIVER_KIND]: {},
  [ANTIGRAVITY_DRIVER_KIND]: {},
  [DEVIN_DRIVER_KIND]: {},
  [PI_DRIVER_KIND]: {},
};

// ── Provider display names ────────────────────────────────────────────

export const PROVIDER_DISPLAY_NAMES: Partial<Record<ProviderDriverKind, string>> = {
  [CODEX_DRIVER_KIND]: "Codex",
  [CLAUDE_DRIVER_KIND]: "Claude",
  [COPILOT_DRIVER_KIND]: "GitHub Copilot",
  [CURSOR_DRIVER_KIND]: "Grok Build",
  [GROK_DRIVER_KIND]: "Grok (legacy)",
  [OPENCODE_DRIVER_KIND]: "OpenCode",
  [ANTIGRAVITY_DRIVER_KIND]: "Antigravity",
  [DEVIN_DRIVER_KIND]: "Devin",
  [PI_DRIVER_KIND]: "Pi",
};
