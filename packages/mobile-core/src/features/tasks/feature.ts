import { implementFeature, type Feature } from "../../bridge/implement.ts";
import type { PhoneCore } from "../../runtime.ts";
import { createTaskCaptures } from "./capture.ts";
import { tasksContract } from "./contract.ts";
import { createTaskSheets } from "./detail.ts";
import { createTasksList } from "./list.ts";
import { taskTexts, taskWords } from "./texts.ts";
import { dismissTaskUndo, runTaskUndo, taskUndoNotices } from "./model/taskUndo.ts";

/** Runs it for a command that answers nothing. */
const done = (_: unknown) => ({});

export function tasksFeature(core: PhoneCore): Feature {
  const { actions } = core.tasks;
  const list = createTasksList(core);
  const sheets = createTaskSheets(core);
  const captures = createTaskCaptures(core, list);

  return implementFeature(tasksContract, {
    topics: {
      words: () => ({
        read: () => ({ state: taskWords(taskTexts.read()), lists: {} }),
        subscribe: taskTexts.subscribe,
      }),
      list: () => list.source,
      detail: sheets.source,
      capture: ({ captureId, origin }) => captures.source(captureId, origin),
      undo: () => ({
        read: () => {
          const notice = taskUndoNotices.read();
          return {
            state: {
              notice:
                notice === null
                  ? null
                  : { id: notice.id, message: notice.message, undoLabel: taskTexts.read()("undo") },
            },
            lists: {},
          };
        },
        subscribe: taskUndoNotices.subscribe,
      }),
    },
    commands: {
      setFocused: ({ focused }) => done(list.setFocused(focused)),
      selectMode: ({ mode }) => done(list.selectMode(mode)),
      selectMachine: ({ machineId }) => done(list.selectMachine(machineId)),
      selectProject: ({ projectId }) => done(list.selectProject(projectId)),
      search: ({ query }) => done(list.search(query)),
      refresh: async () => done(await list.refresh()),
      toggleAllDone: () => done(list.toggleAllDone()),
      toggleRow: ({ rowId }) => done(list.toggleRow(rowId)),
      toggleGroup: ({ rowId }) => done(list.toggleGroup(rowId)),
      togglePinned: ({ rowId }) => {
        const item = list.item(rowId);
        if (item?.kind === "group" && item.group.writable)
          actions.setTaskGroupVisibility(
            item.group.owner,
            item.group.task,
            item.group.task.threadGroup === "pinned" ? "listed" : "pinned",
          );
        return {};
      },
      openMember: ({ rowId }) => {
        const item = list.item(rowId);
        const ref = item?.kind === "member" ? item.chat?.ref : undefined;
        // Not a stale, hidden or removed member, should the shell have changed mid-tap.
        return { chat: ref && actions.currentGroupMember(ref) ? ref : null };
      },
      setRowDue: ({ rowId, choice }) => done(list.setRowDue(rowId, choice)),
      undo: ({ noticeId }) => done(runTaskUndo(noticeId)),
      dismissUndo: ({ noticeId }) => done(dismissTaskUndo(noticeId)),
      remove: async (target) => ({
        removed: await sheets.with(target, (sheet) => sheet.remove()),
      }),

      setDone: (to) => done(sheets.with(to, (sheet) => sheet.setDone(to.done))),
      write: (to) => done(sheets.with(to, (sheet) => sheet.write(to.field, to.text))),
      endEditing: (to) => ({ text: sheets.with(to, (sheet) => sheet.endEditing(to.field)) }),
      setPriority: (to) => done(sheets.with(to, (sheet) => sheet.setPriority(to.priority))),
      setDue: (to) => done(sheets.with(to, (sheet) => sheet.setDue(to.choice))),
      setDueDay: (to) =>
        done(sheets.with(to, (sheet) => sheet.setDueDay(to.year, to.month, to.day))),
      setProject: (to) => done(sheets.with(to, (sheet) => sheet.setProject(to.project))),
      editAssignee: (to) => done(sheets.with(to, (sheet) => sheet.editAssignee())),
      cancelAssignee: (to) => done(sheets.with(to, (sheet) => sheet.cancelAssignee())),
      saveAssignee: async (to) =>
        done(await sheets.with(to, (sheet) => sheet.saveAssignee(to.text))),
      setThreadGroup: (to) => done(sheets.with(to, (sheet) => sheet.setThreadGroup(to.choice))),
      toggleGroupEditor: (to) => done(sheets.with(to, (sheet) => sheet.toggleGroupEditor())),
      searchGroupThreads: (to) =>
        done(sheets.with(to, (sheet) => sheet.searchGroupThreads(to.query))),
      editGroup: (to) => done(sheets.with(to, (sheet) => sheet.editGroup(to.id, to.edit))),
      addLink: (to) => done(sheets.with(to, (sheet) => sheet.addLink(to.kind, to.text))),
      linkChat: (to) => done(sheets.with(to, (sheet) => sheet.linkChat(to.chatId))),
      removeLink: (to) => done(sheets.with(to, (sheet) => sheet.removeLink(to.linkId))),
      addFiles: (to) => done(sheets.with(to, (sheet) => sheet.addFiles(to.files))),
      removeFile: async (to) => done(await sheets.with(to, (sheet) => sheet.removeFile(to.fileId))),
      startChat: (to) => ({ start: sheets.with(to, (sheet) => sheet.startChat()) }),

      captureText: ({ captureId, text }) => done(captures.read(captureId)?.setText(text)),
      captureMachine: ({ captureId, id }) => done(captures.read(captureId)?.setMachine(id)),
      captureProject: ({ captureId, id }) => done(captures.read(captureId)?.setProject(id)),
      captureDue: ({ captureId, id }) => done(captures.read(captureId)?.setDue(id)),
      capturePriority: ({ captureId, priority }) =>
        done(captures.read(captureId)?.setPriority(priority)),
      captureDropLink: ({ captureId }) => done(captures.read(captureId)?.dropLink()),
      captureAdd: ({ captureId, text, openDetails }) =>
        captures.read(captureId)?.add(text, openDetails) ?? {
          added: false,
          opens: null,
          restore: text,
        },
    },
  });
}
