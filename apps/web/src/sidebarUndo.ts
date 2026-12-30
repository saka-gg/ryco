import {
  createSidebarUndoHistory,
  createSidebarUndoLocalContextReader,
  type SidebarUndoNotice,
} from "@ryco/client-runtime/state/threads";
import { type ScopedThreadRef } from "@ryco/contracts";
import { readEnvironmentApi } from "./environmentApi";
import { readEnvironmentConnection, getSavedEnvironmentRuntimeState } from "./environments/runtime";
import { readPrimaryEnvironmentDescriptor } from "./environments/primary";
import { readHostedWorkspaceState } from "./hostedHub/hostedConnectionCoordinator";
import { isHostedHubMode } from "./env";
import { selectSidebarThreadSummaryByRef, selectProjectByRef, useStore } from "./store";
import { newCommandId } from "./lib/utils";
import { stackedThreadToast } from "./components/ui/toastHelpers";
import { toastManager } from "./components/ui/toastManager";
import { errorMessage } from "~/lib/errorMessage";

const labels = {
  archive: "Thread archived",
  settle: "Thread settled",
  snooze: "Thread snoozed",
  hide: "Thread hidden",
  unpin: "Thread unpinned",
};
const visible = new Map<
  number,
  {
    toastId: ReturnType<typeof toastManager.add>;
    pending: boolean;
    applying: boolean | undefined;
    count: number | undefined;
    nameHidden: boolean;
  }
>();
type NoticeFilter = (notices: readonly SidebarUndoNotice[]) => readonly SidebarUndoNotice[];
let current: readonly SidebarUndoNotice[] = [];
let shownNotices: NoticeFilter = (notices) => notices;

/**
 * What sharing mode lets the notices say (`sidebarUndoPrivacy.ts`); a notice on screen follows.
 * Set from outside, so that this module, which the app starts with, does not bring the rule along.
 */
export function setSidebarUndoNoticeFilter(filter: NoticeFilter) {
  shownNotices = filter;
  presentSidebarUndoNotices(current);
}

export function presentSidebarUndoNotices(notices: readonly SidebarUndoNotice[]) {
  current = notices;
  const shown = shownNotices(notices);
  for (const [id, entry] of visible) {
    if (!notices.some((notice) => notice.id === id)) {
      visible.delete(id);
      toastManager.close(entry.toastId);
    }
  }
  for (const [index, notice] of shown.entries()) {
    const nameHidden = notice !== notices[index];
    const previous = visible.get(notice.id);
    // A bulk notice brings its own copy.
    const options = stackedThreadToast({
      type: "info",
      title:
        notice.copy?.title ??
        (notice.applying
          ? {
              archive: "Archiving thread…",
              settle: "Settling thread…",
              snooze: "Snoozing thread…",
              hide: "Hiding thread…",
              unpin: "Unpinning thread…",
            }[notice.action]
          : labels[notice.action]),
      timeout: 0,
      description: notice.copy?.description ?? notice.threadTitle,
      actionProps: {
        children: notice.pending ? "Undoing…" : "Undo",
        disabled: notice.pending,
        "aria-label":
          notice.copy?.undoLabel ??
          `Undo ${notice.action}${notice.threadTitle ? ` ${notice.threadTitle}` : ""}`,
        onClick: () => void sidebarUndo.undo(notice.id),
      },
      data: { onClose: () => sidebarUndo.dismiss(notice.id) },
    });
    if (!previous)
      visible.set(notice.id, {
        toastId: toastManager.add(options),
        pending: notice.pending,
        applying: notice.applying,
        count: notice.count,
        nameHidden,
      });
    else if (
      previous.pending !== notice.pending ||
      previous.applying !== notice.applying ||
      previous.count !== notice.count ||
      previous.nameHidden !== nameHidden
    ) {
      toastManager.update(previous.toastId, options);
      previous.pending = notice.pending;
      previous.applying = notice.applying;
      previous.count = notice.count;
      previous.nameHidden = nameHidden;
    }
  }
}

export const readSidebarUndoLocalContext = createSidebarUndoLocalContextReader({
  getState: () => useStore.getState(),
  subscribe: (listener) => useStore.subscribe(listener),
  selectThread: selectSidebarThreadSummaryByRef,
  selectProject: selectProjectByRef,
});

export function readSidebarUndoContext(target: ScopedThreadRef) {
  const connection = readEnvironmentConnection(target.environmentId);
  const generation = connection?.shellSnapshotReadiness.read();
  const api = readEnvironmentApi(target.environmentId);
  const local = readSidebarUndoLocalContext(target);
  if (!connection || !generation || !api || !local || !connection.sessionReadiness.read())
    return null;
  const runtime = getSavedEnvironmentRuntimeState(target.environmentId);
  if (
    connection.kind === "saved" &&
    connection.knownEnvironment.source !== "hub-hosted" &&
    runtime.role === "client"
  )
    return null;
  const primary = readPrimaryEnvironmentDescriptor();
  // An unselected Hub node has its own live config. The selected node's
  // directory descriptor can be a placeholder until that config arrives.
  const supported =
    (
      connection.config.read()?.environment.capabilities ??
      (primary?.environmentId === target.environmentId
        ? primary.capabilities
        : runtime.descriptor?.capabilities)
    )?.threadSidebarUndo === true;
  if (isHostedHubMode()) {
    const machine = readHostedWorkspaceState().machines.find(
      (machine) => machine.environmentId === target.environmentId,
    );
    if (
      !machine?.canMutate ||
      machine.connectionState !== "connected" ||
      machine.cacheDisposition !== "available"
    )
      return null;
  }
  return {
    generation,
    api,
    threadRevision: local.threadRevision,
    parentRevision: local.parentRevision,
    threadTitle: local.threadTitle,
    supported,
  };
}

export const sidebarUndo = createSidebarUndoHistory({
  readContext: readSidebarUndoContext,
  readLocalContext: readSidebarUndoLocalContext,
  newCommandId,
  changed: presentSidebarUndoNotices,
  failed: (error) =>
    toastManager.add(
      stackedThreadToast({
        type: "error",
        title: "Could not undo thread action",
        description: errorMessage(
          error,
          "The request failed. Check the current thread state before trying again.",
        ),
      }),
    ),
});
