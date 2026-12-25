import type { TopicValue } from "../../bridge/implement.ts";
import type { tasksContract } from "./contract.ts";
import { groupChatText } from "./model/taskDetailText.ts";
import type { TaskGroupItem } from "./model/taskGroupsModel.ts";
import { type TaskChatWord, type TaskRowModel } from "./model/tasksListModel.ts";
import {
  EMPTY_TASK_GROUP,
  TASK_ROW_CHIP_LIMIT,
  taskGroupAttention,
  taskGroupInfo,
  taskGroupPinLabel,
  taskSavedLabel,
  type TaskListItem,
} from "./model/tasksListView.ts";
import { dueRowText, type TaskTexts } from "./texts.ts";

type WireRow = TopicValue<(typeof tasksContract)["topics"]["list"]>["lists"]["rows"][number];
export type ListItem = TaskListItem | TaskGroupItem;

export const chatStatus = (word: TaskChatWord, t: TaskTexts) => ({
  label: t(`chat.${word}`),
  tone: word,
});

function taskContent(
  row: TaskRowModel,
  checked: boolean,
  position: { readonly first: boolean; readonly last: boolean },
  nowMs: number,
  t: TaskTexts,
): WireRow["content"] {
  const { environmentId, taskId } = row;
  const place = [
    row.machineLabel,
    row.projectName,
    row.assignee,
    row.savedLabel ?? (row.offline ? t("row.offline") : null),
  ]
    .filter((part) => part !== null)
    .join(" · ");
  const due = row.done || row.dueAt === null ? null : dueRowText(row.dueAt, nowMs, t);
  const status = row.chatWord === null ? null : chatStatus(row.chatWord, t);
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
    place,
    due: due === null || row.dueTone === null ? null : { label: due, tone: row.dueTone },
    chips: row.chips.slice(0, TASK_ROW_CHIP_LIMIT).map(({ kind, label }) => ({ kind, label })),
    moreChips: hidden > 0 ? `+${hidden}` : null,
    status: status,
    button:
      row.chatAction === null
        ? null
        : {
            label: t(row.chatAction.kind === "open" ? "words.chat" : "words.start"),
            accessibilityLabel: t(
              row.chatAction.kind === "open" ? "row.openChat" : "row.startChat",
              { title: row.title },
            ),
            opens:
              row.chatAction.kind === "open"
                ? { environmentId, threadId: row.chatAction.threadId }
                : null,
            starts:
              row.chatAction.kind === "start"
                ? { environmentId, taskId, projectId: row.projectId }
                : null,
          },
    start: row.canStart ? { environmentId, taskId, projectId: row.projectId } : null,
    checkLabel: t(checked ? "row.reopen" : "row.complete", { title: row.title }),
    accessibilityLabel: [
      row.title,
      row.readOnly ? t("row.readOnly") : null,
      row.priorityMark === null ? null : t(`row.${row.priorityMark}`),
      due,
      place,
      status?.label,
    ]
      .filter(Boolean)
      .join(", "),
    isFirst: position.first,
    isLast: position.last,
  };
}

function rowContent(
  item: ListItem,
  /** Rows just checked, which stay in place for a moment. */
  settling: ReadonlyMap<string, boolean>,
  nowMs: number,
  t: TaskTexts,
): WireRow["content"] {
  switch (item.kind) {
    case "heading":
      return {
        kind: "heading",
        title: t(`section.${item.section}`),
        count: item.count,
        isToday: item.section === "today",
      };
    case "row":
      return taskContent(item.row, settling.get(item.row.key) ?? item.row.done, item, nowMs, t);
    case "more":
      return {
        kind: "more",
        label: item.expanded ? t("list.showFewer") : t("list.showMore", { count: item.hidden }),
      };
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
        status: status === null ? null : chatStatus(status, t),
        isLast: last,
      };
    }
  }
}

export const wireRow = (
  item: ListItem,
  settling: ReadonlyMap<string, boolean>,
  nowMs: number,
  t: TaskTexts,
): WireRow => ({
  id: item.key,
  content: rowContent(item, settling, nowMs, t),
});
