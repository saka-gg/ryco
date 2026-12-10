/**
 * New threads whose default account is out of usage: whether they move to another account or are
 * offered (or switched to) another provider (`resolveNewDraftUsageFallback`), what web and the
 * iOS app say about it, and the provider order its settings edit. One module for both apps,
 * loaded on first use: web imports it only when a provider is out of usage, or in Settings.
 *
 * @module usageFallback
 */
import type {
  ModelSelection,
  ProviderInstanceId,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig,
  ServerProvider,
} from "@ryco/contracts";
import type {
  ModelFavorite,
  NewThreadProviderFallbackMode,
  UsageFallbackProviders,
} from "@ryco/contracts/settings";
import { PROVIDER_DISPLAY_NAMES } from "@ryco/contracts/model";
import { getModelDisplayName } from "@ryco/shared/model";
import {
  isProviderReady,
  providerSessionsReceiveAgentControl,
} from "@ryco/shared/providerCapabilities";
import { findUsageFallbackAccount, providerUsageExhaustion } from "@ryco/shared/providerUsageLimit";
import { findServerProviderModel } from "@ryco/shared/serverProviderModels";

import { applyModelFavorite } from "../composer/modelFavorites.ts";
import { providerInstanceDisplayName } from "../composer/providerInstances.ts";
import {
  getAutoRuntimeModeUnavailableReason,
  getDefaultProviderModel,
} from "../composer/providerModels.ts";
import { formatUsageLimitReset } from "../threads/usageLimit.ts";
import type { StickyModelSelectionState } from "./projectPreferences.ts";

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
