/** A screen's own object: what it shows, and that it is in front. */
export interface ScreenView {
  readonly subscribe: (listener: () => void) => () => void;
  readonly setOnScreen: (onScreen: boolean) => void;
  readonly refresh: () => Promise<void>;
  readonly close: () => void;
}

/** A view outlives a short interruption of its subscription, which a covering screen makes. */
const VIEW_GRACE_MS = 1_000;

/** The open views of one screen, by the id the screen made for itself. */
export function createScreenViews<View extends ScreenView>() {
  interface Open {
    readonly view: View;
    subscribers: number;
    closing: ReturnType<typeof setTimeout> | null;
  }
  const open = new Map<string, Open>();
  return {
    get: (viewId: string): View | undefined => open.get(viewId)?.view,
    /** Holds the screen's view while it is subscribed to; `create` makes it the first time. */
    hold: (viewId: string, create: () => View, onChange: () => void): (() => void) => {
      let entry = open.get(viewId);
      if (entry === undefined) {
        entry = { view: create(), subscribers: 0, closing: null };
        open.set(viewId, entry);
      }
      const held = entry;
      held.subscribers += 1;
      if (held.closing !== null) clearTimeout(held.closing);
      held.closing = null;
      const stop = held.view.subscribe(onChange);
      return () => {
        stop();
        held.subscribers -= 1;
        if (held.subscribers > 0) return;
        held.closing = setTimeout(() => {
          open.delete(viewId);
          held.view.close();
        }, VIEW_GRACE_MS);
      };
    },
  };
}

/** Runs `work` for every change, once at a time: a change it causes itself runs it again after. */
export function createSync(work: () => void, changed: () => void): () => void {
  let running = false;
  let again = false;
  return () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        work();
      } while (again);
    } finally {
      running = false;
    }
    changed();
  };
}
