import { threadTexts } from "../thread/texts.ts";
import { deriveClaudeFastModeNotice } from "@ryco/client-runtime/state/session";
import {
  normalizeInteractionModeForProviderTarget,
  toggleModelFavorite,
} from "@ryco/client-runtime/state/composer";
import {
  SPEED_TIER_LABELS,
  getTuningScale,
  isTuningDescriptor,
  nextSpeedTier,
  reasoningTone,
} from "@ryco/client-runtime/state/composer/modelTuning";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import type {
  AgentTokenMode,
  EnvironmentApi,
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ScopedThreadRef,
} from "@ryco/contracts";
import {
  getModelSelectionOptionDescriptors,
  getProviderOptionCurrentValue,
} from "@ryco/shared/model";

import type { ChatFacts, ComposerServices, OpenChat } from "./chatFacts.ts";
import { errorMessage } from "./errorMessage.ts";
import {
  applyComposerTuningChange,
  composerControlsCaution,
  composerTriggerTraits,
  resolveComposerTuning,
  summarizeComposerTuning,
  type ComposerTuningChange,
} from "./model/composerFooterModel.ts";
import { contextWindowOptionOf } from "./model/contextWindowSummary.ts";
import {
  liveThreadModelSelectionSupported,
  mobileThreadModelSelectionSync,
  mobileThreadModelSelectionView,
} from "./model/liveThreadModelSelection.ts";
import {
  applyModelOption,
  listModelPickerEntries,
  resolveModelPillFastMode,
} from "./model/modelPickerModel.ts";
import {
  buildModelPickerList,
  buildModelPickerTabs,
  initialModelPickerTab,
  legacyRowKey,
  resolveModelPickerRowSelection,
  searchModelPickerGroups,
  type ModelPickerModelRow,
} from "./model/modelPickerTabsModel.ts";
import { resolveSessionPolicySelection } from "./model/sessionPolicyModel.ts";
import { offeredTokenModes, tokenModeConfig } from "./model/sessionPolicyPresentation.ts";
import {
  modelPickerSelectionAvailable,
  threadSessionPolicyModel,
} from "./model/threadComposerModel.ts";
import type { UnstartedChat } from "./unstartedChats.ts";

const capabilitiesOf = ({ modelPicker, selectedModel }: ChatFacts) => {
  const key = `${selectedModel?.instanceId}:${selectedModel?.model}`;
  return (modelPicker ? listModelPickerEntries(modelPicker) : []).find((entry) => entry.key === key)
    ?.capabilities;
};

const tuningOf = ({ modelPicker, selectedModel, draft }: ChatFacts) =>
  modelPicker && selectedModel
    ? resolveComposerTuning({ model: modelPicker, selection: selectedModel, prompt: draft.text })
    : null;

/** The selected model's context window ("1m"): what was chosen, else the model's default. */
export function contextWindowSizeOf(chat: ChatFacts): string | null {
  const { selectedModel } = chat;
  const descriptor = getModelSelectionOptionDescriptors(selectedModel, capabilitiesOf(chat)).find(
    ({ id }) => id === "contextWindow",
  );
  const value = getProviderOptionCurrentValue(descriptor) ?? contextWindowOptionOf(selectedModel);
  return typeof value === "string" ? value : null;
}

/** The dial: effort (or thinking) stops, the speed button, the context window. */
function dialOf(chat: ChatFacts) {
  const tuning = tuningOf(chat);
  if (!tuning) return null;
  const scale = getTuningScale(tuning);
  const contextValue = tuning.contextWindow && getProviderOptionCurrentValue(tuning.contextWindow);
  const next = nextSpeedTier(tuning.descriptors);
  return {
    scale: scale && {
      kind: scale.kind,
      stops: scale.stops.map(({ id, label, isDefault }) => ({
        id,
        label,
        isDefault,
        tone: scale.kind === "effort" ? reasoningTone(id) : null,
      })),
      index: scale.index,
      lockedReason:
        scale.kind === "effort" && tuning.ultrathinkInBodyText
          ? "Your prompt contains “ultrathink”. Remove it to change effort."
          : null,
    },
    thinking:
      tuning.thinking && scale?.kind === "effort" ? tuning.thinking.currentValue === true : null,
    speed:
      tuning.speedTiers.length > 1
        ? { value: tuning.speed, label: SPEED_TIER_LABELS[tuning.speed], next }
        : null,
    contextWindowTitle: threadTexts.read()("context.title"),
    contextWindow: (tuning.contextWindow?.options ?? []).map(({ id, label }) => ({
      id,
      label,
      selected: id === contextValue,
    })),
    isDefault: tuning.isDefault,
  };
}

