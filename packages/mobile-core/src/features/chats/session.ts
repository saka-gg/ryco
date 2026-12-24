import { createEnvironmentApiLookup } from "@ryco/client-runtime/connection";
import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  createSidebarUndoHistory,
  createSidebarUndoLocalContextReader,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  selectThreadLiveDetailLoaded,
  useStore,
  type SidebarUndoNotice,
} from "@ryco/client-runtime/state/threads";
import { applyThreadPin } from "@ryco/client-runtime/state/threads/threadPins";
import { CommandId, EnvironmentId } from "@ryco/contracts/base-schemas";

import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { ChatsFilter } from "./model/chatsListModel.ts";
import { chatsShelfStartsOpen } from "./model/chatsListModel.ts";
import {
  chatsListKey,
  createChatsState,
  reduceChatsState,
  type ChatsAction,
  type ChatsState,
} from "./model/chatsState.ts";
import { createHomeThreadPrefetch } from "./model/homeThreadPrefetchModel.ts";
import { MOBILE_SETTLED_PAGE_SIZE } from "./model/inboxListModel.ts";
import type { InboxThreadRow } from "./model/inboxModel.ts";
import type { InboxRowCommand } from "./model/inboxRowCommand.ts";
import { createSnoozeWokeSeenStore } from "./model/snoozeWokeSeen.ts";
import { createDeviceThreadPinStore } from "./model/threadPinStore.ts";
import {
  mayDispatchThreadCommands,
  readThreadUndoContext,
  undoFailureAlert,
} from "./model/undoContext.ts";

/** The host installs it (`host/polyfills/crypto.ts`); this package compiles without DOM types. */
declare const crypto: { readonly randomUUID: () => string };

export const newCommandId = () => CommandId.make(crypto.randomUUID());

export type ChatsShelf = "snoozed" | "settled" | "hidden";

/** What the tab shows and how far it is unfolded. */
export interface ChatsView {
  readonly chats: ChatsState;
  readonly openShelves: ReadonlySet<ChatsShelf>;
  readonly openHosts: ReadonlySet<string>;
  readonly settledVisibleCount: number;
}

/** A fresh list: its shelves start as its chip wants (Done open). */
function openView(chats: ChatsState): ChatsView {
  return {
    chats,
    openShelves: new Set(chatsShelfStartsOpen(chats.filter).settled ? ["settled"] : []),
    openHosts: new Set(),
    settledVisibleCount: MOBILE_SETTLED_PAGE_SIZE,
  };
}

function toggled<Value>(values: ReadonlySet<Value>, value: Value): ReadonlySet<Value> {
  const next = new Set(values);
  if (!next.delete(value)) next.add(value);
  return next;
}

