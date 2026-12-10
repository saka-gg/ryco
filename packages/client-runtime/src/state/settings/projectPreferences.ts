import type {
  EffectiveProjectPreferences,
  EnvironmentApi,
  ModelSelection,
  ProjectId,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig,
  ServerProvider,
} from "@ryco/contracts";
import type { ModelFavorite, NewThreadProviderFallbackMode } from "@ryco/contracts/settings";
import {
  isProviderDefinitelyUnusable,
  isProviderKnownUnusable,
  isProviderReady,
  providerSessionsReceiveAgentControl,
} from "@ryco/shared/providerCapabilities";
import { findUsageFallbackAccount, providerUsageExhaustion } from "@ryco/shared/providerUsageLimit";
import { findServerProviderModel } from "@ryco/shared/serverProviderModels";

import { applyModelFavorite } from "../composer/modelFavorites.ts";
import {
  getAutoRuntimeModeUnavailableReason,
  getDefaultProviderModel,
} from "../composer/providerModels.ts";

/** Fresh drafts replace traits exactly; omission is not a request to retain sticky traits. */
export function initialDraftModelSelection(input: {
  readonly effective: EffectiveProjectPreferences | null;
  readonly fallback: ModelSelection;
  readonly explicit?: ModelSelection | undefined;
}): ModelSelection {
  const selection =
    input.explicit ?? input.effective?.initialModelSelection.value ?? input.fallback;
  return { ...selection, options: selection.options ?? [] };
}

/** The composer's last-used model selection (what `applyStickyState` seeds a draft with). */
export interface StickyModelSelectionState {
  readonly stickyActiveProvider: ProviderInstanceId | null;
  readonly stickyModelSelectionByProvider: Partial<Record<ProviderInstanceId, ModelSelection>>;
}

/**
 * The model a fresh draft opens on, or null to keep what `applyStickyState`
 * seeded. A caller's explicit choice wins as-is. A project or node preference
 * wins over the last-used selection; Ryco's built-in default only stands in
 * when there is none. A choice on a provider the node reports signed out,
 * failing, disabled or missing moves to the last-used selection, then the
 * built-in default, else to the first ready provider, when one of those can
 * run; a provider not probed yet keeps it. A configured project or node model
 * moves only when its provider is missing, signed out, off or not installed,
 * not when a probe failed or timed out.
 */
export function resolveNewDraftModelSelection(input: {
  readonly effective: EffectiveProjectPreferences | null;
  readonly explicit?: ModelSelection | undefined;
  readonly sticky: StickyModelSelectionState;
  readonly providers: ReadonlyArray<ServerProvider>;
}): ModelSelection | null {
  const { effective, explicit, sticky, providers } = input;
  if (explicit) return initialDraftModelSelection({ effective, fallback: explicit, explicit });
  const stickyOf = (instanceId: ProviderInstanceId) => {
    const selection = sticky.stickyModelSelectionByProvider[instanceId];
    return selection ? { ...selection, options: selection.options ?? [] } : null;
  };
  const lastUsed = sticky.stickyActiveProvider ? stickyOf(sticky.stickyActiveProvider) : null;
  const preference = effective?.initialModelSelection;
  const preferred = preference
    ? preference.source === "builtin" && lastUsed
      ? lastUsed
      : initialDraftModelSelection({ effective, fallback: preference.value })
    : lastUsed;
  if (!preferred || providers.length === 0) return preferred;
  const builtin =
    preference?.source === "builtin"
      ? initialDraftModelSelection({ effective, fallback: preference.value })
      : null;
  const snapshotOf = (selection: ModelSelection | null) =>
    selection
      ? providers.find((provider) => provider.instanceId === selection.instanceId)
      : undefined;
  // A provider the node doesn't list (deleted, or another node's) cannot run the draft; one it
  // hasn't probed yet reports a pending snapshot, which is no reason to move.
  const canRun = (
    selection: ModelSelection | null,
    unusable: (provider: ServerProvider) => boolean = isProviderKnownUnusable,
  ): selection is ModelSelection => {
    const snapshot = snapshotOf(selection);
    return snapshot !== undefined && !unusable(snapshot);
  };
  const configured = preference !== undefined && preference.source !== "builtin";
  if (canRun(preferred, configured ? isProviderDefinitelyUnusable : isProviderKnownUnusable))
    return preferred;
  if (canRun(lastUsed)) return lastUsed;
  if (canRun(builtin)) return builtin;
  const ready = providers.find(isProviderReady);
  // Nothing else can run: keep the choice, unless the node doesn't list it.
  if (!ready) return snapshotOf(preferred) || !builtin ? preferred : builtin;
  return (
    stickyOf(ready.instanceId) ?? {
      instanceId: ready.instanceId,
      model: getDefaultProviderModel(ready.models, ready.driver),
      options: [],
    }
  );
}

