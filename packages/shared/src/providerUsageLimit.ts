/**
 * Turns provider rate-limit windows into one provider-agnostic usage-limit state:
 * whether the account is exhausted and when work can continue, and picks another
 * account to continue on when one is. Shared by the Claude and Codex adapters, the
 * usage-limit recovery worker, and the clients' new-thread and handoff choices, so
 * every surface agrees on which account is out of usage and which one takes over.
 *
 * @module providerUsageLimit
 */
import type {
  ModelSelection,
  ProviderDriverKind,
  ServerProvider,
  ServerProviderRateLimits,
  UsageLimitState,
} from "@ryco/contracts";

import { isProviderReady } from "./providerCapabilities.ts";

export interface UsageWindowObservation {
  readonly exhausted: boolean;
  /** Epoch milliseconds; null when the provider did not say. */
  readonly resetAtMs: number | null;
}

/** Larger values are not representable as a Date. */
const MAX_DATE_MS = 8.64e15;

export function isRepresentableEpochMs(value: number): boolean {
  return Number.isFinite(value) && Math.abs(value) < MAX_DATE_MS;
}

/**
 * All exhausted windows must reset before work can continue, so the latest reset wins.
 * `resetAt` is null when any exhausted window's reset is unknown. With `nowMs`, a window
 * whose known reset already passed no longer counts as exhausted.
 */
export function usageLimitStateFromWindows(
  windows: ReadonlyArray<UsageWindowObservation>,
  nowMs?: number,
): UsageLimitState {
  let exhausted = false;
  let unknownReset = false;
  let latestResetMs: number | null = null;
  for (const window of windows) {
    if (!window.exhausted) continue;
    const resetMs =
      window.resetAtMs !== null && isRepresentableEpochMs(window.resetAtMs)
        ? window.resetAtMs
        : null;
    if (resetMs !== null && nowMs !== undefined && resetMs <= nowMs) continue;
    exhausted = true;
    if (resetMs === null) {
      unknownReset = true;
    } else if (latestResetMs === null || resetMs > latestResetMs) {
      latestResetMs = resetMs;
    }
  }
  return {
    exhausted,
    resetAt:
      exhausted && !unknownReset && latestResetMs !== null
        ? new Date(latestResetMs).toISOString()
        : null,
  };
}

/**
 * Reads a registry usage probe (`ServerProvider.rateLimits`, resets in epoch seconds). Only the
 * account-wide slots count. Re-served (stale) numbers count only with `includeStale`: recovery
 * acts on fresh reads, while choosing an account to work on treats a full window the Limits page
 * still shows as **Limit reached** as full.
 */
export function usageLimitStateFromServerRateLimits(
  rateLimits: ServerProviderRateLimits | undefined,
  nowMs: number,
  options?: { readonly includeStale?: boolean },
): UsageLimitState {
  if (rateLimits?.stale && options?.includeStale !== true) {
    return { exhausted: false, resetAt: null };
  }
  const windows: UsageWindowObservation[] = [];
  for (const window of [rateLimits?.primary, rateLimits?.secondary, rateLimits?.tertiary]) {
    if (!window || !Number.isFinite(window.usedPercent)) continue;
    windows.push({
      exhausted: window.usedPercent >= 100,
      resetAtMs:
        window.resetsAt !== undefined && Number.isFinite(window.resetsAt)
          ? window.resetsAt * 1000
          : null,
    });
  }
  return usageLimitStateFromWindows(windows, nowMs);
}

/**
 * Whether a provider instance's account is out of usage now, from its last usage read. A full
 * window counts until its reported reset, also when the read is re-served after a failed or
 * throttled read. A provider that reports no usage (or none yet) is never exhausted: missing
 * usage is unknown, not full.
 */
export function providerUsageExhaustion(
  provider: Pick<ServerProvider, "rateLimits">,
  nowMs: number,
): UsageLimitState {
  return usageLimitStateFromServerRateLimits(provider.rateLimits, nowMs, { includeStale: true });
}

function providerOffersModel(provider: Pick<ServerProvider, "models">, model: string): boolean {
  return provider.models.some(
    (candidate) => candidate.slug === model || (candidate.aliases ?? []).includes(model),
  );
}

/**
 * Whether an instance can take work now: enabled, signed in, its last probe ready, and its
 * account not out of usage.
 */
export function providerHasUsageHeadroom(provider: ServerProvider, nowMs: number): boolean {
  return isProviderReady(provider) && !providerUsageExhaustion(provider, nowMs).exhausted;
}

/**
 * Whether two instances of one driver report the same signed-in account: the same email, on the
 * same plan or with either plan unknown (the Limits page counts such instances as one account).
 * Their usage is one allowance, so one can never take over from the other.
 */
function reportsSameAccount(left: ServerProvider, right: ServerProvider): boolean {
  const leftEmail = left.auth.email?.toLowerCase();
  if (!leftEmail || leftEmail !== right.auth.email?.toLowerCase()) return false;
  const leftPlan = left.rateLimits?.planType?.toLowerCase();
  const rightPlan = right.rateLimits?.planType?.toLowerCase();
  return leftPlan === undefined || rightPlan === undefined || leftPlan === rightPlan;
}

/**
 * Another account of the same provider driver that can run `selection`'s model now, as the
 * selection to continue with (same model and options, other instance), or null when there is
 * none. Never another driver: a thread only moves between accounts of the provider it runs on.
 * Candidates are tried in the order the node lists its instances, so the choice is predictable;
 * they must be ready, have usage left (`providerHasUsageHeadroom`), offer the same model, and not
 * be signed in to the same account as the selection's instance.
 */
export function findUsageFallbackAccount(input: {
  readonly driver: ProviderDriverKind;
  readonly selection: ModelSelection;
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly nowMs: number;
  /** Instances known to be out of usage that their snapshot may not show yet. */
  readonly excludeInstanceIds?: ReadonlySet<string> | undefined;
}): { readonly selection: ModelSelection; readonly provider: ServerProvider } | null {
  const source = input.providers.find(
    (provider) => provider.instanceId === input.selection.instanceId,
  );
  for (const provider of input.providers) {
    if (
      provider.driver !== input.driver ||
      provider.instanceId === input.selection.instanceId ||
      input.excludeInstanceIds?.has(provider.instanceId) === true ||
      (source !== undefined && reportsSameAccount(source, provider)) ||
      !providerHasUsageHeadroom(provider, input.nowMs) ||
      !providerOffersModel(provider, input.selection.model)
    ) {
      continue;
    }
    return {
      selection: {
        instanceId: provider.instanceId,
        model: input.selection.model,
        options: input.selection.options ?? [],
      },
      provider,
    };
  }
  return null;
}
