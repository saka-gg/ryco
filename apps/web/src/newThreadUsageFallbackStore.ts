import { providerInstanceDisplayName } from "@ryco/client-runtime/state/composer";
import type { NewDraftUsageFallback } from "@ryco/client-runtime/state/settings";
import type { ModelSelection, ServerProvider } from "@ryco/contracts";
import { getModelDisplayName } from "@ryco/shared/model";
import { create } from "zustand";

import type { DraftId } from "./composerDraftStore";

/**
 * Why a fresh draft opened on another model: its default's account was out of usage
 * (`resolveNewDraftUsageFallback`). Held in memory per draft, with the labels as they were
 * when the draft opened, so the notice reads the same until it is dismissed or the draft is
 * sent; a reload drops it and keeps the model.
 */
export interface NewThreadUsageFallbackNotice extends NewDraftUsageFallback {
  readonly fromLabel: string;
  readonly toLabel: string;
}

interface NewThreadUsageFallbackStore {
  readonly byDraftId: Readonly<Record<string, NewThreadUsageFallbackNotice>>;
  readonly set: (draftId: DraftId, notice: NewThreadUsageFallbackNotice | null) => void;
}

export const useNewThreadUsageFallbackStore = create<NewThreadUsageFallbackStore>()((set) => ({
  byDraftId: {},
  set: (draftId, notice) =>
    set((state) => {
      if (notice === null && !(draftId in state.byDraftId)) return state;
      const byDraftId = { ...state.byDraftId };
      if (notice === null) delete byDraftId[draftId];
      else byDraftId[draftId] = notice;
      return { byDraftId };
    }),
}));

/** "Claude Work · Sonnet 4.5", as pickers name the instance and the model. */
function selectionLabel(
  selection: ModelSelection,
  providers: ReadonlyArray<ServerProvider>,
): string {
  const provider = providers.find((candidate) => candidate.instanceId === selection.instanceId);
  if (!provider) return selection.model;
  const model = provider.models.find((candidate) => candidate.slug === selection.model);
  const modelLabel = model
    ? getModelDisplayName(model, { preferShortName: true })
    : selection.model;
  return `${providerInstanceDisplayName(provider)} · ${modelLabel}`;
}

export function newThreadUsageFallbackNotice(
  fallback: NewDraftUsageFallback,
  providers: ReadonlyArray<ServerProvider>,
): NewThreadUsageFallbackNotice {
  return {
    ...fallback,
    fromLabel: selectionLabel(fallback.from, providers),
    toLabel: selectionLabel(fallback.to, providers),
  };
}
