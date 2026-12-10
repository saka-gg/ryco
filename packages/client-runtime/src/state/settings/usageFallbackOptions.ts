import type { NewThreadProviderFallbackMode } from "@ryco/contracts/settings";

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
