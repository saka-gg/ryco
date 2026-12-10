import type { NewDraftUsageFallback } from "@ryco/client-runtime/state/settings";
import {
  describeNewDraftUsageFallback,
  type NewDraftUsageFallbackCopy,
} from "@ryco/client-runtime/state/settings/usageFallback";
import type { ServerProvider } from "@ryco/contracts";
import { create } from "zustand";

import type { DraftId } from "./composerDraftStore";

/**
 * Why a fresh draft opened on another model, or what it is offered, because its default's
 * account was out of usage (`resolveNewDraftUsageFallback`). Held in memory per draft, with the
 * copy as it read when the draft opened, so the notice reads the same until it is dismissed or the
 * draft is sent; a reload drops it and keeps the model.
 */
export interface NewThreadUsageFallbackNotice {
  readonly fallback: NewDraftUsageFallback;
  readonly copy: NewDraftUsageFallbackCopy;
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

export function newThreadUsageFallbackNotice(
  fallback: NewDraftUsageFallback,
  providers: ReadonlyArray<ServerProvider>,
): NewThreadUsageFallbackNotice {
  return { fallback, copy: describeNewDraftUsageFallback(fallback, providers) };
}