/**
 * Why a fallback candidate was passed over: it is turned off, its driver is unavailable, its last
 * probe failed or did not finish, it is signed out, its own account is out of usage, the settings
 * exclude it, or it cannot run the thread as configured (no Agent Control, Auto mode, Plan or Ask).
 */
export type UsageFallbackSkipReason =
  | "disabled"
  | "unavailable"
  | "error"
  | "signed-out"
  | "not-ready"
  | "out-of-usage"
  | "excluded"
  | "no-agent-control"
  | "no-auto-mode"
  | "no-plan-mode"
  | "no-ask-mode";

export interface UsageFallbackSkip {
  readonly instanceId: ProviderInstanceId;
  readonly reason: UsageFallbackSkipReason;
  /** For `out-of-usage`: when that account has usage again; null when unknown. */
  readonly resetAt: string | null;
}

/** What a new thread needs from the provider it runs on, so a fallback can run it as configured. */
export interface NewDraftRequirements {
  /**
   * The node's Agent Control is on. When the default's driver would give the thread Agent
   * Control's tools, a fallback must give them too (`providerSessionsReceiveAgentControl`).
   */
  readonly agentControl?: boolean | undefined;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
}

/** The node's choice for falling back to another provider (`newThreadsProviderFallback`). */
export interface NewDraftProviderFallbackSettings {
  readonly mode: NewThreadProviderFallbackMode;
  readonly order: ReadonlyArray<ProviderInstanceId>;
  readonly excluded: ReadonlyArray<ProviderInstanceId>;
}

/**
 * A new draft whose default model's account is out of usage, and what Ryco does about it.
 * `switched`: the draft opened on `to` (another account of the same provider, or another provider
 * when the node's setting says so). `offered`: the draft kept `from` and the composer offers `to`.
 * `none`: nothing else can take it; the composer says why and until when.
 */
export type NewDraftUsageFallback = {
  /** The selection the draft would have opened on. */
  readonly from: ModelSelection;
  /** When `from`'s account has usage again; null when unknown. */
  readonly resetAt: string | null;
  /** Instances passed over on the way, in the order they were tried. */
  readonly skipped: ReadonlyArray<UsageFallbackSkip>;
} & (
  | {
      /** Another account of `from`'s provider. */
      readonly kind: "account";
      readonly action: "switched";
      readonly to: ModelSelection;
    }
  | {
      readonly kind: "provider";
      readonly action: "switched" | "offered";
      readonly to: ModelSelection;
    }
  | { readonly kind: "provider"; readonly action: "none"; readonly to: null }
);

/** The node's provider-fallback settings, or null when it predates them (no cross-provider). */
export function newDraftProviderFallbackSettings(
  config: Pick<ServerConfig, "environment" | "settings"> | null | undefined,
): NewDraftProviderFallbackSettings | null {
  if (config?.environment.capabilities.usageLimitProviderFallback !== true) return null;
  return {
    mode: config.settings.newThreadsProviderFallback,
    order: config.settings.usageFallbackProviders.order,
    excluded: config.settings.usageFallbackProviders.excluded,
  };
}

/**
 * Why `provider` cannot take a new thread on `model` now, or null when it can. Readiness comes
 * from its last probe, usage from its last read (`providerUsageExhaustion`).
 */
