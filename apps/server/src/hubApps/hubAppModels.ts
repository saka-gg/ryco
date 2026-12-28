/**
 * The agents, models and effort levels a connected app may name, and the exact model selection
 * its words mean on this node.
 *
 * @module hubApps/hubAppModels
 */
import {
  AGENT_CONTROL_MCP_MODELS_PER_INSTANCE_MAX,
  DEFAULT_MODEL_BY_PROVIDER,
  PROVIDER_DISPLAY_NAMES,
  type EffectiveProjectPreferences,
  type ModelSelection,
  type OrchestrationProjectShell,
  type ProviderOptionSelection,
  type RuntimeMode,
  type SelectProviderOptionDescriptor,
  type ServerProvider,
  type ServerProviderModel,
  type ServerSettings,
} from "@ryco/contracts";
import type { HubAppModelsListResult, HubAppSpeed } from "@ryco/contracts/hub-app-calls";
import {
  getProviderOptionCurrentValue,
  modelSelectionSpeed,
  offeredFasterSpeeds,
  REASONING_DESCRIPTOR_IDS,
  withModelSelectionSpeed,
} from "@ryco/shared/model";
import { findServerProviderModel } from "@ryco/shared/serverProviderModels";
import { Effect } from "effect";

import { isAgentControlProviderReady } from "../agentControl/Services/AgentControlActionValidator.ts";
import { resolveProjectPreferences } from "../project/projectPreferences.ts";
import { failCall, listChoices } from "./hubAppFailure.ts";
import { matchName, type NameMatch } from "./nameMatching.ts";

/** "Claude", "Codex (work)": what the provider instance is called in Ryco. */
export const agentName = (provider: ServerProvider): string =>
  provider.displayName ?? PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.instanceId;

const agentCandidate = (provider: ServerProvider) => ({
  value: provider,
  id: provider.instanceId as string,
  names: [
    agentName(provider),
    provider.instanceId,
    provider.driver,
    PROVIDER_DISPLAY_NAMES[provider.driver] ?? provider.driver,
  ],
});

const modelCandidate = (provider: ServerProvider) => (model: ServerProviderModel) => ({
  value: model,
  id: model.slug,
  names: [
    model.name,
    model.slug,
    ...(model.shortName === undefined ? [] : [model.shortName]),
    ...(model.aliases ?? []),
  ],
  context: [
    ...agentCandidate(provider).names,
    ...(model.subProvider === undefined ? [] : [model.subProvider]),
  ],
});

const matchModel = (query: string, provider: ServerProvider): NameMatch<ServerProviderModel> => {
  const match = matchName(query, provider.models.map(modelCandidate(provider)));
  if (match.kind !== "ambiguous") return match;
  // A retired model only counts when nothing current fits.
  const current = match.choices.filter((model) => model.isLegacy !== true);
  return current.length === 1
    ? { kind: "match", value: current[0]!, tier: match.tier }
    : { ...match, choices: current.length > 0 ? current : match.choices };
};

/** Ids of the option that sets how hard a model thinks: OpenCode calls it a variant, Pi thinking. */
const EFFORT_DESCRIPTOR_IDS = new Set([...REASONING_DESCRIPTOR_IDS, "variant", "thinking"]);

export const effortDescriptor = (
  model: ServerProviderModel,
): SelectProviderOptionDescriptor | undefined =>
  model.capabilities?.optionDescriptors?.find(
    (descriptor): descriptor is SelectProviderOptionDescriptor =>
      descriptor.type === "select" && EFFORT_DESCRIPTOR_IDS.has(descriptor.id),
  );

/** The levels a selection can hold; the ones a provider only takes in the prompt are left out. */
const effortLevels = (descriptor: SelectProviderOptionDescriptor) =>
  descriptor.options.filter(
    (option) => descriptor.promptInjectedValues?.includes(option.id) !== true,
  );

const matchEffort = (query: string, model: ServerProviderModel): string | null => {
  const descriptor = effortDescriptor(model);
  if (descriptor === undefined) return null;
  const match = matchName(
    query,
    effortLevels(descriptor).map((option) => ({
      value: option.id,
      id: option.id,
      names: [option.id, option.label],
    })),
    { exactOnly: true },
  );
  return match.kind === "match" ? match.value : null;
};

