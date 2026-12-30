import { createSideChatStore, type SideChatState } from "@ryco/client-runtime/state/side-chat";

/** A side chat's question as its field sees it. */
export interface SideDraft {
  readonly text: string;
  /** Rises when the text was replaced by something else than the field. */
  readonly revision: number;
}

const EMPTY: SideDraft = { text: "", revision: 0 };

/**
 * The side chats, in memory only, and the revision of each one's unsent question: the field lives
 * in the app and takes over the text only when it was not the field that wrote it.
 */
export function createSideDrafts() {
  const store = createSideChatStore();
  const drafts = new Map<string, SideDraft>();
  const read = (key: string) => drafts.get(key) ?? EMPTY;
  store.subscribe(({ chatsByThreadKey }: SideChatState) => {
    for (const [key, { draft }] of Object.entries(chatsByThreadKey)) {
      const { text, revision } = read(key);
      if (draft !== text) drafts.set(key, { text: draft, revision: revision + 1 });
    }
  });
  return {
    store,
    read,
    /** What the field holds. False when the text was replaced meanwhile. */
    write: (key: string, { text, revision }: SideDraft): boolean => {
      if (store.getState().chatsByThreadKey[key] === undefined) return false;
      if (read(key).revision !== revision) return false;
      drafts.set(key, { text, revision });
      store.getState().setDraft(key, text);
      return true;
    },
    forget: (key: string): void => {
      store.getState().clear(key);
      store.setState(({ chatsByThreadKey: { [key]: _gone, ...chatsByThreadKey } }) => ({
        chatsByThreadKey,
      }));
      drafts.delete(key);
    },
  };
}
