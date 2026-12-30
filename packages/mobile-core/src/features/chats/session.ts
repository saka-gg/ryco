import { createEnvironmentApiLookup } from "@ryco/client-runtime/connection";
import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  createSidebarUndoHistory,
  createSidebarUndoLocalContextReader,
  selectProjectByRef,
  selectSidebarThreadSummaryByRef,
  selectThreadLiveDetailLoaded,
  undoNoticesWhileSharing,
  useStore,
  type SidebarUndoNotice,
} from "@ryco/client-runtime/state/threads";
import {
  dispatchSidebarUndoBatch,
  type SidebarBatchCommand,
} from "@ryco/client-runtime/state/threads/sidebarUndoBatch";
import { applyThreadPin } from "@ryco/client-runtime/state/threads/threadPins";
import { CommandId, EnvironmentId } from "@ryco/contracts/base-schemas";
import type { ScopedThreadRef } from "@ryco/contracts";

import { createCell } from "../../bridge/source.ts";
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
import {
  groupChoice,
  isFoundGroupId,
  isGroupOpen,
  withGroupChoice,
  type HomeGroup,
  type HomeGroupChoice,
} from "./model/homeGroupModel.ts";
import type { HomeChat } from "./model/homeListModel.ts";
import { epochOf, untilLabel, type HomeTexts } from "./model/homeWords.ts";
import { createHomeThreadPrefetch } from "./model/homeThreadPrefetchModel.ts";
import { MOBILE_SETTLED_PAGE_SIZE } from "./model/inboxListModel.ts";
import type { InboxThreadRow } from "./model/inboxModel.ts";
import type { InboxRowCommand } from "./model/inboxRowCommand.ts";
import { mayDispatchThreadCommands, readThreadUndoContext } from "./model/undoContext.ts";
import { createThreadSessionActions } from "../thread/model/sessionActions.ts";
import { homeTexts } from "./texts.ts";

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

const DONE_WORD = {
  archive: "undo.archived",
  settle: "undo.settled",
  snooze: "undo.snoozed",
  hide: "undo.hidden",
  unpin: "undo.unpinned",
} as const satisfies Record<SidebarUndoNotice["action"], string>;

const FAILURE_TITLE = {
  "thread.archive": "failure.archive",
  "thread.unarchive": "failure.restore",
  "thread.snooze": "failure.snooze",
  "thread.unsnooze": "failure.snooze",
} as const;

/** What failed, by the command that did. */
const failureTitle = (type: InboxRowCommand["command"]["type"], t: HomeTexts) =>
  t(
    Object.hasOwn(FAILURE_TITLE, type)
      ? FAILURE_TITLE[type as keyof typeof FAILURE_TITLE]
      : "failure.update",
  );

/** The words for what is done to several chats of a group at once. */
const TOGETHER = {
  "thread.settle": { done: "group.settled", failed: "group.settleFailed" },
  "thread.archive": { done: "group.archived", failed: "group.archiveFailed" },
} as const satisfies Partial<Record<SidebarBatchCommand["type"], unknown>>;

export interface AlertCopy {
  readonly title: string;
  readonly message: string;
}

