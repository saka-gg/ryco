// What every app does around the one read-aloud player: reply keys scoped to
// their thread, reading a reply's markdown with the person's settings, and
// stopping a reply when its thread is left. The platform supplies the speech
// engine, the settings and the locale; the app holds the one controller.

import { createReadAloudPlayer, type ReadAloudEngine, type ReadAloudPlayer } from "./player.ts";
import { speakableSegments } from "./speakable.ts";

/** The person's read-aloud settings, read again for every reply and segment. */
export interface ReadAloudSettings {
  /** 1 is normal speed; see `READ_ALOUD_MIN_RATE` and `READ_ALOUD_MAX_RATE` in contracts. */
  readonly rate: number;
  /** The platform's identifier for the chosen voice; empty for the system default. */
  readonly voice: string;
  readonly skipCode: boolean;
  /** See `SpeakableOptions`. */
  readonly isRefined?: boolean;
}

/** Speed choices offered in settings, as multiples of normal speed. */
export const READ_ALOUD_RATE_CHOICES: ReadonlyArray<number> = [0.75, 1, 1.25, 1.5, 1.75, 2];

/** The player key for a reply: its thread, then its message. */
export function readAloudKey(threadKey: string, messageId: string): string {
  return `${threadKey}\n${messageId}`;
}

/** Whether `key` (a player key, or null when idle) names a reply of `threadKey`. */
export function isReadAloudKeyInThread(key: string | null, threadKey: string): boolean {
  return key !== null && key.startsWith(`${threadKey}\n`);
}

export interface ReadAloudController {
  /** The app's one player, made on first use: starting another reply stops the current one. */
  readonly player: () => ReadAloudPlayer;
  /** Reads a reply aloud, or stops it when it is the one being read. */
  readonly toggle: (key: string, markdown: string) => void;
  /** Stops whatever is being read; nothing to do before the player was first used. */
  readonly stop: () => void;
  /** Stops reading when the reply being read belongs to `threadKey` (leaving the thread). */
  readonly stopInThread: (threadKey: string) => void;
}

export function createReadAloudController(options: {
  readonly engine: () => ReadAloudEngine;
  readonly settings: () => ReadAloudSettings;
  /** The locale sentences are split in, when the platform knows one. */
  readonly locale: () => string | undefined;
}): ReadAloudController {
  let player: ReadAloudPlayer | null = null;
  const current = (): ReadAloudPlayer => {
    player ??= createReadAloudPlayer({
      engine: options.engine(),
      settings: () => {
        const { rate, voice } = options.settings();
        return { rate, voice };
      },
    });
    return player;
  };
  return {
    player: current,
    toggle: (key, markdown) => {
      current().toggle(key, () => {
        const locale = options.locale();
        const { skipCode, isRefined = false } = options.settings();
        return speakableSegments(markdown, {
          skipCode,
          isRefined,
          ...(locale ? { locale } : {}),
        });
      });
    },
    stop: () => player?.stop(),
    stopInThread: (threadKey) => {
      if (player && isReadAloudKeyInThread(player.getSnapshot().key, threadKey)) player.stop();
    },
  };
}
