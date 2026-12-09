import {
  createDictationBinding,
  isDictationActive,
  type DictationState,
} from "@ryco/client-runtime/dictation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { Linking } from "react-native";
import { useSharedValue, type SharedValue } from "react-native-reanimated";

import type { ComposerEditorSelection } from "../../native/ComposerEditor";
import { expoDictationEngine } from "./expoDictationEngine";

export interface ComposerDictation {
  readonly state: DictationState;
  /** A session is starting, listening or finishing: the draft follows the speech. */
  readonly active: boolean;
  readonly levels: SharedValue<ReadonlyArray<number>>;
  /** When listening began (ms since epoch); the bar counts its own timer from it. */
  readonly startedAt: number | null;
  readonly start: () => void;
  /** Ends listening and keeps what was said. */
  readonly finish: () => void;
  /** Ends listening and puts the draft back as it was. */
  readonly cancel: () => void;
  readonly dismissError: () => void;
  readonly openSettings: () => void;
}

/**
 * Dictation into one composer with iOS on-device speech recognition
 * (`expoDictationEngine`), driven by the dictation controller every Ryco
 * client shares (`@ryco/client-runtime/dictation`). Partial results stream
 * into the draft at the caret; cancelling restores the draft.
 */
export function useComposerDictation(input: {
  readonly text: string;
  /** The editor's caret now; speech lands there (or replaces the selection). */
  readonly readSelection: () => ComposerEditorSelection;
  readonly onChangeText: (text: string) => void;
  readonly onChangeSelection: (selection: ComposerEditorSelection) => void;
}): ComposerDictation {
  const levels = useSharedValue<ReadonlyArray<number>>([]);
  const [binding] = useState(() =>
    createDictationBinding(input, {
      resolveEngine: () => ({ ok: true, engine: expoDictationEngine }),
      readDraft: (current) => {
        const selection = current.readSelection();
        return { text: current.text, start: selection.start, end: selection.end };
      },
      writeDraft: (current, { text, cursor }) => {
        current.onChangeText(text);
        current.onChangeSelection({ start: cursor, end: cursor });
      },
      onLevels: (next) => levels.set(next),
    }),
  );
  const { controller } = binding;
  useEffect(() => {
    binding.bind(input);
  });
  useEffect(() => () => controller.dispose(), [controller]);
  const snapshot = useSyncExternalStore(controller.subscribe, controller.getSnapshot);

  return {
    state: snapshot.state,
    active: isDictationActive(snapshot.state),
    levels,
    startedAt: snapshot.startedAt,
    start: controller.start,
    finish: controller.finish,
    cancel: controller.cancel,
    dismissError: controller.dismissError,
    openSettings: () => {
      controller.dismissError();
      void Linking.openSettings();
    },
  };
}
