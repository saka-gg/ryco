/**
 * The settings side of the usage fallback (`usageFallback.ts`): the choices of
 * `newThreadsProviderFallback` and the provider order `usageFallbackProviders` edits, for web and
 * the iOS app. Small on purpose: Settings loads it without the fallback decision.
 *
 * @module usageFallbackSettings
 */
import type { ProviderInstanceId, ServerProvider } from "@ryco/contracts";
import type {
  NewThreadProviderFallbackMode,
  UsageFallbackProviders,
} from "@ryco/contracts/settings";

import { providerInstanceDisplayName } from "../composer/providerInstances.ts";

/** The choices of `newThreadsProviderFallback`, as web and the iOS app list them. */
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