/** The model pill: what the next message runs on. */
export function modelControlOf(chat: ChatFacts) {
  const { modelPicker, selectedModel, driver, activities } = chat;
  if (!modelPicker) return null;
  const notice =
    driver === "claudeAgent" && selectedModel
      ? deriveClaudeFastModeNotice({
          activities,
          instanceId: selectedModel.instanceId,
          model: selectedModel.model,
          fastRequested: modelPicker.pillFastEnabled,
        })
      : null;
  const pill = resolveModelPillFastMode(modelPicker, notice);
  const traits = composerTriggerTraits(summarizeComposerTuning(tuningOf(chat)), false);
  const capabilities = capabilitiesOf(chat);
  const others = new Set(
    selectedModel && capabilities
      ? getModelSelectionOptionDescriptors(selectedModel, capabilities)
          .filter((descriptor) => !isTuningDescriptor(descriptor))
          .map((descriptor) => descriptor.id)
      : [],
  );
  return {
    label: modelPicker.pillLabel,
    tab: chat.selectedModel?.instanceId ?? "",
    provider: modelPicker.pillProviderDriver,
    accessibilityLabel: pill.accessibilityLabel,
    effort: traits?.level ?? null,
    speed: traits?.speed ?? ("standard" as const),
    // Claude Code's own report of Fast wins over what was asked for.
    speedNotice: notice && { symbol: pill.icon ?? null, muted: pill.muted, label: notice.label },
    contextWindow: traits?.contextWindowLabel ?? null,
    dial: dialOf(chat),
    options: modelPicker.options
      .filter((option) => others.has(option.id))
      .map(({ id, label, kind, choices, enabled }) => ({
        id,
        label,
        kind,
        enabled,
        choices: choices.map((choice) => ({
          id: choice.id,
          label: choice.label,
          selected: choice.selected,
        })),
      })),
  };
}

const tokenModesOf = ({ config }: ChatFacts) => offeredTokenModes(config?.settings);

/** The access, mode and token menus, with the reason a choice is not offered. */
export function accessControlOf(chat: ChatFacts) {
  const { thread, providers, selectedModel, driver, tokenMode } = chat;
  if (!thread) return null;
  const model = threadSessionPolicyModel({
    thread,
    providers,
    selectedModelSelection: selectedModel,
    threadProviderDriver: driver,
  });
  type Segment =
    | (typeof model.access.segments)[number]
    | NonNullable<typeof model.mode>["segments"][number];
  const choice = (segment: Segment) => ({
    id: segment.value,
    label: segment.label,
    shortLabel: segment.shortLabel,
    detail: segment.description,
    symbol: segment.icon,
    caution: segment.tone === "caution",
    selected: segment.selected,
    disabledReason: segment.disabledReason,
  });
  return {
    caution: composerControlsCaution(thread.runtimeMode),
    label: model.pillLabel,
    symbol: model.pillIcon,
    accessibilityLabel: model.pillAccessibilityLabel,
    access: model.access.segments.map(choice),
    mode: model.mode?.segments.map(choice) ?? [],
    tokens: tokenModesOf(chat).map((value) => {
      const { label, triggerLabel, description, icon } = tokenModeConfig[value];
      return {
        id: value,
        label,
        shortLabel: triggerLabel,
        detail: description,
        symbol: icon,
        caution: false,
        selected: value === tokenMode,
        disabledReason: model.readOnlyReason,
      };
    }),
  };
}

export interface ModelListQuery {
  readonly tab: string | null;
  readonly query: string;
  /** Row ids of the "Legacy models" folds that are open. */
  readonly expandedLegacy: ReadonlyArray<string>;
}

