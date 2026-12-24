/** The device setting that lets recent conversation text be kept on this device. */
export interface ThreadContentCacheSetting {
  /** Whether message text may be stored and shown from storage right now. */
  readonly isEnabled: () => boolean;
  /**
   * Whether the person turned it off, so stored text has to go. Without it, not enabled means
   * turned off; with it, a choice that cannot be read keeps nothing new and removes nothing.
   */
  readonly isTurnedOff?: () => boolean;
  /** Resolves once `isEnabled` reflects the saved choice rather than a default. */
  readonly ready?: Promise<void>;
  /** Calls `listener` whenever `isEnabled` may have changed. */
  readonly subscribe?: (listener: () => void) => () => void;
}

/** Stored text has to go: the setting is off, and not only unknown. */
export function isContentTurnedOff(setting: ThreadContentCacheSetting | undefined): boolean {
  if (setting === undefined || setting.isEnabled()) return false;
  return setting.isTurnedOff?.() ?? true;
}
