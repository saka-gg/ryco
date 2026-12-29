import type { TopicValue } from "../../bridge/implement.ts";
import type { tasksContract } from "./contract.ts";
import type { TaskGroupItem } from "./model/taskGroupsModel.ts";
import { type TaskChatWord, type TaskRowModel } from "./model/tasksListModel.ts";
import { TASK_ROW_CHIP_LIMIT, type TaskListItem } from "./model/tasksListView.ts";
import {
  dueRowText,
  groupInfoText,
  groupThreadText,
  readAtText,
  taskChipText,
  type TaskTexts,
} from "./texts.ts";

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
    chips: row.chips.slice(0, TASK_ROW_CHIP_LIMIT).map((chip) => ({
      kind: chip.kind,
      label: taskChipText(chip, t),
    })),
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
        info: groupInfoText(group, t),
        attention: group.attention === 0 ? null : t("group.attention", { count: group.attention }),
        saved: group.savedAt === null ? null : t("row.saved", { when: readAtText(group.savedAt) }),
        expanded,
        emptyNote: expanded && group.members.length === 0 ? t("group.empty") : null,
        pinLabel: group.writable
          ? t(group.task.threadGroup === "pinned" ? "group.unpin" : "group.pin")
          : null,
      };
    }
    case "member": {
      const { chat, last } = item;
      const status = chat === null || chat.status === "unavailable" ? null : chat.status;
      const text = groupThreadText(status === null ? null : chat, t);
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

interface MadeRow {
  readonly checked: boolean | undefined;
  readonly dayMs: number;
  readonly t: TaskTexts;
  readonly row: WireRow;
}
const made = new WeakMap<ListItem, MadeRow>();

/** The same row again as long as nothing it says changed. */
export function wireRow(
  item: ListItem,
  settling: ReadonlyMap<string, boolean>,
  dayMs: number,
  t: TaskTexts,
): WireRow {
  const checked = item.kind === "row" ? settling.get(item.row.key) : undefined;
  const last = made.get(item);
  if (last && last.checked === checked && last.dayMs === dayMs && last.t === t) return last.row;
  const row = { id: item.key, content: rowContent(item, settling, dayMs, t) };
  made.set(item, { checked, dayMs, t, row });
  return row;
}