export const listAgents = (
  providers: ReadonlyArray<ServerProvider>,
  query: string | undefined,
): HubAppModelsListResult => {
  const agents = providers
    .filter((provider) => provider.enabled)
    .flatMap((provider) => {
      const wholeAgent =
        query === undefined || matchName(query, [agentCandidate(provider)]).kind === "match";
      const found = wholeAgent ? null : matchModel(query, provider);
      const models =
        found === null
          ? // An agent with a catalogue of hundreds shows its first; a query finds the others.
            provider.models.slice(0, AGENT_CONTROL_MCP_MODELS_PER_INSTANCE_MAX)
          : found.kind === "match"
            ? [found.value]
            : found.kind === "ambiguous"
              ? found.choices
              : [];
      if (found !== null && models.length === 0) return [];
      return [
        {
          agent: agentName(provider),
          instanceId: provider.instanceId,
          available: isAgentControlProviderReady(provider),
          models: models.map((model) => {
            const descriptor = effortDescriptor(model);
            const current = getProviderOptionCurrentValue(descriptor);
            const speeds = offeredFasterSpeeds(model.capabilities?.optionDescriptors);
            return {
              model: model.slug,
              name: model.name,
              efforts:
                descriptor === undefined ? [] : effortLevels(descriptor).map((option) => option.id),
              defaultEffort: typeof current === "string" ? current : null,
              ...(speeds.length === 0 ? {} : { speeds }),
            };
          }),
        },
      ];
    });
  return { agents };
};

/** The model's name as Ryco shows it; its slug when no agent here lists it. */
export const modelName = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): string => {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return provider === undefined
    ? selection.model
    : (findServerProviderModel(provider.models, selection.model)?.name ?? selection.model);
};

/** "Claude Fable 5.2 (high, fast)", for the sentence an app reads back to its person. */
export const describeSelection = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
): string => {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  const model =
    provider === undefined ? undefined : findServerProviderModel(provider.models, selection.model);
  const descriptor = model === undefined ? undefined : effortDescriptor(model);
  const effort = selection.options?.find((option) => option.id === descriptor?.id)?.value;
  const name = modelName(providers, selection);
  const speed = modelSelectionSpeed(selection);
  const details = [
    ...(typeof effort === "string" ? [effort] : []),
    ...(speed === undefined ? [] : [speed]),
  ];
  return details.length === 0 ? name : `${name} (${details.join(", ")})`;
};

export interface ModelRequest {
  readonly providers: ReadonlyArray<ServerProvider>;
  readonly settings: ServerSettings;
  readonly project: Pick<OrchestrationProjectShell, "id" | "defaultModelSelection">;
  /** What the thread runs with now: it stands in for the project's default. */
  readonly current?: ModelSelection | undefined;
  readonly model?: string | undefined;
  readonly agent?: string | undefined;
  readonly effort?: string | undefined;
  readonly speed?: HubAppSpeed | undefined;
}

/**
 * What a new thread runs with: the model and agent named, else the project's default as Ryco
 * itself resolves it (`resolveProjectPreferences`). An agent that is not ready is never picked
 * silently. Named models are looked for with the project's default agent first, then the node's,
 * then the others in Ryco's order; the kind of match counts before the order.
 */
export const resolveModelSelection = (request: ModelRequest) =>
  Effect.flatMap(resolveModelAndEffort(request), (selection) =>
    request.speed === undefined
      ? Effect.succeed(selection)
      : withSpeed(request.providers, selection, request.speed),
  );

const resolveModelAndEffort = (request: ModelRequest) =>
  Effect.gen(function* () {
    const { providers, settings } = request;
    const enabled = providers.filter((provider) => provider.enabled);
    const ready = enabled.filter(isAgentControlProviderReady);
    const preferred =
      request.current === undefined
        ? resolveProjectPreferences({ settings, project: request.project }).initialModelSelection
        : { value: request.current, source: "project" as const };

    let among = ready;
    if (request.agent !== undefined) {
      const match = matchName(request.agent, enabled.map(agentCandidate));
      if (match.kind === "none") {
        return yield* failCall(
          "not-found",
          `There is no agent called "${request.agent}" on this device. It has ${listChoices(enabled.map(agentName))}.`,
        );
      }
      if (match.kind === "ambiguous") {
        return yield* failCall(
          "ambiguous",
          `Several agents fit "${request.agent}": ${listChoices(match.choices.map((provider) => `${agentName(provider)} (${provider.instanceId})`))}. Name one of them.`,
        );
      }
      if (!isAgentControlProviderReady(match.value)) {
        return yield* failCall("failed", notReady(match.value));
      }
      among = [match.value];
    }

    if (request.model === undefined) {
      const selection = yield* defaultSelection({
        ready,
        among,
        agentNamed: request.agent !== undefined,
        preferred,
        enabled,
      });
      return request.effort === undefined
        ? selection
        : yield* withEffort(providers, selection, request.effort);
    }

    const nodeDefault = settings.initialModelSelection?.instanceId;
    const rank = (provider: ServerProvider): number =>
      provider.instanceId === preferred.value.instanceId
        ? 0
        : provider.instanceId === nodeDefault
          ? 1
          : 2;
    const ordered = among.toSorted((left, right) => rank(left) - rank(right));
    const found = findModel(request.model, ordered);
    if (found !== null) {
      const { provider, match } = found;
      if (match.kind === "ambiguous") {
        return yield* failCall(
          "ambiguous",
          `Several models of ${agentName(provider)} fit "${request.model}": ${listChoices(match.choices.map((model) => model.name))}. Name one of them.`,
        );
      }
      const selection = selectionFor(provider, match.value, preferred.value);
      return request.effort === undefined
        ? selection
        : yield* withEffort(providers, selection, request.effort);
    }

    // "fable 5.2 high": the level came with the name.
    const [, name, level] = /^(.+?)[\s,(]+([^\s,()]+)\)?$/u.exec(request.model.trim()) ?? [];
    if (request.effort === undefined && name !== undefined && level !== undefined) {
      const named = findModel(name, ordered);
      if (named?.match.kind === "match" && matchEffort(level, named.match.value) !== null) {
        return yield* withEffort(
          providers,
          selectionFor(named.provider, named.match.value, preferred.value),
          level,
        );
      }
    }
    return yield* failCall("not-found", modelMissing(request.model, ordered, enabled));
  });

