import {
  createDictationBinding,
  isDictationActive,
  type DictationAnchor,
  type DictationController,
  type DictationSnapshot,
} from "@ryco/client-runtime/dictation";
import type { EnvironmentId } from "@ryco/contracts";
import { useEffect, useState, useSyncExternalStore } from "react";

import { getClientSettings } from "../hooks/useSettings";
import { resolveWebDictationEngine } from "./dictationEngines";

export interface WebComposerDictation {
  readonly snapshot: DictationSnapshot;
  readonly active: boolean;
  readonly controller: DictationController;
  /** The level meter's history, newest last; read in an animation frame, not in render. */
  readonly levels: { readonly current: ReadonlyArray<number> };
}

interface ComposerDictationInput {
  /** The environment the draft belongs to: cloud transcription runs there. */
  readonly environmentId: EnvironmentId | null;
  readonly readDraft: () => DictationAnchor;
  readonly writeDraft: (draft: { readonly text: string; readonly cursor: number }) => void;
}

/**
 * Dictation into one web or desktop composer, driven by the controller every
 * Ryco client shares. The engine is chosen when dictation starts, from this
 * device's Voice settings, so a change there applies to the next recording.
 */
export function useComposerDictation(input: ComposerDictationInput): WebComposerDictation {
  const [binding] = useState(() =>
    createDictationBinding(input, {
      resolveEngine: (current) => {
        const settings = getClientSettings();
        return resolveWebDictationEngine({
          source: settings.dictationSource,
          language: settings.dictationLanguage,
          openRouterModel: settings.dictationOpenRouterModel,
          environmentId: current.environmentId,
        });
      },
      readDraft: (current) => current.readDraft(),
      writeDraft: (current, draft) => current.writeDraft(draft),
    }),
  );
  const { controller } = binding;
  useEffect(() => {
    binding.bind(input);
  });
  // A draft that moves to another thread or environment must not receive the old speech.
  useEffect(() => () => controller.cancel(), [controller, input.environmentId]);
  useEffect(() => () => controller.dispose(), [controller]);
  const snapshot = useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
  return {
    snapshot,
    active: isDictationActive(snapshot.state),
    controller,
    levels: binding.levels,
  };
}
