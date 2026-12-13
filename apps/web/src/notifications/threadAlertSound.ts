import type { ThreadAlertSound } from "@ryco/client-runtime/state/settings";

/** The part of an `AudioContext` the chimes use. */
export type ThreadAlertAudioContext = Pick<
  AudioContext,
  | "state"
  | "currentTime"
  | "destination"
  | "resume"
  | "suspend"
  | "close"
  | "createOscillator"
  | "createGain"
  | "addEventListener"
  | "removeEventListener"
>;

interface ChimeNote {
  readonly frequency: number;
  /** Seconds after the chime starts. */
  readonly at: number;
  readonly duration: number;
}

interface Chime {
  readonly wave: OscillatorType;
  readonly notes: ReadonlyArray<ChimeNote>;
}

/**
 * Synthesized, so no audio file ships or loads: a rising pair of notes when a
 * thread finishes, and a repeated higher note when one needs you.
 */
const CHIMES: Readonly<Record<ThreadAlertSound, Chime>> = {
  completion: {
    wave: "sine",
    notes: [
      { frequency: 659.25, at: 0, duration: 0.16 },
      { frequency: 987.77, at: 0.1, duration: 0.34 },
    ],
  },
  attention: {
    wave: "triangle",
    notes: [
      { frequency: 880, at: 0, duration: 0.12 },
      { frequency: 880, at: 0.17, duration: 0.22 },
    ],
  },
};

const PEAK_GAIN = 0.16;
const SILENT_GAIN = 0.0001;
const ATTACK_SECONDS = 0.01;
const UNLOCK_EVENTS = ["pointerdown", "keydown"] as const;
/** How long after the last sound the context is parked. */
const PARK_AFTER_MS = 1_000;

/** Schedules `chime` from now and returns the context time it ends at. */
function scheduleChime(context: ThreadAlertAudioContext, chime: Chime): number {
  const start = context.currentTime;
  let end = start;
  for (const note of chime.notes) {
    const at = start + note.at;
    const stop = at + note.duration;
    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    oscillator.type = chime.wave;
    oscillator.frequency.setValueAtTime(note.frequency, at);
    envelope.gain.setValueAtTime(SILENT_GAIN, at);
    envelope.gain.exponentialRampToValueAtTime(PEAK_GAIN, at + ATTACK_SECONDS);
    envelope.gain.exponentialRampToValueAtTime(SILENT_GAIN, stop);
    oscillator.connect(envelope).connect(context.destination);
    oscillator.start(at);
    oscillator.stop(stop);
    end = Math.max(end, stop);
  }
  return end;
}

export interface ThreadAlertSoundPlayer {
  /**
   * Plays `sound` unless a chime is still sounding, so a burst of alerts
   * chimes once. `shouldPlay` is asked last, right before the chime starts.
   */
  readonly play: (sound: ThreadAlertSound, shouldPlay: () => boolean) => void;
  readonly dispose: () => void;
}

/**
 * Browsers start audio only after a user gesture. The context is created, or
 * resumed, on a pointer or key press, and listening stops while it runs. A
 * page that already had a gesture, or needs none, gets a context at once. An alert
 * that arrives while audio is locked stays silent rather than chiming late.
 *
 * A running context keeps an output stream open that renders silence, with its audio thread, for
 * as long as the app runs. Where audio may start without a gesture, the context is therefore
 * parked (suspended) between chimes and resumed for the next one.
 */
export function createThreadAlertSoundPlayer(input: {
  readonly createAudioContext: () => ThreadAlertAudioContext | null;
  readonly gestureTarget: Pick<EventTarget, "addEventListener" | "removeEventListener">;
  /**
   * A new context may start without a gesture: the page already had one, or
   * (the desktop app) audio needs none.
   */
  readonly canStartAudio: () => boolean;
}): ThreadAlertSoundPlayer {
  let context: ThreadAlertAudioContext | null = null;
  let listening = false;
  let playingUntil = 0;
  let disposed = false;
  // Suspended by us, not by the browser: resumed by the next chime, not by a gesture.
  let parked = false;
  let parkTimer: ReturnType<typeof setTimeout> | null = null;

  const setListening = (next: boolean) => {
    if (listening === next) return;
    listening = next;
    for (const type of UNLOCK_EVENTS) {
      if (next)
        input.gestureTarget.addEventListener(type, unlock, { capture: true, passive: true });
      else input.gestureTarget.removeEventListener(type, unlock, { capture: true });
    }
  };
  // The context can also be suspended later (Safari interrupts it), which
  // waits for the next gesture again.
  const onStateChange = () => {
    if (!disposed) setListening(!parked && context?.state !== "running");
  };
  const cancelPark = () => {
    if (parkTimer === null) return;
    clearTimeout(parkTimer);
    parkTimer = null;
  };
  const parkAfter = (delayMs: number) => {
    cancelPark();
    // Only where the next chime can resume the context by itself.
    if (!input.canStartAudio()) return;
    parkTimer = setTimeout(() => {
      parkTimer = null;
      const current = context;
      if (disposed || current === null || current.state !== "running") return;
      parked = true;
      current.suspend().catch(() => {
        parked = false;
      });
    }, delayMs);
  };
  const chime = (
    current: ThreadAlertAudioContext,
    sound: ThreadAlertSound,
    shouldPlay: () => boolean,
  ) => {
    if (current.currentTime < playingUntil || !shouldPlay()) {
      // Resumed for a chime that no longer matters: park again rather than stay running.
      if (parkTimer === null) parkAfter(PARK_AFTER_MS);
      return;
    }
    try {
      playingUntil = scheduleChime(current, CHIMES[sound]);
    } catch (error) {
      console.warn("Thread alert sound failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
    parkAfter(Math.max(0, playingUntil - current.currentTime) * 1000 + PARK_AFTER_MS);
  };
  const ensureContext = () => {
    if (context !== null) return context;
    try {
      context = input.createAudioContext();
    } catch {
      context = null;
    }
    context?.addEventListener("statechange", onStateChange);
    return context;
  };
  function unlock() {
    const current = ensureContext();
    if (current === null || current.state === "running") {
      setListening(false);
      return;
    }
    current.resume().catch(() => undefined);
  }

  const initial = input.canStartAudio() ? ensureContext() : null;
  setListening(initial?.state !== "running");
  if (initial?.state === "running") parkAfter(PARK_AFTER_MS);

  return {
    play: (sound, shouldPlay) => {
      const current = context;
      if (disposed || current === null) return;
      if (parked) {
        cancelPark();
        current
          .resume()
          .then(() => {
            parked = false;
            if (disposed || current.state !== "running") return;
            chime(current, sound, shouldPlay);
          })
          .catch(() => {
            // The browser wants a gesture after all: wait for one, as for any locked context.
            parked = false;
            if (!disposed) setListening(true);
          });
        return;
      }
      if (current.state !== "running") return;
      chime(current, sound, shouldPlay);
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      cancelPark();
      setListening(false);
      context?.removeEventListener("statechange", onStateChange);
      context?.close().catch(() => undefined);
      context = null;
    },
  };
}