const notReady = (provider: ServerProvider): string =>
  `${agentName(provider)} is not ready on this device${provider.message === undefined ? "" : `: ${provider.message.slice(0, 200)}`}. Check it in Ryco on the device, under Settings → Providers, or name another agent.`;

interface FoundModel {
  readonly provider: ServerProvider;
  readonly match: Exclude<NameMatch<ServerProviderModel>, { readonly kind: "none" }>;
}

/** The first agent with the best kind of match. */
const findModel = (query: string, providers: ReadonlyArray<ServerProvider>): FoundModel | null => {
  let best: FoundModel | null = null;
  for (const provider of providers) {
    const match = matchModel(query, provider);
    if (match.kind === "none") continue;
    if (best === null || match.tier < best.match.tier) best = { provider, match };
  }
  return best;
};

const modelMissing = (
  query: string,
  ready: ReadonlyArray<ServerProvider>,
  enabled: ReadonlyArray<ServerProvider>,
): string => {
  const waiting = findModel(
    query,
    enabled.filter(
      (provider) => !ready.includes(provider) && !isAgentControlProviderReady(provider),
    ),
  );
  if (waiting?.match.kind === "match") {
    return `${waiting.match.value.name} needs ${notReady(waiting.provider)}`;
  }
  for (const provider of ready) {
    const update = matchName(
      query,
      (provider.updateRequiredModels ?? []).map((model) => ({
        value: model,
        id: model.slug,
        names: [model.name, model.slug],
        context: agentCandidate(provider).names,
      })),
    );
    if (update.kind === "match") {
      return `${update.value.name} needs ${agentName(provider)} ${update.value.minVersion} or newer on this device. Update it there, or name another model.`;
    }
  }
  const close = ready.flatMap((provider) => {
    const match = matchModel(query, provider);
    return match.kind === "none" ? match.close.map((model) => model.name) : [];
  });
  const choices =
    close.length > 0
      ? close
      : ready.flatMap((provider) =>
          provider.models.filter((model) => model.isLegacy !== true).map((model) => model.name),
        );
  return choices.length === 0
    ? `There is no model called "${query}" on this device.`
    : `There is no model called "${query}" on this device. ${close.length > 0 ? "Close to it" : "It has"}: ${listChoices(choices)}.`;
};

/** The default's own options (effort and the like) stay when its model is the one named. */
const selectionFor = (
  provider: ServerProvider,
  model: ServerProviderModel,
  preferred: ModelSelection,
): ModelSelection =>
  preferred.instanceId === provider.instanceId &&
  findServerProviderModel(provider.models, preferred.model)?.slug === model.slug
    ? withCurrentOptions(provider, model, preferred.options)
    : { instanceId: provider.instanceId, model: model.slug };

/** Options the model still has, with values it still takes: a saved default may be older. */
const withCurrentOptions = (
  provider: ServerProvider,
  model: ServerProviderModel,
  options: ModelSelection["options"],
): ModelSelection => {
  const kept = (options ?? []).filter((option) => isCurrentOption(model, option));
  return {
    instanceId: provider.instanceId,
    model: model.slug,
    ...(kept.length === 0 ? {} : { options: kept }),
  };
};

const isCurrentOption = (model: ServerProviderModel, option: ProviderOptionSelection): boolean => {
  const descriptor = model.capabilities?.optionDescriptors?.find(({ id }) => id === option.id);
  if (descriptor === undefined) return false;
  return descriptor.type === "boolean"
    ? typeof option.value === "boolean"
    : descriptor.options.some((candidate) => candidate.id === option.value);
};

