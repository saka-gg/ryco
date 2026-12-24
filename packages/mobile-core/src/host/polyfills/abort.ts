import { abortError, namedError } from "./errors.ts";
import { HostBasicEvent, HostEventTarget } from "./events.ts";

const trigger = Symbol("abort");

export class HostAbortSignal extends HostEventTarget {
  aborted = false;
  reason: unknown = undefined;
  onabort: ((event: unknown) => void) | null = null;

  throwIfAborted() {
    if (this.aborted) throw this.reason;
  }

  [trigger](reason: unknown) {
    if (this.aborted) return;
    this.aborted = true;
    this.reason = reason === undefined ? abortError() : reason;
    this.dispatchEvent(new HostBasicEvent("abort"));
  }

  static abort(reason?: unknown) {
    const signal = new HostAbortSignal();
    signal[trigger](reason);
    return signal;
  }

  static timeout(delayMs: number) {
    const signal = new HostAbortSignal();
    setTimeout(
      () => signal[trigger](namedError("TimeoutError", "The operation timed out.")),
      delayMs,
    );
    return signal;
  }

  static any(signals: Iterable<HostAbortSignal>) {
    const combined = new HostAbortSignal();
    const sources = [...signals];
    const aborted = sources.find((signal) => signal.aborted);
    if (aborted !== undefined) {
      combined[trigger](aborted.reason);
      return combined;
    }
    const stop = () => {
      for (const { signal, listener } of followed) signal.removeEventListener("abort", listener);
    };
    const followed = sources.map((signal) => ({
      signal,
      listener: () => {
        stop();
        combined[trigger](signal.reason);
      },
    }));
    for (const { signal, listener } of followed) signal.addEventListener("abort", listener);
    return combined;
  }
}

export class HostAbortController {
  readonly signal = new HostAbortSignal();

  abort(reason?: unknown) {
    this.signal[trigger](reason);
  }
}
