import type { NoteScope, NotesApi, NotesSnapshot, ProjectId, WorktreeId } from "@ryco/contracts";

import { selectNotesDocument } from "./logic.ts";

/** Text typed here that the node has not confirmed yet. */
export interface NotesDraft {
  /** The project it belongs to (`projectNotesKey`): another project's drafts are never shown. */
  readonly projectKey: string;
  readonly projectId: ProjectId;
  readonly scope: NoteScope;
  readonly worktreeId: WorktreeId | null;
  readonly body: string;
  /** The node's revision the text was edited from. */
  readonly baseRevision: number;
  /**
   * Set once the text outlived the surface it was typed in. `conflict`: the
   * document changed elsewhere since, so only the person decides which text stays.
   */
  readonly recovery?: "pending" | "conflict";
}

/** A save awaiting its reply. */
export interface NotesDraftSave {
  /** The text it sent. */
  readonly body: string;
  /** The node's reply; null when it did not confirm the save. Never rejects. */
  readonly reply: Promise<NotesSnapshot | null>;
}

export interface ParkedNotesDraft {
  /** The document's key: `projectKey` plus `notesDocumentKey`. */
  readonly key: string;
  readonly draft: NotesDraft;
  /** The last save sent for it, possibly still in flight. */
  readonly save: NotesDraftSave | null;
}

/**
 * Unconfirmed notes of surfaces that closed, kept for the next surface that
 * shows the project. Memory only: hosted note bodies never reach persistent
 * browser storage, and {@link clearParkedNotesDrafts} ends them with the account.
 * One entry per document: the text left last wins.
 */
const parked = new Map<string, ParkedNotesDraft>();

export type ParkedNotesDraftsEvent = "parked" | "cleared";
const listeners = new Set<(event: ParkedNotesDraftsEvent) => void>();

function notify(event: ParkedNotesDraftsEvent): void {
  for (const listener of listeners) listener(event);
}

export function subscribeParkedNotesDrafts(
  listener: (event: ParkedNotesDraftsEvent) => void,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/**
 * Keeps a closing surface's draft until the node confirms exactly that text.
 * With an `api` it is sent once more; text typed during `inFlight` follows
 * that save, on the revision it lands as.
 */
export function parkNotesDraft(input: {
  readonly key: string;
  readonly draft: NotesDraft;
  readonly api: NotesApi | null;
  readonly inFlight: NotesDraftSave | null;
}): void {
  const { key, draft, api, inFlight } = input;
  const send = async (expectedRevision: number): Promise<NotesSnapshot | null> => {
    if (!api) return null;
    try {
      return await api.command({
        kind: "save",
        projectId: draft.projectId,
        scope: draft.scope,
        worktreeId: draft.worktreeId,
        body: draft.body,
        expectedRevision,
      });
    } catch {
      return null;
    }
  };
  const lastSave = (): Promise<NotesSnapshot | null> | null => {
    if (inFlight?.body === draft.body) return inFlight.reply;
    if (!api || draft.recovery === "conflict") return null;
    return inFlight
      ? inFlight.reply.then((reply) =>
          send(
            reply
              ? (selectNotesDocument(reply, draft.scope, draft.worktreeId)?.revision ?? 0)
              : draft.baseRevision,
          ),
        )
      : send(draft.baseRevision);
  };
  const reply = lastSave();
  const entry: ParkedNotesDraft = {
    key,
    draft,
    save: reply ? { body: draft.body, reply } : null,
  };
  parked.set(key, entry);
  void reply?.then((confirmed) => {
    if (confirmed && parked.get(key) === entry) parked.delete(key);
  });
  notify("parked");
}

/**
 * Hands a project's parked drafts to the surface showing it, which owns them
 * from then on. `accepts` leaves a document parked (it has newer text there).
 */
export function takeParkedNotesDrafts(
  projectKey: string,
  accepts: (key: string) => boolean,
): ReadonlyArray<ParkedNotesDraft> {
  const taken: ParkedNotesDraft[] = [];
  for (const entry of parked.values()) {
    if (entry.draft.projectKey !== projectKey || !accepts(entry.key)) continue;
    parked.delete(entry.key);
    taken.push({
      ...entry,
      draft: { ...entry.draft, recovery: entry.draft.recovery ?? "pending" },
    });
  }
  return taken;
}

/** The account ended: forgets every parked draft, and open surfaces drop theirs. */
export function clearParkedNotesDrafts(): void {
  parked.clear();
  notify("cleared");
}
