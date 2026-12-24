// "Custom…" in an Inbox row's snooze menu: the request the sheet answers. The
// sheet's draft is `customSnoozeDraft` in the phone core.

// The open request. One at a time: a new request dismisses the previous one.
let pending: ((snoozedUntil: string | null) => void) | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** Opens the custom snooze sheet; resolves the chosen wake instant, or null when dismissed. */
export function requestCustomSnooze(): Promise<string | null> {
  pending?.(null);
  return new Promise((resolve) => {
    pending = resolve;
    emit();
  });
}

/** Answers the open request, from the sheet. */
export function finishCustomSnooze(snoozedUntil: string | null): void {
  const resolve = pending;
  pending = null;
  emit();
  resolve?.(snoozedUntil);
}

export function isCustomSnoozeRequested(): boolean {
  return pending !== null;
}

export function subscribeCustomSnooze(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}
