import type {
  ApprovalRedirectedTurns,
  ApprovalSightings,
} from "@ryco/client-runtime/state/composer";
import type {
  FollowUpQueueEdit,
  QueuedMessageSteerAttempt,
} from "@ryco/client-runtime/state/message-queue";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import type { ModelSelection, ScopedThreadRef } from "@ryco/contracts";

import type { PendingStop } from "../thread/model/optimisticThreadActionsModel.ts";

export type UsageLimitAction = "handoff" | "resume" | "configure" | "snooze";

/** A picked file the app is still copying. Without a reference there is nothing to send yet. */
export interface ArrivingAttachment {
  readonly id: string;
  readonly kind: "image" | "file";
  readonly name: string;
}

/** What one chat's composer holds beside its draft. In memory: it describes work in progress. */
export interface ChatSession {
  /** A model picked here that the machine does not store on the chat yet. */
  readonly stagedModel: ModelSelection | null;
  /** The last thing that did not work, in words for the person. */
  readonly error: string | null;
  /** Known from the moment they are picked, so no send can go out without them. */
  readonly arriving: ReadonlyArray<ArrivingAttachment>;
  /** Plain sends on their way behind their bubbles; the field is free meanwhile. */
  readonly dispatching: number;
  /** A send whose answer decides whether the text stays (queue, steer, edit, goal). What is typed meanwhile stays. */
  readonly sending: boolean;
  /** A change of model or access on its way. */
  readonly changingPolicy: boolean;
  readonly queueEdit: FollowUpQueueEdit | null;
  readonly savingQueueEdit: FollowUpQueueEdit | null;
  /** Steers of messages this phone queued, by message id. */
  readonly steers: ReadonlyMap<string, QueuedMessageSteerAttempt>;
  readonly pendingStop: PendingStop | null;
  readonly sightings: ApprovalSightings;
  readonly redirectedTurns: ApprovalRedirectedTurns;
  readonly usageLimitAction: UsageLimitAction | null;
  readonly usageLimitError: { readonly limitId: string; readonly message: string } | null;
}

const IDLE: ChatSession = {
  stagedModel: null,
  error: null,
  arriving: [],
  dispatching: 0,
  sending: false,
  changingPolicy: false,
  queueEdit: null,
  savingQueueEdit: null,
  steers: new Map(),
  pendingStop: null,
  sightings: new Map(),
  redirectedTurns: new Map(),
  usageLimitAction: null,
  usageLimitError: null,
};

export function createSessions() {
  const sessions = new Map<
    string,
    { readonly ref: ScopedThreadRef; readonly session: ChatSession }
  >();
  const listeners = new Set<() => void>();
  const notify = () => {
    for (const listener of listeners) listener();
  };
  const read = (key: string): ChatSession => sessions.get(key)?.session ?? IDLE;

  function update(
    ref: ScopedThreadRef,
    patch: Partial<ChatSession> | ((session: ChatSession) => Partial<ChatSession>),
  ): void {
    const key = scopedThreadKey(ref);
    const current = read(key);
    const changes = typeof patch === "function" ? patch(current) : patch;
    const names = Object.keys(changes) as Array<keyof ChatSession>;
    if (names.every((name) => Object.is(current[name], changes[name]))) return;
    sessions.set(key, { ref, session: { ...current, ...changes } });
    notify();
  }

  return {
    read,
    update,
    refs: (): ReadonlyArray<ScopedThreadRef> => [...sessions.values()].map(({ ref }) => ref),
    /** Runs `work` with one of the busy marks set. */
    busy: async <T>(
      ref: ScopedThreadRef,
      mark: "sending" | "changingPolicy",
      work: () => Promise<T>,
    ): Promise<T> => {
      update(ref, { [mark]: true });
      try {
        return await work();
      } finally {
        update(ref, { [mark]: false });
      }
    },
    remove: (key: string): void => {
      if (sessions.delete(key)) notify();
    },
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type Sessions = ReturnType<typeof createSessions>;
