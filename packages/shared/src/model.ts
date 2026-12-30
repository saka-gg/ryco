import type { ModelSelection } from "@ryco/contracts";
import {
  DEFAULT_MODEL,
  DEFAULT_MODEL_BY_PROVIDER,
  MODEL_SLUG_ALIASES_BY_PROVIDER,
  type ModelCapabilities,
  type ProviderOptionDescriptor,
  type ProviderOptionSelection,
} from "@ryco/contracts/model";
import { ProviderDriverKind, ProviderInstanceId } from "@ryco/contracts/provider-instance";

const DEFAULT_PROVIDER_DRIVER_KIND = ProviderDriverKind.make("codex");

export interface SelectableModelOption {
  slug: string;
  name: string;
}

export interface ModelPresentationOption {
  readonly slug: string;
  readonly name?: string | undefined;
  readonly shortName?: string | undefined;
  readonly subProvider?: string | undefined;
}

/** Reasoning effort descriptor ids: Claude → "effort", Codex → "reasoningEffort", Cursor → "reasoning". */
export const REASONING_DESCRIPTOR_IDS: ReadonlySet<string> = new Set([
  "effort",
  "reasoningEffort",
  "reasoning",
]);

/**
 * Resolve the human-readable model title used by picker surfaces and durable
 * handoff presentation. Provider catalogs are authoritative when they carry a
 * friendly name; the routing slug remains the deterministic final fallback.
 */
export function getModelDisplayName(
  model: ModelPresentationOption,
  options?: { readonly preferShortName?: boolean },
): string {
  const shortName = trimOrNull(model.shortName);
  const name = trimOrNull(model.name);
  const slug = trimOrNull(model.slug) ?? model.slug;

  return options?.preferShortName ? (shortName ?? name ?? slug) : (name ?? shortName ?? slug);
}

/** Compose the optional sub-provider prefix exactly as the picker trigger does. */
export function getModelDisplayLabel(
  model: ModelPresentationOption,
  options?: { readonly preferShortName?: boolean },
): string {
  const title = getModelDisplayName(model, options);
  const subProvider = trimOrNull(model.subProvider);
  return subProvider ? `${subProvider} · ${title}` : title;
}

export function createModelCapabilities(input: {
  optionDescriptors: ReadonlyArray<ProviderOptionDescriptor>;
}): ModelCapabilities {
  return {
    optionDescriptors: input.optionDescriptors.map(cloneDescriptor),
  };
}

function getRawSelectionValueById(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): string | boolean | undefined {
  const selection = selections?.find((candidate) => candidate.id === id);
  return selection?.value;
}

export function getProviderOptionSelectionValue(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): string | boolean | undefined {
  return getRawSelectionValueById(selections, id);
}

export function getProviderOptionStringSelectionValue(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): string | undefined {
  const value = getProviderOptionSelectionValue(selections, id);
  return typeof value === "string" ? value : undefined;
}

export function getProviderOptionBooleanSelectionValue(
  selections: ReadonlyArray<ProviderOptionSelection> | null | undefined,
  id: string,
): boolean | undefined {
  const value = getProviderOptionSelectionValue(selections, id);
  return typeof value === "boolean" ? value : undefined;
}

export function getModelSelectionStringOptionValue(
  modelSelection: ModelSelection | null | undefined,
  id: string,
): string | undefined {
  return getProviderOptionStringSelectionValue(modelSelection?.options, id);
}

export function getModelSelectionBooleanOptionValue(
  modelSelection: ModelSelection | null | undefined,
  id: string,
): boolean | undefined {
  return getProviderOptionBooleanSelectionValue(modelSelection?.options, id);
}

/** Model option ids that ask a provider for a faster, pricier speed tier. */
export const FAST_MODE_OPTION_ID = "fastMode";
export const ULTRAFAST_MODE_OPTION_ID = "ultrafastMode";

/**
 * The speed tier a selection asks for, or undefined for standard. Ultrafast wins when both
 * options are set.
 */
export function modelSelectionSpeed(
  modelSelection: ModelSelection | null | undefined,
): "fast" | "ultrafast" | undefined {
  if (getModelSelectionBooleanOptionValue(modelSelection, ULTRAFAST_MODE_OPTION_ID) === true) {
    return "ultrafast";
  }
  if (getModelSelectionBooleanOptionValue(modelSelection, FAST_MODE_OPTION_ID) === true) {
    return "fast";
  }
  return undefined;
}

