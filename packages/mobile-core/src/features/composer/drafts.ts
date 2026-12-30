import type { AppLifecycleService, KVService } from "@ryco/client-runtime/platform";

import { createStoredLoad, parseStored } from "../../persistence/storedLoad.ts";
import { createUnsentWorkGate } from "../chats/temporaryChats.ts";
import {
  isDraftComposerFileAttachment,
  type DraftComposerAttachment,
} from "./model/draftAttachments.ts";
import { mergeRestoredDraft } from "./delivery/optimisticUserMessages.ts";

const STORAGE_KEY = "ryco.composer.drafts.v1";
/** Chats whose drafts are kept; the one written longest ago goes first. */
const MAX_DRAFTS = 64;
const SAVE_DELAY_MS = 200;
/** Text replacements a late push can still be carried over. */
const MAX_REPLACEMENTS = 16;

export interface ChatDraft {
  readonly text: string;
  /**
   * Counts the times the core replaced the text itself (a send took it, a failed send gave it
   * back). Typing does not raise it. The text field adopts `text` only when this moved past the
   * revision it last adopted, so an echo of its own typing never overwrites newer typing.
   */
  readonly revision: number;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
}

type ReplaceText = (current: string) => string;

interface UnsentMessage {
  readonly prompt: string;
  readonly attachments: ReadonlyArray<DraftComposerAttachment>;
}

interface DraftEntry extends ChatDraft {
  /** Messages that left the field but were not handed to the machine yet, by message id. */
  readonly leaving: ReadonlyMap<string, UnsentMessage>;
  readonly replacements: ReadonlyArray<ReplaceText>;
}

