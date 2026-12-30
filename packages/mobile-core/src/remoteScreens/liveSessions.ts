import type { TopicDefinition } from "../bridge/define.ts";
import type { TopicSource, TopicValue } from "../bridge/implement.ts";

/** A screen's state while it is open: what it reads, and the stop of what it started. */
export interface LiveSession<Topic extends TopicDefinition> {
  readonly read: () => TopicValue<Topic>;
  readonly subscribe: (onChange: () => void) => () => void;
  readonly start: () => () => void;
}

/**
 * Screens that keep something of their own while they are open: a stream, a chosen tab, an
 * action under way. A topic opens one and its commands find it by the same key, so a command for
 * a screen that closed meanwhile does nothing.
 */
export function createLiveSessions<
  Topic extends TopicDefinition,
  Session extends LiveSession<Topic>,
>() {
  const open = new Map<string, { readonly session: Session; users: number; end: () => void }>();
  return {
    find: (key: string): Session | null => open.get(key)?.session ?? null,
    /** The topic of `key`: joins the open session, or starts one; the last to leave ends it. */
    topic: (key: string, create: () => Session): TopicSource<Topic> => {
      const own = create();
      return {
        read: () => (open.get(key)?.session ?? own).read(),
        subscribe: (onChange) => {
          let entry = open.get(key);
          if (entry === undefined) {
            entry = { session: own, users: 0, end: own.start() };
            open.set(key, entry);
          }
          const joined = entry;
          joined.users += 1;
          const stopListening = joined.session.subscribe(onChange);
          let left = false;
          return () => {
            if (left) return;
            left = true;
            stopListening();
            joined.users -= 1;
            if (joined.users > 0) return;
            open.delete(key);
            joined.end();
          };
        },
      };
    },
  };
}