/** The picker's open tab, or the matches of a search across every provider. */
export function modelListOf(
  chat: Pick<ChatFacts, "modelPicker" | "selectedModel" | "favorites">,
  query: ModelListQuery,
) {
  const { modelPicker, selectedModel, favorites } = chat;
  if (!modelPicker || !selectedModel) return null;
  const tabs = buildModelPickerTabs(modelPicker);
  const tab =
    tabs.find((candidate) => candidate.id === query.tab)?.id ??
    initialModelPickerTab({ tabs, favoritesCount: favorites.length, selection: selectedModel });
  const list = buildModelPickerList({
    groups: searchModelPickerGroups(modelPicker.groups, query.query, modelPicker.lockedProviderKey),
    allEntries: listModelPickerEntries(modelPicker),
    tab,
    query: query.query,
    favorites,
    selection: selectedModel,
    expandedLegacy: new Set(
      modelPicker.groups
        .map((group) => group.providerKey)
        .filter((providerKey) => query.expandedLegacy.includes(legacyRowKey(providerKey))),
    ),
  });
  return { ...list, tabs };
}

/** The row a tap named, wherever the picker shows it: ids do not depend on the open tab. */
function modelRow(chat: ChatFacts, id: string): ModelPickerModelRow | null {
  const { modelPicker } = chat;
  if (!modelPicker) return null;
  for (const { id: tab } of buildModelPickerTabs(modelPicker)) {
    const list = modelListOf(chat, { tab, query: "", expandedLegacy: [legacyRowKey(tab)] });
    const row = list?.rows.find((candidate) => candidate.key === id);
    if (row?.kind === "model") return row;
  }
  return null;
}

/** The model a tap on a row chooses, or null when it chooses none. */
export function pickedModel(chat: ChatFacts, rowId: string): ModelSelection | null {
  const { selectedModel: selection, policyBlocked: disabled } = chat;
  const row = modelRow(chat, rowId);
  return row && selection ? resolveModelPickerRowSelection({ row, selection, disabled }) : null;
}

/** The model as the dial changes it, or null when that changes nothing. */
export function tunedModel(chat: ChatFacts, change: ComposerTuningChange): ModelSelection | null {
  const { modelPicker: model, selectedModel: selection } = chat;
  const tuning = tuningOf(chat);
  if (!model || !selection || !tuning) return null;
  if (change.kind === "effort" && tuning.ultrathinkInBodyText) return null;
  const next = applyComposerTuningChange({ model, selection, tuning, change });
  return next === selection ? null : next;
}

