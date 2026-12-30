/** What a remote screen's keyboard sends: text, or a key without a character of its own. */
export type TypedInput<Key extends string> = { readonly text: string } | { readonly key: Key };

/**
 * Sends what is typed in the order it was typed, one call at a time. Letters typed while a call
 * is out go together in the next one, so fast typing never queues up behind a slow machine.
 */
export function createTypingQueue<Key extends string>(options: {
  readonly send: (input: TypedInput<Key>) => Promise<unknown>;
  readonly onError: (cause: unknown) => void;
}) {
  let waiting: Array<TypedInput<Key>> = [];
  let sending = false;
  let stopped = false;

  const drain = async () => {
    if (sending) return;
    sending = true;
    while (!stopped && waiting.length > 0) {
      const next = waiting[0]!;
      waiting = waiting.slice(1);
      try {
        await options.send(next);
      } catch (cause) {
        // What follows was typed on the belief that this arrived.
        waiting = [];
        if (!stopped) options.onError(cause);
      }
    }
    sending = false;
  };

  return {
    push: (input: TypedInput<Key>) => {
      if (stopped) return;
      const last = waiting.at(-1);
      if (last !== undefined && "text" in last && "text" in input) {
        waiting[waiting.length - 1] = { text: last.text + input.text };
      } else {
        waiting.push(input);
      }
      void drain();
    },
    stop: () => {
      stopped = true;
      waiting = [];
    },
  };
}
