import type { TopicValue } from "../../bridge/implement.ts";
import type { tasksContract } from "./contract.ts";
import { groupChatText } from "./model/taskDetailText.ts";
import type { TaskGroupItem } from "./model/taskGroupsModel.ts";
import { TASK_CHAT_WORDS, type TaskChatWord, type TaskRowModel } from "./model/tasksListModel.ts";
import {
  EMPTY_TASK_GROUP,
  TASK_ROW_CHIP_LIMIT,
  taskChatButton,
  taskCheckLabel,
  taskGroupAttention,
  taskGroupInfo,
  taskGroupPinLabel,
  taskRowAccessibilityLabel,
  taskRowMeta,
  taskSavedLabel,
  type TaskListItem,
} from "./model/tasksListView.ts";
import type { TaskTexts } from "./texts.ts";

type WireRow = TopicValue<(typeof tasksContract)["topics"]["list"]>["lists"]["rows"][number];
export type ListItem = TaskListItem | TaskGroupItem;

export const chatStatus = (word: TaskChatWord) => ({ label: TASK_CHAT_WORDS[word], tone: word });

function taskContent(
  row: TaskRowModel,
  checked: boolean,
  place: { readonly first: boolean; readonly last: boolean },
  t: TaskTexts,
): WireRow["content"] {
  const { environmentId, taskId } = row;
  const meta = taskRowMeta(row);
  const button = taskChatButton(row);
  const hidden = row.chips.length - TASK_ROW_CHIP_LIMIT;
  return {
    kind: "task",
    environmentId,
    taskId,
    title: row.title,
    checked,
    done: row.done,
    readOnly: row.readOnly,
    priorityLevel: row.priority,
    priority:
      row.priorityMark === null
        ? null
        : row.priorityMark === "urgent"
          ? { mark: "!!", isUrgent: true }
          : { mark: "!", isUrgent: false },
    place: meta.place,
    due: meta.due === null || row.dueTone === null ? null : { label: meta.due, tone: row.dueTone },
    chips: row.chips.slice(0, TASK_ROW_CHIP_LIMIT).map(({ kind, label }) => ({ kind, label })),
    moreChips: hidden > 0 ? `+${hidden}` : null,
    status: row.chatWord === null ? null : chatStatus(row.chatWord),
    button:
      button === null || row.chatAction === null
        ? null
        : {
            label: t(row.chatAction.kind === "open" ? "words.chat" : "words.start"),
            accessibilityLabel: button.accessibilityLabel,
            opens:
              row.chatAction.kind === "open"
                ? { environmentId, threadId: row.chatAction.threadId }
                : null,
            starts:
              row.chatAction.kind === "start"
                ? { environmentId, taskId, projectId: row.projectId }
                : null,
          },
    start:
      row.done || row.readOnly || row.chatAction === null
        ? null
        : { environmentId, taskId, projectId: row.projectId },
    checkLabel: taskCheckLabel(row.title, checked),
    accessibilityLabel: taskRowAccessibilityLabel(row),
    isFirst: place.first,
    isLast: place.last,
  };
}

function rowContent(
  item: ListItem,
  /** Rows just checked, which stay in place for a moment. */
  settling: ReadonlyMap<string, boolean>,
  t: TaskTexts,
): WireRow["content"] {
  switch (item.kind) {
    case "heading":
      return {
        kind: "heading",
        title: item.title,
        count: item.count,
        isToday: item.section === "today",
      };
    case "row":
      return taskContent(item.row, settling.get(item.row.key) ?? item.row.done, item, t);
    case "more":
      return { kind: "more", label: item.label };
    case "group": {
      const { group, expanded } = item;
      return {
        kind: "group",
        environmentId: group.owner,
        taskId: group.task.taskId,
        title: group.task.title,
        info: taskGroupInfo(group),
        attention: taskGroupAttention(group),
        saved: group.savedAt === null ? null : taskSavedLabel(group.savedAt),
        expanded,
        emptyNote: expanded && group.members.length === 0 ? EMPTY_TASK_GROUP : null,
        pinLabel: group.writable ? taskGroupPinLabel(group.task.threadGroup === "pinned") : null,
      };
    }
    case "member": {
      const { chat, last } = item;
      const status = chat === null || chat.status === "unavailable" ? null : chat.status;
      const text = groupChatText(status === null ? null : chat);
      return {
        kind: "member",
        title: text.title,
        detail: status === null ? "" : text.detail,
        status: status === null ? null : chatStatus(status),
        isLast: last,
      };
    }
  }
}

export const wireRow = (
  item: ListItem,
  settling: ReadonlyMap<string, boolean>,
  t: TaskTexts,
): WireRow => ({
  id: item.key,
  content: rowContent(item, settling, t),
});
