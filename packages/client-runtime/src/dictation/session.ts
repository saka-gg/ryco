// One composer's dictation, independent of the speech engine: the phases the
// controls show, where results land in the draft, and how a cancel, a newer
// start or a second composer ends an older run. Engines (iOS recognition, a
// browser recognizer, a recording sent for transcription) only report events.

import type { VoiceCloudProvider } from "@ryco/contracts/voice";

import {
  applyDictationResult,
  composeDictationDraft,
  describeDictationError,
  DICTATION_IDLE,
  dictationTranscriptText,
  EMPTY_DICTATION_TRANSCRIPT,
  pushDictationLevel,
  type DictationAnchor,
  type DictationErrorCode,
  type DictationState,
  type DictationSurface,
  type DictationTranscript,
} from "./model.ts";

/** What an engine reports while it runs. Calls after `onEnd` are ignored. */
export interface DictationEngineEvents {
  /** The microphone is open and speech is being taken. */
  readonly onListening: () => void;
  /** A revision of the open segment, or a final one (see `applyDictationResult`). */
  readonly onResult: (result: { readonly text: string; readonly isFinal: boolean }) => void;
  /** Input level, 0…1. */
  readonly onLevel: (level: number) => void;
  /** Why the run stops; `onEnd` still follows. */
  readonly onError: (code: DictationErrorCode) => void;
  /** The run is over: no more events. */
  readonly onEnd: () => void;
}

export interface DictationEngineRun {
  /** Stop listening and deliver what was said, then end. */
  readonly finish: () => void;
  /** Stop at once and deliver nothing. Need not call `onEnd`. */
  readonly cancel: () => void;
}

export interface DictationEngine {
  readonly surface: DictationSurface;
  /** The cloud service the recording goes to, for error wording; null on the device. */
  readonly provider: VoiceCloudProvider | null;
  readonly start: (events: DictationEngineEvents) => DictationEngineRun;
}

/** The composer's draft as dictation sees it: text plus caret or selection. */
export interface DictationDraft {
  readonly read: () => DictationAnchor;
  readonly write: (draft: { readonly text: string; readonly cursor: number }) => void;
}

export interface DictationSnapshot {
  readonly state: DictationState;
  /** When listening began (ms since epoch), for the elapsed timer. */
  readonly startedAt: number | null;
}

export interface DictationController {
  readonly getSnapshot: () => DictationSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Starts a run with the engine the resolver picks now, or shows why there is none. */
  readonly start: () => void;
  /** Ends listening and keeps what was said. */
  readonly finish: () => void;
  /** Ends listening and puts the draft back as it was. */
  readonly cancel: () => void;
  readonly dismissError: () => void;
  /** Cancels any run; the controller stays usable. */
  readonly dispose: () => void;
}

export type DictationEngineResolution =
  | { readonly ok: true; readonly engine: DictationEngine }
  | { readonly ok: false; readonly code: DictationErrorCode; readonly surface: DictationSurface };

/** True while a run is starting, listening or finishing. */
export function isDictationActive(state: DictationState): boolean {
  return state.phase === "preparing" || state.phase === "listening" || state.phase === "finishing";
}

// One microphone, one dictation: starting in a second composer cancels the first.
let activeController: DictationController | null = null;