/** The faster tiers a model's options offer, slowest first. */
export function offeredFasterSpeeds(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | undefined,
): ReadonlyArray<"fast" | "ultrafast"> {
  const offers = (id: string) =>
    descriptors?.some((descriptor) => descriptor.type === "boolean" && descriptor.id === id) ===
    true;
  return [
    ...(offers(FAST_MODE_OPTION_ID) ? (["fast"] as const) : []),
    ...(offers(ULTRAFAST_MODE_OPTION_ID) ? (["ultrafast"] as const) : []),
  ];
}

const SPEED_OPTION_IDS = {
  fast: FAST_MODE_OPTION_ID,
  ultrafast: ULTRAFAST_MODE_OPTION_ID,
} as const;

/**
 * The selection at exactly `speed`, among the faster tiers its model `offered`. Each offered tier
 * is written out, on or off, as the composer writes it: a provider that keeps a live session's
 * flag until told otherwise (Cursor) is told to switch it off. A tier the model does not offer is
 * dropped.
 */
export function withModelSelectionSpeed(
  modelSelection: ModelSelection,
  speed: "standard" | "fast" | "ultrafast",
  offered: ReadonlyArray<"fast" | "ultrafast">,
): ModelSelection {
  const { options: _options, ...rest } = modelSelection;
  const options = [
    ...(modelSelection.options ?? []).filter(
      (option) => option.id !== FAST_MODE_OPTION_ID && option.id !== ULTRAFAST_MODE_OPTION_ID,
    ),
    ...offered.map((tier) => ({ id: SPEED_OPTION_IDS[tier], value: tier === speed })),
  ];
  return options.length === 0 ? rest : { ...rest, options };
}

function resolveDescriptorChoiceValue(
  descriptor: Extract<ProviderOptionDescriptor, { type: "select" }>,
  raw: string | null | undefined,
): string | undefined {
  const trimmed = trimOrNull(raw);
  if (!trimmed) {
    return descriptor.currentValue ?? descriptor.options.find((option) => option.isDefault)?.id;
  }
  if (descriptor.options.length === 0) {
    return trimmed;
  }
  if (
    descriptor.promptInjectedValues?.includes(trimmed) &&
    descriptor.options.some((option) => option.id === trimmed)
  ) {
    return descriptor.options.find((option) => option.isDefault)?.id;
  }
  if (descriptor.options.some((option) => option.id === trimmed)) {
    return trimmed;
  }
  return descriptor.currentValue ?? descriptor.options.find((option) => option.isDefault)?.id;
}

function cloneDescriptor(descriptor: ProviderOptionDescriptor): ProviderOptionDescriptor {
  return descriptor.type === "select"
    ? {
        ...descriptor,
        options: [...descriptor.options],
        ...(descriptor.promptInjectedValues
          ? { promptInjectedValues: [...descriptor.promptInjectedValues] }
          : {}),
      }
    : { ...descriptor };
}

function cloneSelection(selection: ProviderOptionSelection): ProviderOptionSelection {
  return { ...selection };
}

function withDescriptorCurrentValue(
  descriptor: ProviderOptionDescriptor,
  rawCurrentValue: string | boolean | undefined,
): ProviderOptionDescriptor {
  if (descriptor.type === "boolean") {
    if (typeof rawCurrentValue === "boolean") {
      return {
        ...descriptor,
        currentValue: rawCurrentValue,
      };
    }
    return descriptor;
  }
  const currentValue =
    typeof rawCurrentValue === "string"
      ? resolveDescriptorChoiceValue(descriptor, rawCurrentValue)
      : resolveDescriptorChoiceValue(descriptor, descriptor.currentValue);
  if (!currentValue) {
    const { currentValue: _unusedCurrentValue, ...rest } = descriptor;
    return rest;
  }
  return {
    ...descriptor,
    currentValue,
  };
}