export function createModelActions(
  services: ComposerServices,
  read: (ref: ScopedThreadRef) => ChatFacts,
) {
  const { sessions, preferences, apis, actions, newCommandId } = services;

  const editable = (chat: ChatFacts): chat is OpenChat =>
    chat.thread !== undefined && !chat.policyBlocked && !chat.session.changingPolicy;

  const changeUnstarted = (
    unstarted: UnstartedChat,
    settings: Parameters<UnstartedChat["change"]>[0],
  ): true => {
    unstarted.change(settings);
    return true;
  };

  /** One change of the chat's settings on the machine, with its failure shown. */
  const change = (
    chat: OpenChat,
    work: (api: EnvironmentApi) => Promise<unknown>,
  ): Promise<boolean> =>
    sessions.busy(chat.ref, "changingPolicy", async () => {
      sessions.update(chat.ref, { error: null });
      try {
        await work(apis.ensure(chat.ref.environmentId));
        return true;
      } catch (error) {
        sessions.update(chat.ref, {
          error: errorMessage(error, "The session policy change did not apply."),
        });
        return false;
      }
    });

  /** Keeps the shared live-selection sync looking at what this composer shows. */
  function syncView(chat: ChatFacts): void {
    if (chat.unstarted || !liveThreadModelSelectionSupported(chat.config)) return;
    const { ref } = chat;
    mobileThreadModelSelectionSync.updateView(
      chat.key,
      mobileThreadModelSelectionView({
        api: () => apis.ensure(ref.environmentId),
        threadId: ref.threadId,
        serverModelSelection: chat.canonicalModel,
        composerModelSelection: chat.selectedModel,
        updateStaged: (update) =>
          sessions.update(ref, ({ stagedModel }) => ({ stagedModel: update(stagedModel) })),
        reportFailure: (error) => sessions.update(ref, { error }),
        newCommandId,
      }),
    );
  }

  /** The next message runs on `selection`; a machine that shares it live stores it now. */
  async function stage(chat: ChatFacts, selection: ModelSelection): Promise<boolean> {
    if (!editable(chat) || !modelPickerSelectionAvailable(chat.modelPicker, selection)) {
      return false;
    }
    if (chat.unstarted) {
      return changeUnstarted(chat.unstarted, { modelSelection: selection });
    }
    const { ref, thread, providers } = chat;
    sessions.update(ref, { stagedModel: selection, error: null });
    if (liveThreadModelSelectionSupported(chat.config)) {
      syncView(read(ref));
      mobileThreadModelSelectionSync.committed(chat.key);
    }
    const provider = providers.find(({ instanceId }) => instanceId === selection.instanceId);
    const mode = normalizeInteractionModeForProviderTarget(
      thread.interactionMode,
      provider?.supportsAskMode === true,
    );
    if (mode !== thread.interactionMode) {
      return change(chat, (api) => actions.setThreadInteractionMode(api, ref.threadId, mode));
    }
    return true;
  }

  return {
    syncView,
    leaveView: (ref: ScopedThreadRef) =>
      mobileThreadModelSelectionSync.release(scopedThreadKey(ref)),
    /** Another device, or this one's own write, changed the chat's stored model. */
    storedModelChanged: (ref: ScopedThreadRef) =>
      mobileThreadModelSelectionSync.serverChanged(scopedThreadKey(ref)),
    pick: async (ref: ScopedThreadRef, rowId: string): Promise<boolean> => {
      const chat = read(ref);
      const selection = pickedModel(chat, rowId);
      return selection !== null && stage(chat, selection);
    },
    toggleFavorite: (chat: ChatFacts, rowId: string): boolean => {
      const row = modelRow(chat, rowId);
      if (!row) return false;
      preferences.updatePreferences({
        favorites: toggleModelFavorite(chat.favorites, row.favorite),
      });
      return true;
    },
    tune: async (ref: ScopedThreadRef, tuningChange: ComposerTuningChange): Promise<boolean> => {
      const chat = read(ref);
      const selection = tunedModel(chat, tuningChange);
      return selection !== null && stage(chat, selection);
    },
    setOption: async (
      ref: ScopedThreadRef,
      optionId: string,
      value: string | boolean,
    ): Promise<boolean> => {
      const chat = read(ref);
      const capabilities = capabilitiesOf(chat);
      if (!chat.selectedModel || !capabilities) return false;
      const next = applyModelOption(chat.selectedModel, capabilities, optionId, value);
      return next !== chat.selectedModel && stage(chat, next);
    },
    setPolicy: async (
      ref: ScopedThreadRef,
      policy: "access" | "mode" | "tokens",
      value: string,
    ): Promise<boolean> => {
      const chat = read(ref);
      if (!editable(chat)) return false;
      const { threadId } = ref;
      if (policy === "tokens") {
        const mode = tokenModesOf(chat).find((option) => option === value);
        if (!mode || mode === chat.tokenMode || chat.thread.archivedAt !== null) return false;
        if (chat.unstarted) return changeUnstarted(chat.unstarted, { tokenMode: mode });
        return change(chat, (api) =>
          actions.setThreadTokenMode(api, threadId, mode satisfies AgentTokenMode),
        );
      }
      const model = threadSessionPolicyModel({
        thread: chat.thread,
        providers: chat.providers,
        selectedModelSelection: chat.selectedModel,
        threadProviderDriver: chat.driver,
      });
      if (policy === "access") {
        const mode = resolveSessionPolicySelection(model.access, value as RuntimeMode);
        if (chat.unstarted) {
          return mode !== null && changeUnstarted(chat.unstarted, { runtimeMode: mode });
        }
        return (
          mode !== null && change(chat, (api) => actions.setThreadRuntimeMode(api, threadId, mode))
        );
      }
      const mode =
        model.mode && resolveSessionPolicySelection(model.mode, value as ProviderInteractionMode);
      if (chat.unstarted) {
        return mode !== null && changeUnstarted(chat.unstarted, { interactionMode: mode });
      }
      return (
        mode !== null &&
        change(chat, (api) => actions.setThreadInteractionMode(api, threadId, mode))
      );
    },
  };
}

export type ModelActions = ReturnType<typeof createModelActions>;