export function createDictationController(options: {
  readonly resolveEngine: () => DictationEngineResolution;
  readonly draft: DictationDraft;
  /** Level history for the meter; kept out of snapshots so levels don't re-render the composer. */
  readonly onLevels?: (levels: ReadonlyArray<number>) => void;
  readonly now?: () => number;
}): DictationController {
  const now = options.now ?? (() => Date.now());
  const listeners = new Set<() => void>();
  let snapshot: DictationSnapshot = { state: DICTATION_IDLE, startedAt: null };
  let levels: ReadonlyArray<number> = [];
  interface Run {
    readonly engine: DictationEngine;
    handle: DictationEngineRun | null;
    anchor: DictationAnchor | null;
    transcript: DictationTranscript;
    /** The draft holds spoken text that a cancel must take back out. */
    wrote: boolean;
  }
  let run: Run | null = null;

  const publish = (next: DictationSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };
  const setLevels = (next: ReadonlyArray<number>) => {
    levels = next;
    options.onLevels?.(levels);
  };
  const release = () => {
    if (activeController === controller) activeController = null;
  };

  const fail = (engine: DictationEngine | null, surface: DictationSurface, code: string) => {
    const described = describeDictationError(code, {
      surface,
      provider: engine?.provider ?? null,
    });
    publish({
      state: described
        ? { phase: "error", error: described.message, errorAction: described.action }
        : DICTATION_IDLE,
      startedAt: null,
    });
  };

  const stopRun = (restore: boolean) => {
    const current = run;
    run = null;
    release();
    if (!current) return;
    current.handle?.cancel();
    if (restore && current.wrote && current.anchor) {
      const { text, start, end } = current.anchor;
      options.draft.write({ text, cursor: start === end ? start : end });
    }
  };

  const controller: DictationController = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    start: () => {
      if (isDictationActive(snapshot.state)) return;
      const resolved = options.resolveEngine();
      if (!resolved.ok) {
        fail(null, resolved.surface, resolved.code);
        return;
      }
      if (activeController && activeController !== controller) activeController.cancel();
      activeController = controller;
      const current: Run = {
        engine: resolved.engine,
        handle: null,
        anchor: null,
        transcript: EMPTY_DICTATION_TRANSCRIPT,
        wrote: false,
      };
      run = current;
      setLevels([]);
      publish({ state: { phase: "preparing", error: null, errorAction: null }, startedAt: null });
      const owns = () => run === current;
      let failed = false;
      current.handle = resolved.engine.start({
        onListening: () => {
          if (!owns() || snapshot.state.phase !== "preparing") return;
          publish({
            state: { phase: "listening", error: null, errorAction: null },
            startedAt: now(),
          });
        },
        onResult: (result) => {
          if (!owns()) return;
          // Anchor at the first words: a batch engine answers after the recording, and the
          // caret then is where the person expects them.
          current.anchor ??= options.draft.read();
          current.transcript = applyDictationResult(current.transcript, result);
          const spoken = dictationTranscriptText(current.transcript);
          if (spoken.length === 0 && !current.wrote) return;
          current.wrote = true;
          options.draft.write(composeDictationDraft(current.anchor, spoken));
        },
        onLevel: (level) => {
          if (!owns()) return;
          setLevels(pushDictationLevel(levels, level));
        },
        onError: (code) => {
          if (!owns()) return;
          failed = true;
          fail(resolved.engine, resolved.engine.surface, code);
        },
        onEnd: () => {
          if (!owns()) return;
          run = null;
          release();
          setLevels([]);
          if (!failed || snapshot.state.phase !== "error") {
            publish({ state: DICTATION_IDLE, startedAt: null });
          } else {
            publish({ ...snapshot, startedAt: null });
          }
        },
      });
    },
    finish: () => {
      const current = run;
      if (!current || snapshot.state.phase === "finishing") return;
      publish({ state: { phase: "finishing", error: null, errorAction: null }, startedAt: null });
      current.handle?.finish();
    },
    cancel: () => {
      stopRun(true);
      setLevels([]);
      if (snapshot.state.phase !== "idle") publish({ state: DICTATION_IDLE, startedAt: null });
    },
    dismissError: () => {
      if (snapshot.state.phase === "error") publish({ state: DICTATION_IDLE, startedAt: null });
    },
    dispose: () => {
      stopRun(false);
      setLevels([]);
    },
  };
  return controller;
}

export interface DictationBinding<Input> {
  readonly controller: DictationController;
  /** The level history, newest last. Read it in an animation frame, not while rendering. */
  readonly levels: { readonly current: ReadonlyArray<number> };
  /** Points the controller at a component's latest props; call it after each committed render. */
  readonly bind: (input: Input) => void;
}

/**
 * A controller for one composer whose engine and draft follow the props the
 * composer last bound, so a UI keeps no refs of its own for them (a React
 * component creates it once and calls `bind` from an effect).
 */
export function createDictationBinding<Input>(
  initial: Input,
  options: {
    readonly resolveEngine: (input: Input) => DictationEngineResolution;
    readonly readDraft: (input: Input) => DictationAnchor;
    readonly writeDraft: (
      input: Input,
      draft: { readonly text: string; readonly cursor: number },
    ) => void;
    readonly onLevels?: (levels: ReadonlyArray<number>) => void;
    readonly now?: () => number;
  },
): DictationBinding<Input> {
  let input = initial;
  const levels: { current: ReadonlyArray<number> } = { current: [] };
  const controller = createDictationController({
    resolveEngine: () => options.resolveEngine(input),
    draft: {
      read: () => options.readDraft(input),
      write: (draft) => options.writeDraft(input, draft),
    },
    onLevels: (next) => {
      levels.current = next;
      options.onLevels?.(next);
    },
    ...(options.now ? { now: options.now } : {}),
  });
  return {
    controller,
    levels,
    bind: (next) => {
      input = next;
    },
  };
}