const ownDefaultModel = (provider: ServerProvider): ServerProviderModel | undefined =>
  provider.models.find((model) => model.isDefault === true) ??
  findServerProviderModel(provider.models, DEFAULT_MODEL_BY_PROVIDER[provider.driver]) ??
  provider.models.find((model) => !model.isCustom) ??
  provider.models[0];

const defaultSelection = (input: {
  readonly ready: ReadonlyArray<ServerProvider>;
  readonly among: ReadonlyArray<ServerProvider>;
  readonly agentNamed: boolean;
  readonly preferred: EffectiveProjectPreferences["initialModelSelection"];
  readonly enabled: ReadonlyArray<ServerProvider>;
}) =>
  Effect.gen(function* () {
    const { preferred } = input;
    const provider = input.among.find(
      ({ instanceId }) => instanceId === preferred.value.instanceId,
    );
    const model =
      provider === undefined
        ? undefined
        : findServerProviderModel(provider.models, preferred.value.model);
    if (provider !== undefined && model !== undefined) {
      return withCurrentOptions(provider, model, preferred.value.options);
    }
    // Nobody chose the built-in default, so an agent that is ready stands in for it.
    if (input.agentNamed || preferred.source === "builtin") {
      for (const candidate of input.among) {
        const own = ownDefaultModel(candidate);
        if (own !== undefined) {
          return { instanceId: candidate.instanceId, model: own.slug } satisfies ModelSelection;
        }
      }
      return yield* failCall(
        "failed",
        "No agent is ready on this device. Open Ryco there and check Settings → Providers.",
      );
    }
    const chosen = input.enabled.find(
      ({ instanceId }) => instanceId === preferred.value.instanceId,
    );
    return yield* failCall(
      "failed",
      `The default model here is ${modelName(input.enabled, preferred.value)}${chosen === undefined ? ", whose agent is off on this device" : isAgentControlProviderReady(chosen) ? `, which ${agentName(chosen)} no longer offers` : `, and ${agentName(chosen)} is not ready on this device`}. Name another model${input.ready.length === 0 ? "" : `, for example ${listChoices(input.ready.flatMap((candidate) => ownDefaultModel(candidate)?.name ?? []))}`}, or change the default in Ryco.`,
    );
  });

/** The selection at another level, its other options kept. */
export const withEffort = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  effort: string,
) =>
  Effect.gen(function* () {
    const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
    const model =
      provider === undefined
        ? undefined
        : findServerProviderModel(provider.models, selection.model);
    const descriptor = model === undefined ? undefined : effortDescriptor(model);
    if (model === undefined || descriptor === undefined) {
      return yield* failCall(
        "invalid",
        `${model?.name ?? selection.model} has no effort levels. Leave effort out.`,
      );
    }
    const level = matchEffort(effort, model);
    if (level === null) {
      return yield* failCall(
        "not-found",
        `${model.name} has no effort level "${effort}". It has ${listChoices(effortLevels(descriptor).map((option) => option.id))}.`,
      );
    }
    return {
      ...selection,
      options: [
        ...(selection.options ?? []).filter((option) => option.id !== descriptor.id),
        { id: descriptor.id, value: level },
      ],
    } satisfies ModelSelection;
  });

/** The selection at another speed tier, its other options kept. */
export const withSpeed = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  speed: HubAppSpeed,
) =>
  Effect.gen(function* () {
    if (speed === "standard") return withModelSelectionSpeed(selection, speed);
    const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
    const model =
      provider === undefined
        ? undefined
        : findServerProviderModel(provider.models, selection.model);
    const offered = offeredFasterSpeeds(model?.capabilities?.optionDescriptors);
    if (!offered.includes(speed)) {
      return yield* failCall(
        "invalid",
        `${model?.name ?? selection.model} does not run at ${speed} speed here. ${
          offered.length === 0
            ? "It has standard speed only: leave speed out."
            : `It has ${listChoices(["standard", ...offered])}.`
        }`,
      );
    }
    return withModelSelectionSpeed(selection, speed);
  });

/** The most `ceiling` lets this model run at: Auto needs a model that can. */
export const supportedRuntimeMode = (
  providers: ReadonlyArray<ServerProvider>,
  selection: ModelSelection,
  ceiling: RuntimeMode,
): RuntimeMode => {
  if (ceiling !== "auto") return ceiling;
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  return findServerProviderModel(provider?.models ?? [], selection.model)?.supportsAutoMode ===
    false
    ? "auto-accept-edits"
    : ceiling;
};
