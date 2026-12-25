import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import type { Project, Thread } from "@ryco/client-runtime/state/threads";
import type {
  AgentTokenMode,
  ModelSelection,
  ProviderInteractionMode,
  RuntimeMode,
  ScopedThreadRef,
} from "@ryco/contracts";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";

import type { ComposerBlock } from "./model/composerGate.ts";
import type { DraftComposerAttachment } from "./model/draftAttachments.ts";

/** Stands for the machine in the address of a chat that is not on one yet. */
export const UNSTARTED_ENVIRONMENT_ID = EnvironmentId.make("new-task");

export const unstartedChatRef = (threadId: string): ScopedThreadRef =>
  scopeThreadRef(UNSTARTED_ENVIRONMENT_ID, ThreadId.make(threadId));

export const isUnstartedRef = ({ environmentId }: Pick<ScopedThreadRef, "environmentId">) =>
  environmentId === UNSTARTED_ENVIRONMENT_ID;

/** What the composer shows of a chat nobody started yet. */
export interface UnstartedChatView {
  /** The machine it will start on; null until one is chosen. */
  readonly environmentId: EnvironmentId | null;
  /** The chat as its first message would create it. */
  readonly thread: Thread;
  readonly project: Project | undefined;
  readonly placeholder: string;
  /** What is still missing before it can start. */
  readonly block: ComposerBlock | null;
  /** It waits on this phone for its machine when sent now. */
  readonly queueing: boolean;
  readonly note: string | null;
  /** It was sent: nothing about it changes any more. */
  readonly started: boolean;
}

export interface UnstartedChat {
  readonly read: () => UnstartedChatView;
  /** The model and access controls, which no machine stores yet. */
  readonly change: (settings: {
    readonly modelSelection?: ModelSelection;
    readonly runtimeMode?: RuntimeMode;
    readonly interactionMode?: ProviderInteractionMode;
    readonly tokenMode?: AgentTokenMode;
  }) => void;
  /** Starts it with this first message, or keeps it for its machine. Throws, or rejects, when it cannot. */
  readonly start: (message: {
    readonly text: string;
    readonly attachments: ReadonlyArray<DraftComposerAttachment>;
  }) => void | Promise<void>;
}

/**
 * The chats that are written before they exist: the New Task screen puts one here, and the
 * composer treats its address like any chat's, with the settings kept here instead of on a
 * machine.
 */
export function createUnstartedChats() {
  const chats = new Map<string, UnstartedChat>();
  const listeners = new Set<() => void>();
  const changed = () => {
    for (const listener of [...listeners]) listener();
  };
  return {
    get: (key: string): UnstartedChat | undefined => chats.get(key),
    open: (ref: ScopedThreadRef, chat: UnstartedChat): (() => void) => {
      const key = scopedThreadKey(ref);
      chats.set(key, chat);
      changed();
      return () => {
        if (chats.get(key) !== chat) return;
        chats.delete(key);
        changed();
      };
    },
    /** What a chat's `read` answers changed. */
    changed,
    subscribe: (listener: () => void): (() => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