export function usageFallbackBlocker(
  provider: ServerProvider,
  model: string,
  requirements: NewDraftRequirements,
  nowMs: number,
): Omit<UsageFallbackSkip, "instanceId"> | null {
  const reason = ((): UsageFallbackSkipReason | null => {
    if (!provider.enabled || provider.status === "disabled") return "disabled";
    if (provider.availability === "unavailable") return "unavailable";
    if (provider.auth.status === "unauthenticated") return "signed-out";
    if (provider.status === "error") return "error";
    if (!isProviderReady(provider)) return "not-ready";
    return null;
  })();
  if (reason) return { reason, resetAt: null };
  const exhaustion = providerUsageExhaustion(provider, nowMs);
  if (exhaustion.exhausted) return { reason: "out-of-usage", resetAt: exhaustion.resetAt };
  const requirement = ((): UsageFallbackSkipReason | null => {
    if (requirements.agentControl && !providerSessionsReceiveAgentControl(provider.driver))
      return "no-agent-control";
    if (
      requirements.runtimeMode === "auto" &&
      getAutoRuntimeModeUnavailableReason(provider.models, model) !== null
    )
      return "no-auto-mode";
    if (requirements.interactionMode === "plan" && provider.showInteractionModeToggle === false)
      return "no-plan-mode";
    if (requirements.interactionMode === "ask" && provider.supportsAskMode !== true)
      return "no-ask-mode";
    return null;
  })();
  return requirement ? { reason: requirement, resetAt: null } : null;
}

/**
 * The model a fallback opens on for an instance: the last-used one there (with its options), else
 * the user's first favorite there, else the provider's default; a remembered model the instance no
 * longer offers is passed over.
 */
function fallbackModelSelection(
  provider: ServerProvider,
  sticky: StickyModelSelectionState,
  favorites: ReadonlyArray<ModelFavorite>,
): ModelSelection {
  const offers = (model: string) => findServerProviderModel(provider.models, model) !== undefined;
  const lastUsed = sticky.stickyModelSelectionByProvider[provider.instanceId];
  if (lastUsed && offers(lastUsed.model)) return { ...lastUsed, options: lastUsed.options ?? [] };
  const empty: ModelSelection = { instanceId: provider.instanceId, model: "", options: [] };
  for (const favorite of favorites) {
    if (favorite.provider !== provider.instanceId || !offers(favorite.model)) continue;
    const selection = applyModelFavorite(
      favorite,
      empty,
      findServerProviderModel(provider.models, favorite.model)?.capabilities,
    );
    return { ...selection, options: selection.options ?? [] };
  }
  return {
    instanceId: provider.instanceId,
    model: getDefaultProviderModel(provider.models, provider.driver),
    options: [],
  };
}

/**
 * Whether a fresh draft should open on (or be offered) another model because the account of the
 * one it would open on (`selection`, from `resolveNewDraftModelSelection`) is out of usage now
 * (`providerUsageExhaustion`), and on which. Only a default counts: a caller's explicit choice is
 * never replaced. The one rule for web and the iOS app.
 *
 * 1. Other accounts of the same provider, with `enabled` (`newThreadsAvoidLimitedAccounts`): the
 *    same model on another account first (`findUsageFallbackAccount`), then each other account in
 *    the node's order with its own model. The draft switches.
 * 2. Without one, another provider (`providerFallback`, null on a node that predates it): the
 *    settings' order first, then the last-used provider, then the node's order; excluded ones are
 *    skipped. `offer` keeps the default and offers it; `switch` opens on it.
 *
 * A candidate must be enabled, ready, signed in, have usage left and run the thread as configured
 * (`usageFallbackBlocker`); every one passed over is listed in `skipped` with why. Null when the
 * account has usage, the draft has an explicit model, or the settings rule out any fallback.
 */