export function getProviderOptionDescriptors(input: {
  caps: ModelCapabilities;
  selections?: ReadonlyArray<ProviderOptionSelection> | null | undefined;
}): ReadonlyArray<ProviderOptionDescriptor> {
  const { caps, selections } = input;
  const baseDescriptors = (caps.optionDescriptors ?? []).map(cloneDescriptor);

  return baseDescriptors.map((descriptor) =>
    withDescriptorCurrentValue(
      descriptor,
      getRawSelectionValueById(selections, descriptor.id) ?? descriptor.currentValue,
    ),
  );
}

export function getProviderOptionCurrentValue(
  descriptor: ProviderOptionDescriptor | null | undefined,
): string | boolean | undefined {
  if (!descriptor) {
    return undefined;
  }
  if (descriptor.type === "boolean") {
    return descriptor.currentValue;
  }
  if (descriptor.currentValue) {
    return descriptor.currentValue;
  }
  return descriptor.options.find((option) => option.isDefault)?.id;
}

export function getProviderOptionCurrentLabel(
  descriptor: ProviderOptionDescriptor | null | undefined,
): string | undefined {
  if (!descriptor) {
    return undefined;
  }
  if (descriptor.type === "boolean") {
    return typeof descriptor.currentValue === "boolean"
      ? descriptor.currentValue
        ? "On"
        : "Off"
      : undefined;
  }
  const currentValue = getProviderOptionCurrentValue(descriptor);
  if (typeof currentValue !== "string") {
    return undefined;
  }
  return descriptor.options.find((option) => option.id === currentValue)?.label;
}

export function buildProviderOptionSelectionsFromDescriptors(
  descriptors: ReadonlyArray<ProviderOptionDescriptor> | null | undefined,
): Array<ProviderOptionSelection> | undefined {
  if (!descriptors || descriptors.length === 0) {
    return undefined;
  }

  const nextSelections: Array<ProviderOptionSelection> = [];

  for (const descriptor of descriptors) {
    const value = getProviderOptionCurrentValue(descriptor);
    if (typeof value === "string" || typeof value === "boolean") {
      nextSelections.push({ id: descriptor.id, value });
    }
  }

  return nextSelections.length > 0 ? nextSelections : undefined;
}

export function getModelSelectionOptionDescriptors(
  modelSelection: ModelSelection | null | undefined,
  caps?: ModelCapabilities | null | undefined,
): ReadonlyArray<ProviderOptionDescriptor> {
  if (!modelSelection) {
    return [];
  }
  if (!caps) {
    return [];
  }
  return getProviderOptionDescriptors({
    caps,
    selections: modelSelection.options,
  });
}

export function isClaudeUltrathinkPrompt(text: string | null | undefined): boolean {
  return typeof text === "string" && /\bultrathink\b/i.test(text);
}

// Apply retirements only when selecting models. Historical usage retains its original pricing.
export function isRetiredCodexModel(slug: string): boolean {
  return slug === "gpt-5.6-terra" || slug === "5.6-terra";
}

export function normalizeModelSlug(
  model: string | null | undefined,
  provider: ProviderDriverKind = DEFAULT_PROVIDER_DRIVER_KIND,
): string | null {
  if (typeof model !== "string") {
    return null;
  }

  const trimmed = model.trim();
  if (!trimmed) {
    return null;
  }

  if (provider === DEFAULT_PROVIDER_DRIVER_KIND && isRetiredCodexModel(trimmed)) {
    return DEFAULT_MODEL;
  }

  const aliases = MODEL_SLUG_ALIASES_BY_PROVIDER[provider] ?? {};
  const aliased = Object.prototype.hasOwnProperty.call(aliases, trimmed)
    ? aliases[trimmed]
    : undefined;
  return typeof aliased === "string" ? aliased : trimmed;
}

export function resolveSelectableModel(
  provider: ProviderDriverKind,
  value: string | null | undefined,
  options: ReadonlyArray<SelectableModelOption>,
): string | null {
  if (typeof value !== "string") {
    return null;
  }

  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }

  const match =
    options.find((option) => option.slug === trimmed) ??
    options.find((option) => option.name.toLowerCase() === trimmed.toLowerCase());
  const slug = match?.slug ?? trimmed;
  if (provider === DEFAULT_PROVIDER_DRIVER_KIND && isRetiredCodexModel(slug)) {
    return options.find((option) => option.slug === DEFAULT_MODEL)?.slug ?? null;
  }
  if (match) {
    return match.slug;
  }

  const normalized = normalizeModelSlug(trimmed, provider);
  if (!normalized) {
    return null;
  }

  const resolved = options.find((option) => option.slug === normalized);
  return resolved ? resolved.slug : null;
}

