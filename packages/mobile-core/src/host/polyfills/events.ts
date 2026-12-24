import type { ReportError } from "./errors.ts";

export interface HostEvent {
  readonly type: string;
  target?: unknown;
  currentTarget?: unknown;
}

type Listener<Event extends HostEvent> =
  | ((event: Event) => void)
  | { readonly handleEvent: (event: Event) => void };

type ListenerOptions =
  | boolean
  | { readonly once?: boolean; readonly capture?: boolean; readonly signal?: unknown };

interface Registration<Event extends HostEvent> {
  readonly listener: Listener<Event>;
  readonly once: boolean;
  removed: boolean;
}

let report: ReportError = () => undefined;

/** Listener exceptions never reach the dispatcher; they are reported here. */
export function setListenerErrorReporter(next: ReportError): void {
  report = next;
}

/**
 * EventTarget without a tree: no capture or bubbling phases, since nothing in
 * the runtime builds one. `on<type>` properties are called like listeners.
 */
export class HostEventTarget<Event extends HostEvent = HostEvent> {
  readonly #registrations = new Map<string, Registration<Event>[]>();

  addEventListener(type: string, listener: Listener<Event> | null, options?: ListenerOptions) {
    if (listener === null) return;
    const list = this.#registrations.get(type) ?? [];
    if (list.some((entry) => entry.listener === listener)) return;
    const once = typeof options === "object" && options.once === true;
    // A new array, so a dispatch already running does not see it.
    this.#registrations.set(type, [...list, { listener, once, removed: false }]);
  }

  removeEventListener(type: string, listener: Listener<Event> | null) {
    const list = this.#registrations.get(type);
    const entry = list?.find((candidate) => candidate.listener === listener);
    if (list === undefined || entry === undefined) return;
    entry.removed = true;
    this.#registrations.set(
      type,
      list.filter((candidate) => candidate !== entry),
    );
  }

  dispatchEvent(event: Event): boolean {
    event.target ??= this;
    event.currentTarget = this;
    const handler = (this as unknown as Record<string, unknown>)[`on${event.type}`];
    if (typeof handler === "function") this.#call(handler as (event: Event) => void, event);
    for (const entry of this.#registrations.get(event.type) ?? []) {
      if (entry.removed) continue;
      if (entry.once) this.removeEventListener(event.type, entry.listener);
      this.#call(entry.listener, event);
    }
    return true;
  }

  #call(listener: Listener<Event>, event: Event) {
    try {
      if (typeof listener === "function") listener.call(this, event);
      else listener.handleEvent(event);
    } catch (error) {
      report(error);
    }
  }
}

export class HostBasicEvent implements HostEvent {
  readonly type: string;
  target?: unknown;
  currentTarget?: unknown;

  constructor(type: string) {
    this.type = type;
  }
}