/** What the Chats tab and the archive share, one per core. */
export function createChatsSession(core: PhoneCore) {
  const { catalog, driver } = core.registry;
  const { supervisor } = driver;
  const { preferences } = core;
  const { sharingMode } = core.settings;
  const view = createCell(openView(createChatsState()));
  /**
   * The work groups opened or closed here, by the id of their row. They outlive a change of the
   * chip or the machine, and are not saved.
   */
  const groupChoices = createCell<ReadonlyMap<string, HomeGroupChoice>>(new Map());
  let searchedFor: string | null = null;
  const { renameWorkGroup } = createThreadSessionActions({
    newCommandId,
    newId: () => crypto.randomUUID(),
  });
  // In front until the host says otherwise.
  const focused = createCell(true);
  const { threadPins: pins, wokeSeen } = core;
  const notices = createCell<readonly SidebarUndoNotice[]>([]);
  /** How often the list was pulled down for which the machines are still asked. */
  const checking = createCell(0);
  /** Waiting chats. A conversation that is no longer followed may hold what was asked before. */
  const waits = new Set<string>();
  /** Until when each chat was last snoozed here, for the notice that says so. */
  const snoozedUntil = new Map<string, string>();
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
  const readContext = (target: ScopedThreadRef) => {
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
  };
  const history = createSidebarUndoHistory({
    readContext,
    readLocalContext,
    newCommandId,
    changed: notices.write,
    failed: (error) => {
      const t = homeTexts.read();
      undoFailure = {
        title: t("failure.undo"),
        message: error instanceof Error ? error.message : t("failure.undoRequest"),
      };
    },
  });

  const prefetch = createHomeThreadPrefetch({
    retain: (ref) =>
      supervisor.retainThreadDetailSubscription(ref.environmentId, ref.threadId, {
        speculative: true,
      }),
    isDetailLoaded: (ref) =>
      !waits.has(scopedThreadKey(ref)) && selectThreadLiveDetailLoaded(useStore.getState(), ref),
    // Only a machine that is live already: a prefetch never asks for a connection.
    canRetain: (ref) => readEnvironmentMutationReady(ref.environmentId),
    keyOf: scopedThreadKey,
  });

  const change = (...actions: ReadonlyArray<ChatsAction>) => {
    const before = view.read();
    const chats = actions.reduce(reduceChatsState, before.chats);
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
    groupChoices,
    focused,
    pins,
    wokeSeen,
    notices,
    checking,
    waits,
    prefetch,
    readApi: apis.read,
    selectFilter: (filter: ChatsFilter) => preferences.updatePreferences({ chatsFilter: filter }),
    /** The project stays: it may live on several machines, and its chip says what is shown. */
    selectMachine: (machineId: string | null) => {
      const projectKey = view.read().chats.projectScope;
      change(
        {
          type: "set-node-scope",
          environmentId: machineId === null ? null : EnvironmentId.make(machineId),
        },
        { type: "set-project-scope", projectKey },
      );
    },
    selectProject: (projectKey: string | null) => change({ type: "set-project-scope", projectKey }),
    clearScope: () =>
      change(
        { type: "set-node-scope", environmentId: null },
        { type: "set-project-scope", projectKey: null },
      ),
    toggleWorking: () =>
      preferences.updatePreferences({
        chatsWorkingFolded: preferences.getPreferencesSnapshot().chatsWorkingFolded !== true,
      }),
    toggleShelf: (shelf: ChatsShelf) => {
      const current = view.read();
      view.write({ ...current, openShelves: toggled(current.openShelves, shelf) });
    },
    toggleHost: (hostId: string) => {
      const current = view.read();
      view.write({ ...current, openHosts: toggled(current.openHosts, hostId) });
    },
    toggleGroup: (rowId: string, group: HomeGroup) => {
      const known = groupChoices.read();
      const open = !isGroupOpen(group, groupChoice(known, rowId, group));
      groupChoices.write(withGroupChoice(known, rowId, group, { open, showsAll: false }));
    },
    showWholeGroup: (rowId: string, group: HomeGroup) =>
      groupChoices.write(
        withGroupChoice(groupChoices.read(), rowId, group, { open: true, showsAll: true }),
      ),
    /** Another search lists its groups closed again. */
    searchFor: (query: string) => {
      if (query === searchedFor) return;
      searchedFor = query;
      const known = [...groupChoices.read()];
      const kept = known.filter(([rowId]) => !isFoundGroupId(rowId));
      if (kept.length < known.length) groupChoices.write(new Map(kept));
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
      const { command } = request;
      const ref = scopeThreadRef(row.environmentId, row.threadId);
      if (command.type === "thread.snooze") {
        snoozedUntil.set(scopedThreadKey(ref), command.snoozedUntil);
      }
      try {
        await history.dispatch(ref, command);
        return null;
      } catch (error) {
        const t = homeTexts.read();
        return {
          title: failureTitle(command.type, t),
          message: error instanceof Error ? error.message : t("failure.request"),
        };
      }
    },
    /**
     * Settles or archives several chats of a group, with one way back for all; the alert when it
     * did not reach every one.
     */
    sendTogether: async (
      type: keyof typeof TOGETHER,
      chats: ReadonlyArray<HomeChat>,
    ): Promise<AlertCopy | null> => {
      const { failed, skipped } = await dispatchSidebarUndoBatch({
        history,
        readContext,
        newCommandId,
        targets: chats.map(({ row }) => scopeThreadRef(row.environmentId, row.threadId)),
        command: ({ threadId }) => ({ type, commandId: newCommandId(), threadId }),
        describe: ({ count }) => {
          const t = homeTexts.read();
          const title = t(TOGETHER[type].done, { count });
          return { title, undoLabel: t("group.undoLabel", { action: title }) };
        },
      });
      const missed = failed.length + skipped.length;
      if (missed === 0) return null;
      const t = homeTexts.read();
      const error = failed[0]?.error;
      return {
        title: t(TOGETHER[type].failed, { count: missed }),
        message: error instanceof Error ? error.message : t("group.notReady"),
      };
    },
    /**
     * Names a group for every device, by the chats that keep its name; null forgets it.
     *
     * @param chats - null when a machine of theirs does not take a name now.
     */
    renameGroup: async (
      chats: ReadonlyArray<HomeChat> | null,
      name: string | null,
    ): Promise<AlertCopy | null> => {
      const t = homeTexts.read();
      const failure = (message: string) => ({ title: t("group.renameFailed"), message });
      if (chats === null) return failure(t("group.notReady"));
      const targets = chats.flatMap(({ row }) => {
        const api = apis.read(row.environmentId);
        return api === undefined ? [] : [{ api, threadId: row.threadId }];
      });
      if (targets.length < chats.length) return failure(t("group.notReady"));
      try {
        await Promise.all(targets.map(({ api, threadId }) => renameWorkGroup(api, threadId, name)));
        return null;
      } catch (error) {
        return failure(error instanceof Error ? error.message : t("failure.request"));
      }
    },
    /** Whether that changed anything. */
    setPinned: (row: InboxThreadRow, pinned: boolean): boolean => {
      if (pins.isPinned(row.key) === pinned) return false;
      const target = scopeThreadRef(row.environmentId, row.threadId);
      applyThreadPin({ target, threadKey: row.key, pinned }, pins, history);
      return true;
    },
    /** The newest action that can be undone, in the words of the list. */
    notice: (t: HomeTexts) => {
      const notice = undoNoticesWhileSharing(notices.read(), sharingMode.privacy(), (target) =>
        selectSidebarThreadSummaryByRef(useStore.getState(), target),
      ).at(-1);
      if (!notice) return null;
      const until = epochOf(snoozedUntil.get(scopedThreadKey(notice.target)));
      const done = t(DONE_WORD[notice.action]);
      return {
        id: notice.id,
        message: notice.applying
          ? t("undo.updating")
          : (notice.copy?.title ??
            (notice.action === "snooze" && until !== null
              ? t("row.snoozedUntil", { time: untilLabel(until, Date.now(), t) })
              : done)),
        detail: notice.copy?.description ?? null,
        actionLabel: t(notice.pending ? "undo.running" : "undo.action"),
        undoLabel:
          notice.copy?.undoLabel ??
          (notice.threadTitle
            ? t("undo.label", { action: done, title: notice.threadTitle })
            : t("undo.action")),
        undoDisabled: notice.pending,
      };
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