const EMPTY: DraftEntry = {
  text: "",
  revision: 0,
  attachments: [],
  leaving: new Map(),
  replacements: [],
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const str = (value: unknown): string => (typeof value === "string" ? value : "");

/** A stored attachment, or null when nothing of it can be sent any more. */
function restoreAttachment(value: unknown): DraftComposerAttachment | null {
  if (!isRecord(value)) return null;
  const id = str(value.id);
  const name = str(value.name);
  const mimeType = str(value.mimeType);
  const { sizeBytes } = value;
  if (!id || !name || typeof sizeBytes !== "number" || !Number.isFinite(sizeBytes)) return null;
  if (value.type === "file") {
    const uploadToken = str(value.uploadToken);
    const expiresAt = str(value.expiresAt);
    const readUri = str(value.readUri);
    return {
      type: "file",
      id,
      name,
      mimeType,
      sizeBytes,
      readUri,
      ...(uploadToken ? { uploadToken } : {}),
      ...(expiresAt ? { expiresAt } : {}),
      ...(!uploadToken && !readUri ? { uploadState: "needsReattach" as const } : {}),
    };
  }
  const dataUrl = str(value.dataUrl);
  const previewUri = str(value.previewUri);
  if (value.type !== "image" || (!dataUrl && !previewUri)) return null;
  return { type: "image", id, name, mimeType, sizeBytes, dataUrl, previewUri };
}

const restoreMessage = (prompt: unknown, attachments: unknown): UnsentMessage => ({
  prompt: str(prompt),
  attachments: (Array.isArray(attachments) ? attachments : []).flatMap(
    (attachment) => restoreAttachment(attachment) ?? [],
  ),
});

/** What is left in the field once `sent` went out: what was typed after it. */
export function withoutSentText(current: string, sent: string): string {
  if (current.startsWith(sent)) return current.slice(sent.length);
  return sent.startsWith(current) ? "" : current;
}

/**
 * Every chat's unsent text and attachments. The text field owns what is shown and pushes its text
 * here when typing pauses; storage follows 200 ms later, and at once when the app goes to the
 * background. A draft outlives the screen and the process.
 */
export function createDrafts({
  kv,
  lifecycle,
  isBorrowed,
  isTemporary = () => false,
  onRestored,
}: {
  readonly kv: KVService;
  readonly lifecycle: Pick<AppLifecycleService, "subscribe">;
  /**
   * The field holds a message of the machine's queue. It is not stored: the queue still has it,
   * and after a restart nothing would say that sending it is an edit.
   */
  readonly isBorrowed: (threadKey: string) => boolean;
  /** Whose drafts are never stored (`isTemporaryChat`). */
  readonly isTemporary?: (threadKey: string) => boolean | null;
  /** A stored draft came back with attachments, whose uploads may have to go on. */
  readonly onRestored: (
    threadKey: string,
    attachments: ReadonlyArray<DraftComposerAttachment>,
  ) => void;
}) {
  const storage = createUnsentWorkGate(isTemporary);
  /** The stored drafts were read, or the first read failed and typing goes on without them. */
  let loaded = false;
  /** What was removed before the stored drafts were read; those are left out when they are. */
  const removedBeforeRead: Array<(key: string) => boolean> = [];
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const settle = () => {
    loaded = true;
    // Anything typed while this was loading could not be saved yet.
    if (drafts.size > 0) saveSoon();
    notify();
  };
  const storedDrafts = createStoredLoad({
    read: () => kv.getItem(STORAGE_KEY),
    onRead: (raw) => {
      mergeStored(parseStored(raw, "The drafts"));
      settle();
    },
    onUnreadable: settle,
    onGaveUp: notify,
  });
  const drafts = new Map<string, DraftEntry>();
  const listeners = new Set<() => void>();
  let saveTimer: ReturnType<typeof setTimeout> | null = null;

  const entryOf = (key: string): DraftEntry => drafts.get(key) ?? EMPTY;

  function save(): void {
    if (saveTimer !== null) clearTimeout(saveTimer);
    saveTimer = null;
    // Before the stored drafts were read, writing would replace them; reading them saves these.
    if (!storedDrafts.isRead()) return storedDrafts.retry();
    storage.write(drafts.keys());
    const kept = [...drafts]
      .filter(([key]) => storage.allows(key))
      .map(([key, { text, attachments, leaving }]) => {
        const unsent = [...leaving.values()];
        return isBorrowed(key)
          ? ([key, { text: "", attachments: [], leaving: unsent }] as const)
          : ([key, { text, attachments, leaving: unsent }] as const);
      })
      .filter(
        ([, { text, attachments, leaving }]) =>
          text !== "" || attachments.length > 0 || leaving.length > 0,
      )
      .slice(-MAX_DRAFTS);
    void kv.setItem(STORAGE_KEY, JSON.stringify(Object.fromEntries(kept))).catch(() => {
      // The drafts stay in memory, and the next change writes them all again.
    });
  }

  const saveSoon = () => {
    saveTimer ??= setTimeout(save, SAVE_DELAY_MS);
  };

  function write(key: string, next: DraftEntry): void {
    // Written last, kept longest.
    drafts.delete(key);
    drafts.set(key, next);
    saveSoon();
    notify();
  }

  function replaceText(key: string, replace: ReplaceText): void {
    const entry = entryOf(key);
    write(key, {
      ...entry,
      text: replace(entry.text),
      revision: entry.revision + 1,
      replacements: [...entry.replacements, replace].slice(-MAX_REPLACEMENTS),
    });
  }

  function setAttachments(
    key: string,
    update: (
      current: ReadonlyArray<DraftComposerAttachment>,
    ) => ReadonlyArray<DraftComposerAttachment>,
  ): void {
    const entry = entryOf(key);
    const attachments = update(entry.attachments);
    if (attachments !== entry.attachments) write(key, { ...entry, attachments });
  }

  /** Puts a draft back in front of what is typed now, as a failed send does. */
  function restore(key: string, draft: UnsentMessage): void {
    replaceText(
      key,
      (current) => mergeRestoredDraft([draft], { prompt: current, attachments: [] }).prompt,
    );
    setAttachments(
      key,
      (current) => mergeRestoredDraft([draft], { prompt: "", attachments: current }).attachments,
    );
  }

  function mergeStored(stored: unknown): void {
    const removed = removedBeforeRead.splice(0);
    const typed = [...drafts.keys()];
    if (isRecord(stored)) storage.wasRead(Object.keys(stored));
    for (const [key, value] of isRecord(stored) ? Object.entries(stored) : []) {
      if (!isRecord(value)) continue;
      if (removed.some((matches) => matches(key))) {
        // Nothing else may change after this, so storage has to follow by itself.
        saveSoon();
        continue;
      }
      const draft = restoreMessage(value.text, value.attachments);
      const leaving = (Array.isArray(value.leaving) ? value.leaving : [])
        .filter(isRecord)
        .map((message) => restoreMessage(message.prompt, message.attachments));
      // What had left the field goes in front of what was typed after it.
      const messages = [...leaving, draft];
      if (isBorrowed(key)) {
        // The field holds a queued message now, and ends empty. The draft waits for the next
        // launch, as a message that never went out does.
        const entry = entryOf(key);
        const aside = messages.map((message, index) => [`stored-${index}`, message] as const);
        write(key, { ...entry, leaving: new Map([...aside, ...entry.leaving]) });
        continue;
      }
      for (const message of messages.toReversed()) restore(key, message);
      const attachments = messages.flatMap((message) => message.attachments);
      if (attachments.length > 0) onRestored(key, attachments);
    }
    // Written after the stored ones, so kept longer than they are.
    for (const key of typed) write(key, entryOf(key));
  }

  /** False when the stored drafts could not be read; they join later if they can be. */
  const whenLoaded = () => storedDrafts.load();

  function remove(key: string): void {
    if (drafts.has(key)) write(key, { ...EMPTY, revision: entryOf(key).revision + 1 });
  }

  return {
    isLoaded: () => loaded,
    whenLoaded,
    /** The stored drafts stay unreadable: what is typed now ends with this launch. */
    isUnreadable: storedDrafts.hasGivenUp,
    /** It is not known yet whether this chat is a temporary one, so nothing new of it is stored. */
    isWithheld: (key: string): boolean => isTemporary(key) === null && !storage.allows(key),
    read: (key: string): ChatDraft => entryOf(key),
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /**
     * The field's text, typed on top of `revision`. When the core replaced the text since, the
     * same replacements run on what was typed: a send takes only what it sent.
     */
    push: (key: string, text: string, revision: number): void => {
      const entry = entryOf(key);
      const behind = entry.revision - revision;
      if (behind < 0 || behind > entry.replacements.length) return;
      if (behind === 0) {
        if (text !== entry.text) write(key, { ...entry, text });
        return;
      }
      const missed = entry.replacements.slice(-behind);
      const carried = missed.reduce((current, replace) => replace(current), text);
      if (carried === entry.text) return;
      // The field may push once more before it hears of this: the same replacements run again.
      write(key, {
        ...entry,
        text: carried,
        revision: entry.revision + 1,
        replacements: [...entry.replacements, (current: string) => current].slice(
          -MAX_REPLACEMENTS,
        ),
      });
    },
    replaceText,
    setAttachments,
    restore,
    /** Keeps a message that left the field in storage until `delivered`: an app killed before then gets it back as a draft. */
    leave: (key: string, messageId: string, message: UnsentMessage): void => {
      const entry = entryOf(key);
      write(key, { ...entry, leaving: new Map(entry.leaving).set(messageId, message) });
    },
    /** The message was handed over, or is back in the draft. */
    delivered: (key: string, messageId: string): void => {
      const entry = entryOf(key);
      if (!entry.leaving.has(messageId)) return;
      const leaving = new Map(entry.leaving);
      leaving.delete(messageId);
      write(key, { ...entry, leaving });
      // At once: a delivered message must not come back as a draft.
      save();
    },
    /** `isBorrowed` changed without the text changing. */
    saveSoon,
    /** Which chats may be stored may have changed. */
    recheckStorage: (): void => {
      if (storage.isOutdated()) saveSoon();
    },
    /** Removes every draft whose chat matches, also those that are stored and not read yet. */
    removeMatching: (matches: (key: string) => boolean): void => {
      if (!storedDrafts.isRead()) removedBeforeRead.push(matches);
      for (const key of [...drafts.keys()]) if (matches(key)) remove(key);
    },
    keys: (): ReadonlyArray<string> => [...drafts.keys()],
    /** Per chat: what its body must stay in memory for (`readUnsentThreadWork`). */
    unsentWork: () =>
      Object.fromEntries(
        [...drafts].map(([key, { text, attachments }]) => [
          key,
          {
            prompt: text,
            images: attachments.filter((attachment) => !isDraftComposerFileAttachment(attachment)),
            persistedAttachments: [],
            terminalContexts: [],
            fileReferences: attachments.filter(isDraftComposerFileAttachment),
            sourceControlContexts: [],
          },
        ]),
      ),
    start: (): (() => void) => {
      void whenLoaded();
      const stop = lifecycle.subscribe((event) => {
        if (event === "background") save();
        if (event === "foreground") storedDrafts.retry();
      });
      return () => {
        stop();
        if (saveTimer !== null) save();
        storedDrafts.stop();
      };
    },
  };
}

export type Drafts = ReturnType<typeof createDrafts>;