function resolveModelSlug(model: string | null | undefined, provider: ProviderDriverKind): string {
  const normalized = normalizeModelSlug(model, provider);
  if (!normalized) {
    return DEFAULT_MODEL_BY_PROVIDER[provider] ?? DEFAULT_MODEL;
  }
  return normalized;
}

export function resolveModelSlugForProvider(
  provider: ProviderDriverKind,
  model: string | null | undefined,
): string {
  return resolveModelSlug(model, provider);
}

/** Trim a string, returning null for empty/missing values. */
export function trimOrNull<T extends string>(value: T | null | undefined): T | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim() as T;
  return trimmed || null;
}

function cloneSelections(
  selections: ReadonlyArray<ProviderOptionSelection>,
): Array<ProviderOptionSelection> {
  return selections.map(cloneSelection);
}

export function createModelSelection(
  instanceId: ProviderInstanceId,
  model: string,
  options?: ReadonlyArray<ProviderOptionSelection> | null,
): ModelSelection {
  const selections = options ? cloneSelections(options) : [];
  const base: ModelSelection = {
    instanceId,
    model,
  };
  return selections.length > 0 ? { ...base, options: selections } : base;
}

function canonicalOptionKeys(
  options: ReadonlyArray<ProviderOptionSelection> | undefined,
): ReadonlyArray<string> {
  return (options ?? [])
    .map((option) => JSON.stringify([option.id, option.value]))
    .toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

/**
 * Semantic equality of two model selections: same instance and model, and the
 * same options regardless of their order (absent options equal an empty list).
 * Key order never matters, so a selection round-tripped through JSON and schema
 * decode equals the hydrated one.
 */
export function sameModelSelection(left: ModelSelection, right: ModelSelection): boolean {
  if (left.instanceId !== right.instanceId || left.model !== right.model) return false;
  const leftOptions = canonicalOptionKeys(left.options);
  const rightOptions = canonicalOptionKeys(right.options);
  return (
    leftOptions.length === rightOptions.length &&
    leftOptions.every((key, index) => rightOptions[index] === key)
  );
}

/**
 * Context handoff is a provider-instance boundary. Model and option changes
 * within one configured instance remain on that provider's normal turn path.
 */
export function modelSelectionRequiresContextHandoff(input: {
  readonly canonicalSelection: ModelSelection;
  readonly targetSelection: ModelSelection;
}): boolean {
  return input.canonicalSelection.instanceId !== input.targetSelection.instanceId;
}

/**
 * Returns the effort value if it is a prompt-injected value according to
 * any select descriptor in the given capabilities, or null otherwise.
 *
 * Unlike a single `find`, this checks every descriptor so that the
 * correct descriptor's `promptInjectedValues` list is consulted even when
 * multiple select descriptors exist.
 */
export function resolvePromptInjectedEffort(
  caps: ModelCapabilities,
  rawEffort: string | null | undefined,
): string | null {
  const trimmed = trimOrNull(rawEffort);
  if (!trimmed) return null;
  const descriptors = getProviderOptionDescriptors({ caps });
  for (const descriptor of descriptors) {
    if (descriptor.type === "select" && descriptor.promptInjectedValues?.includes(trimmed)) {
      return trimmed;
    }
  }
  return null;
}

/**
 * The `Ultrathink:` line `applyClaudePromptEffortPrefix` starts a prompt with, and what follows
 * it up to the prompt's text, matched the way the composer's effort controls read it.
 */
export const CLAUDE_PROMPT_EFFORT_PREFIX_PATTERN = /^Ultrathink:\s*/i;

export function applyClaudePromptEffortPrefix(
  text: string,
  effort: string | null | undefined,
): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return trimmed;
  }
  if (effort !== "ultrathink") {
    return trimmed;
  }
  if (trimmed.startsWith("Ultrathink:")) {
    return trimmed;
  }
  return `Ultrathink:\n${trimmed}`;
}
