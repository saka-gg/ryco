/**
 * What web and the iOS app say about a new thread whose default account is out of usage
 * (`resolveNewDraftUsageFallback`), and the provider order its settings edit. Copy and order
 * rules live here once, so both apps read the same.
 *
 * @module usageFallback
 */
import type { ModelSelection, ProviderInstanceId, ServerProvider } from "@ryco/contracts";
import type {
  NewThreadProviderFallbackMode,
  UsageFallbackProviders,
} from "@ryco/contracts/settings";
import { PROVIDER_DISPLAY_NAMES } from "@ryco/contracts/model";
import { getModelDisplayName } from "@ryco/shared/model";
import { findServerProviderModel } from "@ryco/shared/serverProviderModels";

import { providerInstanceDisplayName } from "../composer/providerInstances.ts";
import { formatUsageLimitReset } from "../threads/usageLimit.ts";
import type {
  NewDraftUsageFallback,
  UsageFallbackSkip,
  UsageFallbackSkipReason,
} from "./projectPreferences.ts";

export const NEW_THREAD_PROVIDER_FALLBACK_OPTIONS: ReadonlyArray<{
  readonly value: NewThreadProviderFallbackMode;
  readonly label: string;
  readonly description: string;
}> = [
  {
    value: "offer",
    label: "Offer another provider",
    description: "The thread keeps its model, and the composer offers one with usage left.",
  },
  {
    value: "switch",
    label: "Switch automatically",
    description: "The thread opens on another provider with usage left, and says so.",
  },
  { value: "off", label: "Off", description: "The thread keeps its model." },
];

export function newThreadProviderFallbackLabel(mode: NewThreadProviderFallbackMode): string {
  return (
    NEW_THREAD_PROVIDER_FALLBACK_OPTIONS.find((option) => option.value === mode)?.label ?? mode
  );
}

/** "Claude Work · Sonnet 4.5", as pickers name the instance and the model. */
export function usageFallbackSelectionLabel(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (!provider) return selection.model;
  const model = findServerProviderModel(provider.models, selection.model);
  const modelLabel = model
    ? getModelDisplayName(model, { preferShortName: true })
    : selection.model;
  return `${providerInstanceDisplayName(provider)} · ${modelLabel}`;
}

function instanceLabel(
  instanceId: ProviderInstanceId,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === instanceId);
  return provider ? providerInstanceDisplayName(provider) : instanceId;
}

const SKIP_REASONS: Record<Exclude<UsageFallbackSkipReason, "out-of-usage">, string> = {
  disabled: "turned off",
  unavailable: "unavailable",
  error: "failed its last check",
  "signed-out": "signed out",
  "not-ready": "not ready",
  excluded: "excluded in settings",
  "no-agent-control": "no Agent Control",
  "no-auto-mode": "no Auto mode for its model",
  "no-plan-mode": "no Plan mode",
  "no-ask-mode": "no Ask mode",
};

/** "signed out", "out of usage until Thu 15:40": why one candidate was passed over. */
export function usageFallbackSkipReasonLabel(skip: UsageFallbackSkip, locale?: string): string {
  if (skip.reason !== "out-of-usage") return SKIP_REASONS[skip.reason];
  return skip.resetAt
    ? `out of usage until ${formatUsageLimitReset(skip.resetAt, locale)}`
    : "out of usage";
}

/** "Skipped: Codex (signed out), Grok (out of usage until Fri 09:00)."; empty with none. */
export function usageFallbackSkippedLine(
  skipped: ReadonlyArray<UsageFallbackSkip>,
  providers: ReadonlyArray<ServerProvider>,
  locale?: string,
): string {
  if (skipped.length === 0) return "";
  const entries = skipped.map(
    (skip) =>
      `${instanceLabel(skip.instanceId, providers)} (${usageFallbackSkipReasonLabel(skip, locale)})`,
  );
  return `Skipped: ${entries.join(", ")}.`;
}

export interface NewDraftUsageFallbackCopy {
  readonly title: string;
  readonly description: string;
  /**
   * The banner's button: back to the default after a switch, over to the offered model, or none
   * when nothing else can take the thread.
   */
  readonly action: { readonly label: string; readonly selection: ModelSelection } | null;
  /** The banner shows while the draft runs on this instance. */
  readonly shownForInstanceId: ProviderInstanceId;
}

