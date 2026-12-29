import type { AppLifecycleService, KVService } from "@ryco/client-runtime/platform";
import {
  noteWorktreeKey,
  notesDocumentKey,
  projectNotesKey,
  retainProjectNotes,
  selectNotesDocument,
  selectProjectNotesState,
  useNotesStore,
  type ProjectNotesSync,
} from "@ryco/client-runtime/state/notes";
import type {
  EnvironmentId,
  NoteScope,
  NotesApi,
  NotesDocument,
  NotesSnapshot,
  ProjectId,
  WorktreeId,
} from "@ryco/contracts";
import { NOTE_BODY_MAX_LENGTH } from "@ryco/contracts/notes";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { isTagged } from "effect/Predicate";

import { subscribeAll } from "../../bridge/source.ts";
import type { EnvironmentApis } from "../../connection/environmentApis.ts";
import { readNodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import { createStoredLoad, parseStored } from "../../persistence/storedLoad.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";

const STORAGE_KEY = "ryco.notes.unsaved.v1";
/** Typing pauses this long before the text goes to the machine. */
const SAVE_DELAY_MS = 700;
/** After a save nobody answered; then the next connection or foreground tries again. */
const LOST_REPLY_RETRY_DELAYS_MS = [2_000, 5_000, 15_000] as const;

export interface NoteAddress {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly scope: NoteScope;
  /** The checkout's worktree; null for the main checkout and for the project's own notes. */
  readonly worktreeId: WorktreeId | null;
}

interface Draft {
  readonly address: NoteAddress;
  readonly body: string;
  /** The machine's revision the text was written on. */
  readonly baseRevision: number;
  /** The machine has another text by now: only the person decides which one stays. */
  readonly other: { readonly body: string; readonly revision: number } | null;
  readonly saving: boolean;
  /** `lost`: nobody answered, it is sent again. `refused`: the machine said no. */
  readonly problem: "lost" | "refused" | null;
}

/** What a field shows of one document. */
export interface NoteReading {
  /** Null until the machine answered once: nothing is written over a text nobody saw. */
  readonly text: string | null;
  /** Rises when the text was replaced by anything but the field's own typing. */
  readonly textRevision: number;
  readonly draft: Pick<Draft, "other" | "saving" | "problem"> | null;
  readonly isTooLong: boolean;
}

export const noteAddress = (
  environmentId: EnvironmentId,
  projectId: ProjectId,
  scope: NoteScope,
  worktree: { readonly id: string; readonly origin: "main" | string } | null,
): NoteAddress => ({
  environmentId,
  projectId,
  scope,
  worktreeId:
    scope === "project" || worktree === null
      ? null
      : noteWorktreeKey({
          worktreeId: worktree.id,
          origin: worktree.origin === "main" ? "main" : null,
        }),
});

const keyOf = ({ environmentId, projectId, scope, worktreeId }: NoteAddress) =>
  `${projectNotesKey(environmentId, projectId)}|${notesDocumentKey(scope, worktreeId)}`;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function restoreDraft(value: unknown): Draft | null {
  if (!isRecord(value)) return null;
  const { environmentId, projectId, scope, worktreeId, body, baseRevision } = value;
  if (typeof environmentId !== "string" || typeof projectId !== "string") return null;
  if (typeof body !== "string" || typeof baseRevision !== "number") return null;
  if (scope !== "project" && scope !== "worktree") return null;
  return {
    address: {
      environmentId: environmentId as EnvironmentId,
      projectId: projectId as ProjectId,
      scope,
      worktreeId: typeof worktreeId === "string" ? (worktreeId as WorktreeId) : null,
    },
    body,
    baseRevision,
    other: null,
    saving: false,
    problem: null,
  };
}

/** The machine judged the save; any other failure may not have reached it. */
const isAnswer = (cause: unknown) =>
  isTagged(cause, "NotesError") || isTagged(cause, "AuthRpcError");
const isConflict = (cause: unknown) =>
  isTagged(cause, "NotesError") && (cause as { reason?: unknown }).reason === "conflict";

/**
 * A project's notes on this phone. What is typed is kept here at once, also in storage, and saved
 * by itself: shortly after typing stops, once the machine is back, or after the app was started
 * again. It leaves this phone's storage when the machine has it.
 *
 * A save never replaces a text the person did not see. When the notes changed elsewhere meanwhile,
 * both texts are kept until the person picks one.
 */
export function createProjectNotes(options: {
  readonly kv: KVService;
  readonly appLifecycle: AppLifecycleService;
  readonly apis: EnvironmentApis;
  readonly environments: {
    readonly read: () => ReadonlyArray<InboxEnvironment>;
    readonly subscribe: (listener: () => void) => () => void;
  };
}) {
  const { kv, apis, environments } = options;
  const drafts = new Map<string, Draft>();
  /** The last answer of each project's machine, so that opening notes again shows them at once. */
  const answers = new Map<string, { environmentId: EnvironmentId; snapshot: NotesSnapshot }>();
  /** By document: how often its text was replaced, and the machine's revision each time. */
  const replaced = new Map<string, { revision: number; bases: ReadonlyArray<number> }>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const lostReplies = new Map<string, number>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  const stopTimer = (key: string) => {
    const timer = timers.get(key);
    if (timer !== undefined) clearTimeout(timer);
    timers.delete(key);
  };

  // ---- Storage -------------------------------------------------------------------------------

  let writing: Promise<void> = Promise.resolve();
  function store(): Promise<void> {
    const write = async () => {
      if (!stored.isRead()) return;
      const kept = [...drafts.values()].map(({ address, body, baseRevision }) => ({
        ...address,
        body,
        baseRevision,
      }));
      if (kept.length === 0) await kv.removeItem(STORAGE_KEY);
      else await kv.setItem(STORAGE_KEY, JSON.stringify(kept));
    };
    writing = writing.then(write, write);
    writing.catch((error: unknown) => console.warn("Unsaved notes could not be stored.", error));
    return writing;
  }
  /** Machines forgotten before their drafts were read. */
  const forgotten = new Set<EnvironmentId>();
  const stored = createStoredLoad<ReadonlyArray<Draft>>({
    read: async () => {
      const parsed = parseStored(await kv.getItem(STORAGE_KEY), "The unsaved notes");
      return Array.isArray(parsed)
        ? parsed.flatMap((value) => {
            const draft = restoreDraft(value);
            return draft === null ? [] : [draft];
          })
        : [];
    },
    onRead: (read) => {
      for (const draft of read) {
        const key = keyOf(draft.address);
        if (drafts.has(key) || forgotten.has(draft.address.environmentId)) continue;
        drafts.set(key, draft);
        textReplaced(key, draft.baseRevision);
      }
      if (drafts.size > 0 || read.length > 0) void store();
      changed();
      follow();
      saveAll();
    },
  });

  // ---- Documents -----------------------------------------------------------------------------

  const documentOf = (address: NoteAddress): NotesDocument | null | undefined => {
    const answer = answers.get(projectNotesKey(address.environmentId, address.projectId));
    return answer && selectNotesDocument(answer.snapshot, address.scope, address.worktreeId);
  };
  function textReplaced(key: string, base: number): void {
    const last = replaced.get(key) ?? { revision: 0, bases: [0] };
    replaced.set(key, { revision: last.revision + 1, bases: [...last.bases, base] });
  }
  const putDraft = (key: string, draft: Draft | null) => {
    if (draft === null) drafts.delete(key);
    else drafts.set(key, draft);
  };

  /** Takes over a machine's answer. `own` is the document this phone just saved. */
  function apply(address: NoteAddress, snapshot: NotesSnapshot, own: string | null): void {
    const projectKey = projectNotesKey(address.environmentId, address.projectId);
    const before = answers.get(projectKey)?.snapshot ?? null;
    if (before === snapshot) return;
    answers.set(projectKey, { environmentId: address.environmentId, snapshot });
    // Every document whose text this phone shows from the machine, and that reads otherwise now.
    const documents = [...(before?.documents ?? []), ...snapshot.documents];
    const keys = new Map<string, NoteAddress>([
      [`${projectKey}|project`, { ...address, scope: "project", worktreeId: null }],
      ...documents.map(({ scope, worktreeId }): [string, NoteAddress] => {
        const each = { ...address, scope, worktreeId };
        return [keyOf(each), each];
      }),
    ]);
    for (const [key, each] of keys) {
      if (drafts.has(key) || key === own) continue;
      const was = selectNotesDocument(before, each.scope, each.worktreeId);
      const is = selectNotesDocument(snapshot, each.scope, each.worktreeId);
      if (before === null || (was?.body ?? "") !== (is?.body ?? "")) {
        textReplaced(key, is?.revision ?? 0);
      }
    }
  }

  // ---- Machines ------------------------------------------------------------------------------

  /** The machine's notes when it takes a save now. */
  function writable(environmentId: EnvironmentId): NotesApi | null {
    const machine = environments.read().find((entry) => entry.environmentId === environmentId);
    if (machine?.connectionState !== "connected" || !machine.mutationReady) return null;
    const capability = readNodeMethodCapability(
      apis.readConnection(environmentId),
      environmentId,
      WS_METHODS.notesCommand,
    );
    return capability.allowed ? (apis.read(environmentId)?.notes ?? null) : null;
  }

  async function save(key: string): Promise<void> {
    stopTimer(key);
    const draft = drafts.get(key);
    if (!draft || draft.saving || draft.other !== null) return;
    if (draft.body.length > NOTE_BODY_MAX_LENGTH) return;
    const { address } = draft;
    const api = writable(address.environmentId);
    // It goes out once the machine is back.
    if (api === null) return;
    const sent = draft.body;
    drafts.set(key, { ...draft, saving: true, problem: null });
    changed();
    const { environmentId: _, ...document } = address;
    /** The draft as it is now; undefined when it was discarded or its machine forgotten. */
    const current = () => {
      const now = drafts.get(key);
      return now?.saving === true ? now : undefined;
    };
    let isLeft = false;
    try {
      const snapshot = await api.command({
        kind: "save",
        ...document,
        body: sent,
        expectedRevision: draft.baseRevision,
      });
      const now = current();
      if (now === undefined) return;
      lostReplies.delete(key);
      const saved = selectNotesDocument(snapshot, address.scope, address.worktreeId);
      isLeft = now.body !== sent;
      putDraft(key, isLeft ? { ...now, saving: false, baseRevision: saved?.revision ?? 0 } : null);
      publish(address, snapshot, key);
    } catch (cause) {
      const now = current();
      if (now === undefined) return;
      if (isConflict(cause)) {
        const fresh = await api.list({ projectId: address.projectId }).catch(() => null);
        const latest = current();
        if (latest === undefined) return;
        if (fresh === null) lost(key, latest);
        else {
          const remote = selectNotesDocument(fresh, address.scope, address.worktreeId);
          const other = { body: remote?.body ?? "", revision: remote?.revision ?? 0 };
          isLeft = settle(key, latest, other, sent);
          publish(address, fresh, key);
        }
      } else if (isAnswer(cause)) {
        drafts.set(key, { ...now, saving: false, problem: "refused" });
      } else {
        lost(key, now);
      }
    }
    void store();
    changed();
    if (isLeft) schedule(key, SAVE_DELAY_MS);
  }

  /** The machine has a newer text. True when this phone's can go over it without a question. */
  function settle(
    key: string,
    draft: Draft,
    other: { readonly body: string; readonly revision: number },
    /** The text of a save whose answer may have been lost. */
    sent: string | null,
  ): boolean {
    const plain = { ...draft, saving: false, problem: null };
    if (other.body === draft.body) {
      putDraft(key, null);
      return false;
    }
    if (other.body === sent) {
      drafts.set(key, { ...plain, baseRevision: other.revision });
      return true;
    }
    drafts.set(key, { ...plain, other });
    return false;
  }

  function lost(key: string, draft: Draft): void {
    drafts.set(key, { ...draft, saving: false, problem: "lost" });
    const count = lostReplies.get(key) ?? 0;
    lostReplies.set(key, count + 1);
    const delay = LOST_REPLY_RETRY_DELAYS_MS[count];
    if (delay !== undefined) schedule(key, delay);
  }

  function schedule(key: string, delay: number): void {
    stopTimer(key);
    timers.set(
      key,
      setTimeout(() => void save(key), delay),
    );
  }

  const saveAll = () => {
    for (const [key, draft] of drafts) if (draft.problem !== "refused") void save(key);
  };

  /** An answer for the shared store as well, which discards a read still on its way. */
  function publish(address: NoteAddress, snapshot: NotesSnapshot, own: string | null): void {
    apply(address, snapshot, own);
    open
      .get(projectNotesKey(address.environmentId, address.projectId))
      ?.sync?.applySnapshot(snapshot);
  }

  // ---- Open projects -------------------------------------------------------------------------

  interface Open {
    readonly address: NoteAddress;
    screens: number;
    api: NotesApi | null;
    sync: ProjectNotesSync | null;
  }
  const open = new Map<string, Open>();

  function bind(project: Open): void {
    const { environmentId, projectId } = project.address;
    const machine = environments.read().find((entry) => entry.environmentId === environmentId);
    const isOnline =
      machine?.connectionState === "connected" || machine?.connectionState === "read-only";
    const api = isOnline ? (apis.read(environmentId)?.notes ?? null) : null;
    if (api === project.api) return;
    const last = project.sync;
    project.api = api;
    project.sync = api === null ? null : retainProjectNotes(api, environmentId, projectId);
    last?.release();
  }

  const onNotes = () => {
    for (const [key, { address }] of open) {
      const { snapshot } = selectProjectNotesState(useNotesStore.getState(), key);
      if (snapshot === null || answers.get(key)?.snapshot === snapshot) continue;
      apply(address, snapshot, null);
      // Written here on an older text than the machine has now.
      for (const [draftKey, draft] of drafts) {
        if (projectNotesKey(draft.address.environmentId, draft.address.projectId) !== key) continue;
        const remote = documentOf(draft.address);
        const other = { body: remote?.body ?? "", revision: remote?.revision ?? 0 };
        if (draft.saving || other.revision <= draft.baseRevision) continue;
        settle(draftKey, draft, other, null);
        void store();
      }
    }
    changed();
  };

  let wasReady = new Set<EnvironmentId>();
  const onMachines = () => {
    for (const project of open.values()) bind(project);
    const ready = new Set<EnvironmentId>();
    for (const { address } of drafts.values()) {
      if (writable(address.environmentId) !== null) ready.add(address.environmentId);
    }
    for (const [key, { address }] of drafts) {
      const { environmentId } = address;
      if (ready.has(environmentId) && !wasReady.has(environmentId)) void save(key);
    }
    wasReady = ready;
    changed();
  };

  /** Machines are only followed while something is open or waits to be saved. */
  let stopFollowing: (() => void) | null = null;
  function follow(): void {
    const isNeeded = open.size > 0 || drafts.size > 0;
    if (isNeeded && stopFollowing === null) {
      stopFollowing = subscribeAll([environments.subscribe], onMachines);
    } else if (!isNeeded && stopFollowing !== null) {
      stopFollowing();
      stopFollowing = null;
      wasReady = new Set();
    }
  }
  listeners.add(follow);

  return {
    /** Reads the project's notes now and keeps them current until the returned release. */
    open: (environmentId: EnvironmentId, projectId: ProjectId): (() => void) => {
      const key = projectNotesKey(environmentId, projectId);
      let project = open.get(key);
      if (project === undefined) {
        const address = { environmentId, projectId, scope: "project", worktreeId: null } as const;
        project = { address, screens: 0, api: null, sync: null };
        open.set(key, project);
      }
      const held = project;
      held.screens += 1;
      follow();
      bind(held);
      let isReleased = false;
      return () => {
        if (isReleased) return;
        isReleased = true;
        held.screens -= 1;
        if (held.screens > 0) return;
        open.delete(key);
        held.sync?.release();
        follow();
      };
    },
    read: (address: NoteAddress): NoteReading => {
      const key = keyOf(address);
      const draft = drafts.get(key) ?? null;
      const document = documentOf(address);
      const text = draft?.body ?? (document === undefined ? null : (document?.body ?? ""));
      return {
        text,
        textRevision: replaced.get(key)?.revision ?? 0,
        draft,
        isTooLong: draft !== null && draft.body.length > NOTE_BODY_MAX_LENGTH,
      };
    },
    /** The last read did not work; null while one may still come. */
    readFailed: (environmentId: EnvironmentId, projectId: ProjectId): boolean =>
      selectProjectNotesState(useNotesStore.getState(), projectNotesKey(environmentId, projectId))
        .status === "error",
    /** Reads the notes and sends what waits again, also what the machine refused. */
    refresh: async (environmentId: EnvironmentId, projectId: ProjectId): Promise<void> => {
      const projectKey = projectNotesKey(environmentId, projectId);
      for (const [key, { address }] of drafts) {
        if (projectNotesKey(address.environmentId, address.projectId) === projectKey)
          void save(key);
      }
      await open.get(projectKey)?.sync?.refresh();
    },
    /**
     * What was typed on the text of `textRevision`. Resolves once it is in storage, so that
     * nothing is lost when the app ends next.
     */
    write: async (address: NoteAddress, text: string, textRevision: number): Promise<void> => {
      const key = keyOf(address);
      const draft = drafts.get(key);
      const document = documentOf(address);
      if (draft === undefined && document === undefined) return;
      // Without the machine's answer nobody knows, not even about an empty text.
      const isMachines = document !== undefined && text === (document?.body ?? "");
      if (draft === undefined) {
        if (isMachines) return;
        const { bases = [] } = replaced.get(key) ?? {};
        const isOld = textRevision < (replaced.get(key)?.revision ?? 0);
        // Typed while a newer text arrived: the save finds that out and asks.
        const baseRevision = (isOld ? bases[textRevision] : undefined) ?? document?.revision ?? 0;
        // The field may show the newer text by now, and has to go back to what was typed.
        if (isOld) textReplaced(key, baseRevision);
        drafts.set(key, {
          address,
          body: text,
          baseRevision,
          other: null,
          saving: false,
          problem: null,
        });
      } else if (draft.body === text) {
        return;
      } else if (draft.other?.body === text || (isMachines && !draft.saving)) {
        // Typed back to what the machine has: nothing is left to save or to decide.
        drafts.delete(key);
      } else {
        drafts.set(key, { ...draft, body: text, problem: null });
      }
      if (drafts.has(key)) schedule(key, SAVE_DELAY_MS);
      changed();
      await store();
    },
    /** Of two texts, this phone's goes over the machine's. */
    keepMine: async (address: NoteAddress): Promise<void> => {
      const key = keyOf(address);
      const draft = drafts.get(key);
      if (draft === undefined) return;
      const baseRevision = draft.other?.revision ?? draft.baseRevision;
      drafts.set(key, { ...draft, other: null, problem: null, baseRevision });
      changed();
      await save(key);
    },
    /** Drops what this phone has and shows the machine's text. */
    discardMine: async (address: NoteAddress): Promise<void> => {
      const key = keyOf(address);
      if (!drafts.delete(key)) return;
      stopTimer(key);
      lostReplies.delete(key);
      textReplaced(key, documentOf(address)?.revision ?? 0);
      changed();
      await store();
    },
    subscribe: (listener: () => void): (() => void) => {
      // Its own entry: one function may listen twice.
      const entry = () => listener();
      listeners.add(entry);
      return () => void listeners.delete(entry);
    },
    /** The machine was removed from this phone, and with it what was written for it. */
    forgetEnvironment: (environmentId: EnvironmentId): void => {
      if (!stored.isRead()) forgotten.add(environmentId);
      for (const [key, { address }] of drafts) {
        if (address.environmentId !== environmentId) continue;
        stopTimer(key);
        drafts.delete(key);
      }
      for (const [key, answer] of answers) {
        if (answer.environmentId === environmentId) answers.delete(key);
      }
      void store();
      changed();
    },
    start: (): (() => void) => {
      void stored.load();
      const stops = [
        useNotesStore.subscribe(onNotes),
        options.appLifecycle.subscribe((event) => {
          if (event !== "foreground") return;
          stored.retry();
          lostReplies.clear();
          saveAll();
          for (const { sync } of open.values()) void sync?.refresh();
        }),
      ];
      return () => {
        for (const stop of stops) stop();
        stored.stop();
        for (const key of [...timers.keys()]) stopTimer(key);
        stopFollowing?.();
        stopFollowing = null;
      };
    },
  };
}

export type ProjectNotes = ReturnType<typeof createProjectNotes>;
