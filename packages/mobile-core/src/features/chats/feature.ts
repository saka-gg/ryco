import { peekProjectIconSource, readProjectIconSource } from "@ryco/client-runtime/connection";
import { scopeThreadRef } from "@ryco/client-runtime/scoped";
import { EnvironmentId, ProjectId } from "@ryco/contracts/base-schemas";

import { failureOf, implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import { loadSavedProjectIcon, saveProjectIcon } from "../../persistence/savedProjectIcons.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createArchive } from "./archive.ts";
import { chatsContract } from "./contract.ts";
import { createChatsList } from "./list.ts";
import { restoreArchivedRequest } from "./model/archivedThreadsModel.ts";
import {
  canStepCustomSnoozeDayBack,
  editCustomSnoozeDraft,
  initialCustomSnoozeDraft,
  resolveCustomSnoozeDraft,
} from "./model/customSnoozeDraft.ts";
import {
  archivableChats,
  isGroupId,
  renameTargets,
  settleableChats,
} from "./model/homeGroupModel.ts";
import { archiveQuestion, groupActions, groupNameForm, groupNameOf } from "./model/homeGroupRow.ts";
import { snoozeDayText, snoozeClockText } from "./model/homeSnooze.ts";
import type { HomeTexts } from "./model/homeWords.ts";
import { inboxRowRequest, snoozeRowCommand } from "./model/inboxRowCommand.ts";
import { connectionLog } from "../../diagnostics/connectionLog.ts";
import { createChatsSession, newCommandId, type AlertCopy } from "./session.ts";
import { retryConnections } from "./sources.ts";
import { homeTexts } from "./texts.ts";

const iconFailure = failureOf(chatsContract.commands.projectIcon);

/** For a row another device changed or moved while the finger was on its way. */
const gone = (t: HomeTexts) => ({ title: t("failure.update"), message: t("failure.changed") });

/** What the form for a snooze time and a failed action say. */
const actionWordsOf = (t: HomeTexts) => ({
  failed: t("words.failed"),
  cancel: t("words.cancel"),
  snooze: t("action.snooze"),
  snoozeTitle: t("snooze.title"),
  snoozeDetail: t("snooze.detail"),
  date: t("snooze.date"),
  duration: t("snooze.duration"),
  day: t("snooze.day"),
  time: t("snooze.time"),
  snoozeFor: t("snooze.for"),
  minutes: t("snooze.minutes"),
  hours: t("snooze.hours"),
  days: t("snooze.days"),
});

/** How long the line says that the machines are asked. */
const CHECKING_MS = 1_400;

type ActionOutcome = (typeof chatsContract)["commands"]["runAction"]["result"]["Type"]["outcome"];

export function chatsFeature(core: PhoneCore): Feature {
  const session = createChatsSession(core);
  const chats = createChatsList(session);
  const archive = createArchive(session);

  const outcome = (failure: AlertCopy | null): ActionOutcome =>
    failure === null ? { kind: "done" } : { kind: "failed", failure };
  const changed = (): AlertCopy => {
    const t = homeTexts.read();
    return { title: t("failure.update"), message: t("group.changed") };
  };

  const runGroupAction = async (rowId: string, actionId: string): Promise<ActionOutcome> => {
    const t = homeTexts.read();
    const group = chats.group(rowId);
    const offered =
      group && groupActions(group, { t, nowMs: Date.now(), takesTitle: chats.takesTitle });
    const action = offered?.find(({ id, enabled }) => id === actionId && enabled);
    if (group === undefined || action === undefined) return outcome(changed());
    switch (action.id) {
      case "open-waiting": {
        const { key, row } = group.waiting[0]!;
        return {
          kind: "open-chat",
          environmentId: row.environmentId,
          threadId: row.threadId,
          rowId: key,
        };
      }
      case "rename":
        return { kind: "ask-group-name", form: groupNameForm(group, t) };
      case "default-title":
        return outcome(await session.renameGroup(renameTargets(group).restore, null));
      case "pin-group":
      case "unpin-group":
        session.setPinned(group.chats[0]!.row, action.id === "pin-group");
        return { kind: "done" };
      case "settle-finished":
        return outcome(await session.sendTogether("thread.settle", settleableChats(group)));
      case "archive-finished": {
        const question = archiveQuestion(group, t, chats.areGroup);
        if (question === null) return outcome(changed());
        const { keys, ...words } = question;
        return { kind: "ask-archive", question: { ...words, chatIds: keys } };
      }
    }
  };

  const runAction = async (rowId: string, actionId: string): Promise<ActionOutcome> => {
    if (isGroupId(rowId)) return runGroupAction(rowId, actionId);
    const row = chats.row(rowId);
    const request = row && inboxRowRequest(row, actionId, { now: new Date(), newCommandId });
    if (!row || !request) return { kind: "failed", failure: gone(homeTexts.read()) };
    switch (request.kind) {
      case "copy-id":
        return { kind: "copy", text: row.threadId, message: homeTexts.read()("action.idCopied") };
      case "pin":
        session.setPinned(row, request.pinned);
        return { kind: "done" };
      case "custom-snooze":
        return { kind: "ask-snooze-time" };
      case "send": {
        return outcome(await session.send(row, request));
      }
    }
  };

  return implementFeature(chatsContract, {
    topics: {
      list: chats.source,
      waiting: chats.waiting,
      search: chats.search,
      archived: archive.source,
      undo: () => ({
        read: () => {
          const t = homeTexts.read();
          return { state: { notice: session.notice(t), words: actionWordsOf(t) }, lists: {} };
        },
        subscribe: (onChange) =>
          subscribeAll(
            [session.notices.subscribe, core.settings.sharingMode.subscribe, homeTexts.subscribe],
            onChange,
          ),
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
      clearScope: () => {
        session.clearScope();
        return {};
      },
      toggleWorking: () => {
        session.toggleWorking();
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
      toggleWorkGroup: ({ rowId }) => {
        const group = chats.group(rowId);
        if (group) session.toggleGroup(rowId, group);
        return {};
      },
      showWholeGroup: ({ rowId }) => {
        const group = chats.group(rowId);
        if (group) session.showWholeGroup(rowId, group);
        return {};
      },
      renameGroup: async ({ rowId, name }) => {
        const group = chats.group(rowId);
        if (group === undefined) return { failure: changed() };
        const { rename, restore } = renameTargets(group);
        const title = name && groupNameOf(name);
        // Nothing typed is no name, and the same one is not a new one.
        if (title === "" || title === group.summary.title) return { failure: null };
        const targets = title === null ? restore : [rename];
        // Its machine may have left while the name was typed.
        return {
          failure: await session.renameGroup(
            targets.every(chats.takesTitle) ? targets : null,
            title,
          ),
        };
      },
      archiveGroup: async ({ rowId, chatIds }) => {
        const group = chats.group(rowId);
        // Only what was asked about, and only what is still finished.
        const going = group
          ? archivableChats(group).filter(({ key }) => chatIds.includes(key))
          : [];
        return {
          failure:
            going.length === 0 ? changed() : await session.sendTogether("thread.archive", going),
        };
      },
      showMore: () => {
        session.showMore();
        return {};
      },
      retryConnections: () => {
        connectionLog.note("retry-asked");
        // The machine control tells what becomes of it.
        void retryConnections(core);
        return { message: homeTexts.read()("action.connecting") };
      },
      checkMachines: async () => {
        connectionLog.note("list-pulled");
        session.checking.write(session.checking.read() + 1);
        void retryConnections(core);
        // Long enough to read, whatever they answer; no longer than that for one that does not.
        await new Promise((resolve) => setTimeout(resolve, CHECKING_MS));
        session.checking.write(session.checking.read() - 1);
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
      details: ({ rowId }) => ({ details: chats.details(rowId) }),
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
        return {
          failure: row && request ? await session.send(row, request) : gone(homeTexts.read()),
        };
      },
      editSnooze: ({ draft, edit }) => {
        const now = new Date();
        const current = draft ?? initialCustomSnoozeDraft(now);
        const next = edit === null ? current : editCustomSnoozeDraft(current, edit, now);
        return {
          draft: next,
          dayLabel: snoozeDayText(next, now, homeTexts.read()),
          timeLabel: snoozeClockText(next),
          canStepDayBack: canStepCustomSnoozeDayBack(next, now),
        };
      },
      resolveSnooze: ({ draft }) => {
        const resolved = resolveCustomSnoozeDraft(draft, new Date());
        return "error" in resolved
          ? {
              until: null,
              error: homeTexts.read()(
                draft.mode === "date" ? "snooze.badDate" : "snooze.badDuration",
              ),
            }
          : { until: resolved.snoozedUntil, error: null };
      },
      restore: async ({ rowId }) => {
        const row = archive.row(rowId);
        const request = row && restoreArchivedRequest(row, newCommandId);
        return {
          failure: row && request ? await session.send(row, request) : gone(homeTexts.read()),
        };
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