export function resolveNewDraftUsageFallback(input: {
  readonly selection: ModelSelection | null;
  readonly explicit?: ModelSelection | undefined;
  readonly sticky: StickyModelSelectionState;
  readonly providers: ReadonlyArray<ServerProvider>;
  /** `newThreadsAvoidLimitedAccounts`, on a node that supports it. */
  readonly enabled: boolean;
  /** `newDraftProviderFallbackSettings`; null or absent: no other provider. */
  readonly providerFallback?: NewDraftProviderFallbackSettings | null | undefined;
  readonly favorites?: ReadonlyArray<ModelFavorite> | undefined;
  readonly requirements?: NewDraftRequirements | undefined;
  readonly nowMs: number;
}): NewDraftUsageFallback | null {
  const { selection, providers, nowMs } = input;
  const providerMode = input.providerFallback?.mode ?? "off";
  if (input.explicit || !selection || (!input.enabled && providerMode === "off")) return null;
  const current = providers.find((provider) => provider.instanceId === selection.instanceId);
  if (!current) return null;
  const exhaustion = providerUsageExhaustion(current, nowMs);
  if (!exhaustion.exhausted) return null;
  const from = { ...selection, options: selection.options ?? [] };
  const requirements: NewDraftRequirements = {
    ...input.requirements,
    agentControl:
      input.requirements?.agentControl === true &&
      providerSessionsReceiveAgentControl(current.driver),
  };
  const favorites = input.favorites ?? [];
  const skipped: UsageFallbackSkip[] = [];
  const base = { from, resetAt: exhaustion.resetAt, skipped };
  const tryCandidate = (provider: ServerProvider, to: ModelSelection): boolean => {
    const blocker = usageFallbackBlocker(provider, to.model, requirements, nowMs);
    if (blocker) skipped.push({ instanceId: provider.instanceId, ...blocker });
    return blocker === null;
  };

  const accounts = providers.filter(
    (provider) => provider.driver === current.driver && provider.instanceId !== current.instanceId,
  );
  if (accounts.length > 0) {
    // Another account exists: switching providers is not this setting's call.
    if (!input.enabled) return null;
    const sameModel = findUsageFallbackAccount({
      driver: current.driver,
      selection: from,
      providers,
      nowMs,
    });
    if (
      sameModel &&
      usageFallbackBlocker(sameModel.provider, from.model, requirements, nowMs) === null
    ) {
      return { ...base, kind: "account", action: "switched", to: sameModel.selection };
    }
    for (const account of accounts) {
      const to = fallbackModelSelection(account, input.sticky, favorites);
      if (tryCandidate(account, to)) return { ...base, kind: "account", action: "switched", to };
    }
  }
  if (providerMode === "off" || !input.providerFallback) return null;

  const excluded = new Set<string>(input.providerFallback.excluded);
  const seen = new Set<string>([current.instanceId]);
  const order = [
    ...input.providerFallback.order,
    ...(input.sticky.stickyActiveProvider ? [input.sticky.stickyActiveProvider] : []),
    ...providers.map((provider) => provider.instanceId),
  ];
  for (const instanceId of order) {
    if (seen.has(instanceId)) continue;
    seen.add(instanceId);
    const provider = providers.find((candidate) => candidate.instanceId === instanceId);
    // Other accounts of the same provider were tried above.
    if (!provider || provider.driver === current.driver) continue;
    if (excluded.has(instanceId)) {
      skipped.push({ instanceId, reason: "excluded", resetAt: null });
      continue;
    }
    const to = fallbackModelSelection(provider, input.sticky, favorites);
    if (!tryCandidate(provider, to)) continue;
    return {
      ...base,
      kind: "provider",
      action: providerMode === "switch" ? "switched" : "offered",
      to,
    };
  }
  return { ...base, kind: "provider", action: "none", to: null };
}

/**
 * `resolveNewDraftUsageFallback` with the node's own settings: account switching where the node
 * supports it, its provider fallback, and Agent Control as the node runs it. Web and the iOS app
 * open new drafts through this.
 */
export function resolveNodeNewDraftUsageFallback(input: {
  readonly config: Pick<ServerConfig, "environment" | "settings" | "providers">;
  readonly selection: ModelSelection | null;
  readonly explicit?: ModelSelection | undefined;
  readonly sticky: StickyModelSelectionState;
  readonly favorites: ReadonlyArray<ModelFavorite>;
  readonly runtimeMode?: RuntimeMode | undefined;
  readonly interactionMode?: ProviderInteractionMode | undefined;
  readonly nowMs: number;
}): NewDraftUsageFallback | null {
  const { config } = input;
  return resolveNewDraftUsageFallback({
    selection: input.selection,
    explicit: input.explicit,
    sticky: input.sticky,
    providers: config.providers,
    enabled:
      config.environment.capabilities.usageLimitAccountFallback === true &&
      config.settings.newThreadsAvoidLimitedAccounts,
    providerFallback: newDraftProviderFallbackSettings(config),
    favorites: input.favorites,
    requirements: {
      agentControl: config.settings.agentControl.enabled,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
    },
    nowMs: input.nowMs,
  });
}

/** Never infer support from cached values or fall back after a capable node fails. */
export async function readEffectiveProjectPreferences(input: {
  readonly api: EnvironmentApi;
  readonly config: ServerConfig | null | undefined;
  readonly projectId?: ProjectId;
}): Promise<EffectiveProjectPreferences | null> {
  if (input.config?.environment.capabilities.projectPreferences !== true) return null;
  const read = input.api.server?.getProjectPreferences;
  if (!read) throw new Error("Project preferences are unavailable on this connection.");
  return read(input.projectId === undefined ? {} : { projectId: input.projectId });
}
