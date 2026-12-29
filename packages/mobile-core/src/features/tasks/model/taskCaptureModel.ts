import {
  dueAtForDay,
  dueLabel,
  dueQuickPicks,
  parseTaskQuickAdd,
  splitPastedTaskLines,
} from "@ryco/client-runtime/state/tasks";
import type { LocalTaskLink, ProjectId } from "@ryco/contracts";
import { LOCAL_TASK_TITLE_MAX_LENGTH } from "@ryco/contracts/local-tasks";

import { TASK_PRIORITY_LABELS, type TaskPriority } from "./tasksListModel.ts";
import { taskDueChoices } from "./tasksListView.ts";

export interface TaskCaptureInput {
  readonly title: string;
  readonly projectId: ProjectId | null;
  readonly dueAt: string | null;
  readonly priority: TaskPriority;
  /** Links the task starts with (the chat or pull request it was made from). */
  readonly links: ReadonlyArray<LocalTaskLink>;
}

export interface TaskCaptureProject {
  readonly projectId: ProjectId;
  readonly name: string;
}

/** What the person typed and the chips below the field say. */
export interface TaskCaptureDraft {
  readonly text: string;
  readonly projects: ReadonlyArray<TaskCaptureProject>;
  readonly projectId: ProjectId | null;
  readonly dueAt: string | null;
  readonly priority: TaskPriority;
}

/** Most pressing first, as the capture's priority menu lists them. */
export const CAPTURE_PRIORITIES: ReadonlyArray<TaskPriority> = ["urgent", "high", "normal", "low"];

/** Long enough for a pasted list; each title is cut to the machine's limit. */
export const CAPTURE_TEXT_MAX_LENGTH = LOCAL_TASK_TITLE_MAX_LENGTH * 4;

/** What the chips show: `#project` and `@friday` in the text win over the chosen ones. */
export function taskCaptureChoices(draft: TaskCaptureDraft, nowMs: number) {
  const parsed = parseTaskQuickAdd(draft.text, draft.projects, nowMs);
  const projectId = parsed.projectId ?? draft.projectId;
  const dueAt = parsed.dueAt ?? draft.dueAt;
  return {
    canAdd: parsed.title.length > 0,
    projectId,
    projectName: draft.projects.find((project) => project.projectId === projectId)?.name ?? null,
    dueAt,
    dueLabel: dueAt === null ? "Due" : (dueLabel(dueAt, nowMs) ?? "Due"),
    priorityLabel: draft.priority === "normal" ? "Priority" : TASK_PRIORITY_LABELS[draft.priority],
    dueChoices: taskDueChoices(nowMs).map((choice) => ({
      ...choice,
      selected:
        dueAt !== null &&
        dueQuickPicks(nowMs).some(
          (pick) => pick.label === choice.id && dueAtForDay(pick.dayMs) === dueAt,
        ),
    })),
  };
}

/** The due day of a picked choice (`taskDueChoices`); null for "No date". */
export function dueAtOfChoice(id: string, nowMs: number): string | null {
  const pick = dueQuickPicks(nowMs).find((quick) => quick.label === id);
  return pick ? dueAtForDay(pick.dayMs) : null;
}

/** A title the node takes: not longer than it allows, and never half an emoji. */
export const cutTaskTitle = (title: string): string =>
  title.length <= LOCAL_TASK_TITLE_MAX_LENGTH
    ? title
    : title.slice(0, LOCAL_TASK_TITLE_MAX_LENGTH).replace(/[\uD800-\uDBFF]$/, "");

/**
 * The tasks a capture adds, each with the words it comes from: one, or one per line of a pasted
 * list. Opening the task afterwards (`single`) always means one.
 */
export function readTaskCapture(
  draft: TaskCaptureDraft,
  options: { readonly single: boolean; readonly links: ReadonlyArray<LocalTaskLink> },
  nowMs: number,
): ReadonlyArray<{ readonly line: string; readonly input: TaskCaptureInput }> {
  const lines = options.single ? [] : splitPastedTaskLines(draft.text);
  return (lines.length > 1 ? lines : [draft.text]).flatMap((line) => {
    const item = parseTaskQuickAdd(line, draft.projects, nowMs);
    const title = cutTaskTitle(item.title).trim();
    return title.length === 0
      ? []
      : [
          {
            line,
            input: {
              title,
              projectId: item.projectId ?? draft.projectId,
              dueAt: item.dueAt ?? draft.dueAt,
              priority: draft.priority,
              links: options.links,
            },
          },
        ];
  });
}

export const taskCaptureInputs = (
  ...capture: Parameters<typeof readTaskCapture>
): ReadonlyArray<TaskCaptureInput> => readTaskCapture(...capture).map(({ input }) => input);

export const taskCapturePlaceholder = (added: number) => (added > 0 ? "Another task" : "New task");

export const tasksAddedLabel = (added: number): string | null =>
  added === 0 ? null : added === 1 ? "1 task added" : `${added} tasks added`;

/** Why a capture cannot open: no machine takes tasks, or not the one it was asked for. */
export function noCaptureMachine(unavailableMachine: string | null): {
  readonly title: string;
  readonly message: string;
} {
  return unavailableMachine === null
    ? {
        title: "No machine to add it to",
        message: "Tasks live on your machines. Connect one you own to add a task.",
      }
    : {
        title: `${unavailableMachine} can't take tasks right now`,
        message:
          "A task made here belongs on the chat's machine, which is offline or isn't yours. Try again once it's connected.",
      };
}
