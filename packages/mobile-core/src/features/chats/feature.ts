import { peekProjectIconSource, readProjectIconSource } from "@ryco/client-runtime/connection";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { loadSavedProjectIcon, saveProjectIcon } from "../../persistence/savedProjectIcons.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createArchive } from "./archive.ts";
import { chatsContract } from "./contract.ts";
import { createChatsList } from "./list.ts";
import { restoreArchivedRequest } from "./model/archivedThreadsModel.ts";
import {
  canStepCustomSnoozeDayBack,
  customSnoozeDayLabel,
  editCustomSnoozeDraft,
  initialCustomSnoozeDraft,
  resolveCustomSnoozeDraft,
} from "./model/customSnoozeDraft.ts";
import { inboxRowRequest, snoozeRowCommand } from "./model/inboxRowCommand.ts";
import { presentUndoNotice } from "./model/sidebarUndoNoticeModel.ts";
import { connectionLog } from "../../diagnostics/connectionLog.ts";
import { createChatsSession, newCommandId } from "./session.ts";
import { retryConnections } from "./sources.ts";

const iconFailure = failureOf(chatsContract.commands.projectIcon);

/** For a row another device changed or moved while the finger was on its way. */
const GONE = {
  title: "Could not update task",
  message: "The task changed meanwhile. Check it and try again.",
};

type ActionOutcome = (typeof chatsContract)["commands"]["runAction"]["result"]["Type"]["outcome"];

export function chatsFeature(core: PhoneCore): Feature {
  const session = createChatsSession(core);
  const chats = createChatsList(session);
  const archive = createArchive(session);

  const runAction = async (rowId: string, actionId: string): Promise<ActionOutcome> => {
    const row = chats.row(rowId);
    const request = row && inboxRowRequest(row, actionId, { now: new Date(), newCommandId });
    if (!row || !request) return { kind: "failed", failure: GONE };
    switch (request.kind) {
      case "copy-id":
        return { kind: "copy", text: row.threadId };
      case "pin":
        return { kind: session.setPinned(row, request.pinned) ? "pin-changed" : "done" };
      case "custom-snooze":
        return { kind: "ask-snooze-time" };
      case "send": {
        const failure = await session.send(row, request);
        return failure === null ? { kind: "done" } : { kind: "failed", failure };
      }
    }
  };

  return implementFeature(chatsContract, {
    topics: {
      list: chats.source,
      archived: archive.source,
      undo: () => ({
        read: () => {
          const notice = presentUndoNotice(session.notices.read());
          return {
            state: {
              notice:
                notice === null
                  ? null
                  : {
                      id: notice.id,
                      message: notice.message,
                      detail: notice.detail ?? null,
                      undoLabel: notice.undoLabel,
                      undoDisabled: notice.undoDisabled,
                    },
            },
            lists: {},
          };
        },
        subscribe: session.notices.subscribe,
      }),
    },
    commands: {
      selectFilter: ({ filter }) => {
        session.selectFilter(filter);
        return {};
      },
      selectMachine: ({ machineId }) => {
        session.selectMachine(machineId);
        return {};
      },
      selectProject: ({ projectId }) => {
        session.selectProject(projectId);
        return {};
      },
      clearFilters: () => {
        session.clearFilters();
        return {};
      },
      toggleShelf: ({ shelf }) => {
        session.toggleShelf(shelf);
        return {};
      },
      toggleGroup: ({ hostId }) => {
        session.toggleHost(hostId);
        return {};
      },
      showMore: () => {
        session.showMore();
        return {};
      },
      retryConnections: async () => {
        connectionLog.note("retry-asked");
        await retryConnections(core);
        return {};
      },
      setFocused: ({ focused }) => {
        connectionLog.note("chats", { focused });
        session.focused.write(focused);
        return {};
      },
      pressIn: ({ rowId }) => {
        const row = chats.row(rowId);
        if (row) session.prefetch.pressIn(scopeThreadRef(row.environmentId, row.threadId));
        return {};
      },
      opened: ({ rowId }) => {
        const row = chats.row(rowId);
        if (row?.wokeAt) session.wokeSeen.mark(row.key, row.wokeAt);
        return {};
      },
      openAt: ({ position }) => {
        const row = chats.rowAt(position);
        if (row?.wokeAt) session.wokeSeen.mark(row.key, row.wokeAt);
        return {
          chat: row && { environmentId: row.environmentId, threadId: row.threadId },
        };
      },
      runAction: async ({ rowId, actionId }) => ({ outcome: await runAction(rowId, actionId) }),
      snoozeUntil: async ({ rowId, until }) => {
        const row = chats.row(rowId);
        const request = row && snoozeRowCommand(row, until, newCommandId);
        return { failure: row && request ? await session.send(row, request) : GONE };
      },
      editSnooze: ({ draft, edit }) => {
        const now = new Date();
        const current = draft ?? initialCustomSnoozeDraft(now);
        const next = edit === null ? current : editCustomSnoozeDraft(current, edit, now);
        return {
          draft: next,
          dayLabel: customSnoozeDayLabel(next, now),
          canStepDayBack: canStepCustomSnoozeDayBack(next, now),
        };
      },
      resolveSnooze: ({ draft }) => {
        const resolved = resolveCustomSnoozeDraft(draft, new Date());
        return "error" in resolved
          ? { until: null, error: resolved.error }
          : { until: resolved.snoozedUntil, error: null };
      },
      restore: async ({ rowId }) => {
        const row = archive.row(rowId);
        const request = row && restoreArchivedRequest(row, newCommandId);
        return { failure: row && request ? await session.send(row, request) : GONE };
      },
      undo: async ({ noticeId }) => ({ failure: await session.undo(noticeId) }),
      dismissUndo: ({ noticeId }) => {
        session.dismissUndo(noticeId);
        return {};
      },
      projectIcon: async ({ environmentId, projectId, revision, acceptsSaved }) => {
        const environment = EnvironmentId.make(environmentId);
        const project = ProjectId.make(projectId);
        // A custom picture's revision names its content: one known for it is never read again.
        const named = revision !== null;
        const api = session.readApi(environment);
        if (acceptsSaved || named || api === undefined) {
          const known =
            peekProjectIconSource(environment, project, revision) ??
            (await loadSavedProjectIcon(environment, project, revision));
          if (known !== undefined) return { source: known, current: named };
        }
        if (api === undefined) throw iconFailure("unavailable", "The machine is not connected.");
        try {
          const source = await readProjectIconSource(api, environment, project, revision);
          // A machine forgotten or cut off meanwhile leaves nothing behind.
          if (session.readApi(environment) === api) {
            saveProjectIcon(environment, project, revision, source);
          }
          return { source, current: true };
        } catch (error) {
          throw iconFailure("unavailable", "The machine did not answer.", error);
        }
      },
    },
  });
}