/** A value with listeners. */
function createCell<Value>(initial: Value) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    read: () => value,
    write: (next: Value) => {
      if (Object.is(next, value)) return;
      value = next;
      for (const listener of [...listeners]) listener();
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface AlertCopy {
  readonly title: string;
  readonly message: string;
}

/** What the Chats tab and the archive share, one per core. */
export function createChatsSession(core: PhoneCore) {
  const { catalog, driver } = core.registry;
  const { supervisor } = driver;
  const { preferences } = core;
  const view = createCell(openView(createChatsState()));
  // In front until the host says otherwise.
  const focused = createCell(true);
  const pins = createDeviceThreadPinStore(core.platform.kv);
  const wokeSeen = createSnoozeWokeSeenStore(core.platform.kv);
  const notices = createCell<readonly SidebarUndoNotice[]>([]);
  const apis = createEnvironmentApiLookup({
    canReadConnections: () => true,
    readClient: (environmentId) => supervisor.read(environmentId)?.client ?? null,
  });

  const readLocalContext = createSidebarUndoLocalContextReader({
    getState: () => useStore.getState(),
    subscribe: (listener) => useStore.subscribe(listener),
    selectThread: selectSidebarThreadSummaryByRef,
    selectProject: selectProjectByRef,
  });
  let undoFailure: AlertCopy | null = null;
  const history = createSidebarUndoHistory({
    readContext: (target) => {
      const connection = supervisor.read(target.environmentId);
      return readThreadUndoContext(target, {
        connection,
        api: apis.read(target.environmentId),
        readLocalContext,
        mayDispatch: () =>
          mayDispatchThreadCommands(
            connection,
            target.environmentId,
            () => catalog.getRuntime(target.environmentId).role,
          ),
        supported:
          readEnvironmentServerConfig(target.environmentId)?.environment.capabilities
            .threadSidebarUndo === true,
      });
    },
    readLocalContext,
    newCommandId,
    changed: notices.write,
    failed: (error) => {
      undoFailure = undoFailureAlert(error);
    },
  });

  const prefetch = createHomeThreadPrefetch({
    retain: (ref) =>
      supervisor.retainThreadDetailSubscription(ref.environmentId, ref.threadId, {
        speculative: true,
      }),
    isDetailLoaded: (ref) => selectThreadLiveDetailLoaded(useStore.getState(), ref),
    // Only a machine that is live already: a prefetch never asks for a connection.
    canRetain: (ref) => readEnvironmentMutationReady(ref.environmentId),
    keyOf: scopedThreadKey,
  });

  const change = (action: ChatsAction) => {
    const before = view.read();
    const chats = reduceChatsState(before.chats, action);
    if (chatsListKey(chats) !== chatsListKey(before.chats)) view.write(openView(chats));
  };

  // The chip is a preference: chosen here, it shows and is saved; saved earlier, it shows once
  // the preferences have loaded.
  const showChosenFilter = () =>
    change({
      type: "select-filter",
      filter: preferences.getPreferencesSnapshot().chatsFilter ?? "all",
    });
  showChosenFilter();
  preferences.subscribePreferences(showChosenFilter);

  return {
    core,
    view,
    focused,
    pins,
    wokeSeen,
    notices,
    prefetch,
    readApi: apis.read,
    selectFilter: (filter: ChatsFilter) => preferences.updatePreferences({ chatsFilter: filter }),
    selectMachine: (machineId: string | null) =>
      change({
        type: "set-node-scope",
        environmentId: machineId === null ? null : EnvironmentId.make(machineId),
      }),
    selectProject: (projectKey: string | null) => change({ type: "set-project-scope", projectKey }),
    clearFilters: () => {
      change({ type: "clear-filters" });
      preferences.updatePreferences({ chatsFilter: "all" });
    },
    toggleShelf: (shelf: ChatsShelf) => {
      const current = view.read();
      view.write({ ...current, openShelves: toggled(current.openShelves, shelf) });
    },
    toggleHost: (hostId: string) => {
      const current = view.read();
      view.write({ ...current, openHosts: toggled(current.openHosts, hostId) });
    },
    showMore: () => {
      const current = view.read();
      view.write({
        ...current,
        settledVisibleCount: current.settledVisibleCount + MOBILE_SETTLED_PAGE_SIZE,
      });
    },
    /** Sends one thread command through the shared Undo history; the alert when it fails. */
    send: async (
      row: Pick<InboxThreadRow, "environmentId" | "threadId">,
      request: InboxRowCommand,
    ): Promise<AlertCopy | null> => {
      try {
        await history.dispatch(scopeThreadRef(row.environmentId, row.threadId), request.command);
        return null;
      } catch (error) {
        return {
          title: request.failureTitle,
          message: error instanceof Error ? error.message : "The request failed.",
        };
      }
    },
    /** Whether that changed anything. */
    setPinned: (row: InboxThreadRow, pinned: boolean): boolean => {
      if (pins.isPinned(row.key) === pinned) return false;
      const target = scopeThreadRef(row.environmentId, row.threadId);
      applyThreadPin({ target, threadKey: row.key, pinned }, pins, history);
      return true;
    },
    undo: async (noticeId: number): Promise<AlertCopy | null> => {
      await history.undo(noticeId);
      const failure = undoFailure;
      undoFailure = null;
      return failure;
    },
    dismissUndo: history.dismiss,
  };
}

export type ChatsSession = ReturnType<typeof createChatsSession>;