/**
 * The composer banner of a new draft whose default account is out of usage: which account, until
 * when, what the draft uses or is offered instead, and what was skipped.
 */
export function describeNewDraftUsageFallback(
  fallback: NewDraftUsageFallback,
  providers: ReadonlyArray<ServerProvider>,
  locale?: string,
): NewDraftUsageFallbackCopy {
  const fromLabel = usageFallbackSelectionLabel(fallback.from, providers);
  const fromProvider = providers.find(
    (provider) => provider.instanceId === fallback.from.instanceId,
  );
  const providerName = fromProvider
    ? (PROVIDER_DISPLAY_NAMES[fromProvider.driver] ?? providerInstanceDisplayName(fromProvider))
    : fallback.from.instanceId;
  const resets = fallback.resetAt
    ? `It resets ${formatUsageLimitReset(fallback.resetAt, locale)}.`
    : "Its reset time is unknown.";
  const skipped = usageFallbackSkippedLine(fallback.skipped, providers, locale);
  const join = (...parts: ReadonlyArray<string>) => parts.filter(Boolean).join(" ");
  const title = `${fromLabel} is out of usage`;
  if (fallback.action === "none") {
    return {
      title,
      description: join(resets, "No other provider with usage left can take this thread.", skipped),
      action: null,
      shownForInstanceId: fallback.from.instanceId,
    };
  }
  const toLabel = usageFallbackSelectionLabel(fallback.to, providers);
  if (fallback.action === "offered") {
    return {
      title,
      description: join(
        resets,
        `No other ${providerName} account has usage left; ${toLabel} has.`,
        skipped,
      ),
      action: { label: `Use ${toLabel}`, selection: fallback.to },
      shownForInstanceId: fallback.from.instanceId,
    };
  }
  const instead =
    fallback.kind === "account"
      ? fallback.to.model === fallback.from.model
        ? `This thread uses the same model on another account, ${toLabel}.`
        : `This thread uses another account, ${toLabel}.`
      : `No other ${providerName} account has usage left, so this thread uses ${toLabel}.`;
  return {
    title,
    description: join(instead, resets, skipped),
    action: { label: `Use ${fromLabel} anyway`, selection: fallback.from },
    shownForInstanceId: fallback.to.instanceId,
  };
}

export interface UsageFallbackProviderRow {
  readonly instanceId: ProviderInstanceId;
  readonly label: string;
  readonly excluded: boolean;
}

/**
 * The node's instances in the order a new thread tries them as another provider: the saved order
 * first, then the rest in the node's order. Saved instances the node no longer lists are dropped.
 */
export function usageFallbackProviderRows(
  providers: ReadonlyArray<ServerProvider>,
  value: UsageFallbackProviders,
): ReadonlyArray<UsageFallbackProviderRow> {
  const excluded = new Set<string>(value.excluded);
  const ordered: ServerProvider[] = [];
  for (const instanceId of value.order) {
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    if (provider && !ordered.includes(provider)) ordered.push(provider);
  }
  for (const provider of providers) if (!ordered.includes(provider)) ordered.push(provider);
  return ordered.map((provider) => ({
    instanceId: provider.instanceId,
    label: providerInstanceDisplayName(provider),
    excluded: excluded.has(provider.instanceId),
  }));
}

/** The settings value after moving one row up (-1) or down (1); the whole order is saved. */
export function moveUsageFallbackProvider(
  rows: ReadonlyArray<UsageFallbackProviderRow>,
  value: UsageFallbackProviders,
  instanceId: ProviderInstanceId,
  delta: -1 | 1,
): UsageFallbackProviders {
  const order = rows.map((row) => row.instanceId);
  const index = order.indexOf(instanceId);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= order.length) return value;
  [order[index], order[target]] = [order[target]!, order[index]!];
  return { order, excluded: value.excluded };
}

/** The settings value with one instance excluded from (or allowed back into) the fallback. */
export function setUsageFallbackProviderExcluded(
  value: UsageFallbackProviders,
  instanceId: ProviderInstanceId,
  excluded: boolean,
): UsageFallbackProviders {
  const rest = value.excluded.filter((candidate) => candidate !== instanceId);
  return { order: value.order, excluded: excluded ? [...rest, instanceId] : rest };
}
