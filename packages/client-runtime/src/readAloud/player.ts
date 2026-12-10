// Plays one reply at a time through a platform speech engine (the browser's
// speechSynthesis with the system's voices on web and desktop): segment by
// segment, so pausing, stopping and switching replies act within a sentence,
// and an engine that drops long utterances never loses the rest.

/** One utterance in flight. `cancel` ends it without `onEnd` or `onError`. */
export interface ReadAloudUtterance {
  readonly cancel: () => void;
}

export interface ReadAloudEngine {
  readonly speak: (
    text: string,
    options: { readonly rate: number; readonly voice: string },
    events: {
      readonly onEnd: () => void;
      readonly onError: () => void;
    },
  ) => ReadAloudUtterance;
  /** Absent where the engine cannot pause; the player then stops instead. */
  readonly pause?: () => void;
  readonly resume?: () => void;
}

export type ReadAloudStatus = "idle" | "speaking" | "paused";

export interface ReadAloudSnapshot {
  readonly status: ReadAloudStatus;
  /** The reply being read (a message id), null when idle. */
  readonly key: string | null;
  /** Index of the segment being read, and how many there are. */
  readonly segment: number;
  readonly total: number;
  /** Set when the engine failed; cleared by the next play. */
  readonly error: string | null;
}

export const READ_ALOUD_IDLE: ReadAloudSnapshot = {
  status: "idle",
  key: null,
  segment: 0,
  total: 0,
  error: null,
};

export interface ReadAloudPlayer {
  readonly getSnapshot: () => ReadAloudSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
  /** Reads `segments` from `from`, replacing whatever is playing. */
  readonly play: (key: string, segments: ReadonlyArray<string>, from?: number) => void;
  /** Starts reading `key`, or stops it if it is the reply being read. */
  readonly toggle: (key: string, segments: () => ReadonlyArray<string>) => void;
  readonly pause: () => void;
  readonly resume: () => void;
  readonly stop: () => void;
  /** Moves by `delta` segments within the reply being read. */
  readonly skip: (delta: number) => void;
}

export function createReadAloudPlayer(options: {
  readonly engine: ReadAloudEngine;
  /** Read for every segment, so speed and voice changes apply from the next one. */
  readonly settings: () => { readonly rate: number; readonly voice: string };
}): ReadAloudPlayer {
  const { engine } = options;
  const listeners = new Set<() => void>();
  let snapshot: ReadAloudSnapshot = READ_ALOUD_IDLE;
  let segments: ReadonlyArray<string> = [];
  let utterance: ReadAloudUtterance | null = null;
  // Bumped whenever playback moves on, so a late event from an older utterance does nothing.
  let generation = 0;

  const publish = (next: ReadAloudSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const halt = () => {
    generation += 1;
    const current = utterance;
    utterance = null;
    current?.cancel();
  };

  const speakFrom = (index: number) => {
    halt();
    const key = snapshot.key;
    if (key === null || index >= segments.length) {
      segments = [];
      publish(READ_ALOUD_IDLE);
      return;
    }
    const mine = generation;
    publish({ status: "speaking", key, segment: index, total: segments.length, error: null });
    utterance = engine.speak(segments[index]!, options.settings(), {
      onEnd: () => {
        if (mine !== generation) return;
        utterance = null;
        speakFrom(index + 1);
      },
      onError: () => {
        if (mine !== generation) return;
        utterance = null;
        segments = [];
        publish({ ...READ_ALOUD_IDLE, error: "This device couldn't read the reply aloud." });
      },
    });
  };

  const player: ReadAloudPlayer = {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    play: (key, next, from = 0) => {
      halt();
      segments = next;
      snapshot = { ...READ_ALOUD_IDLE, key };
      speakFrom(Math.max(0, Math.min(from, next.length)));
    },
    toggle: (key, next) => {
      if (snapshot.key === key && snapshot.status !== "idle") {
        player.stop();
        return;
      }
      player.play(key, next());
    },
    pause: () => {
      if (snapshot.status !== "speaking") return;
      if (!engine.pause) {
        player.stop();
        return;
      }
      engine.pause();
      publish({ ...snapshot, status: "paused" });
    },
    resume: () => {
      if (snapshot.status !== "paused") return;
      if (engine.resume) {
        engine.resume();
        publish({ ...snapshot, status: "speaking" });
      } else {
        speakFrom(snapshot.segment);
      }
    },
    stop: () => {
      halt();
      segments = [];
      if (snapshot.status !== "idle" || snapshot.error !== null) publish(READ_ALOUD_IDLE);
    },
    skip: (delta) => {
      if (snapshot.status === "idle") return;
      speakFrom(Math.max(0, Math.min(segments.length - 1, snapshot.segment + delta)));
    },
  };
  return player;
}
