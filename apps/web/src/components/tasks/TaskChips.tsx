import { tasksMessages } from "@ryco/client-runtime/i18n/messages/tasks";
import { useTranslation } from "~/i18n";
import {
  describeTaskLink,
  taskLinkKey,
  taskThreadLinkTarget,
} from "@ryco/client-runtime/state/tasks";
import { XIcon } from "lucide-react";

import { useWsConnectionStatusForEnvironment } from "../../rpc/wsConnectionState";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../ui/tooltip";
import { TaskDuePopover } from "./TaskDuePopover";
import { taskElsewhereText, taskLinkText } from "./taskLinkText";
import { TaskFileAddChip, TaskFileChips } from "./TaskFileChips";
import { TaskLinkIcon } from "./TaskLinkIcon";
import { TaskLinkPopover } from "./TaskLinkPopover";
import { TaskProjectIcon } from "./TaskRowMeta";
import {
  TASK_CHIP_CLASS,
  TASK_CHIP_LABEL_CLASS,
  TASK_CHIP_REMOVE_CLASS,
  TASK_MENU_ITEM_CLASS,
  TASK_MENU_POPUP_CLASS,
} from "./tasksUi";
import type { TaskProjectOption, TaskView, TasksViewHandlers } from "./tasksViewModel";

/**
 * An open task's properties as one wrapping row of chips: project, due day,
 * its links and files, then the dashed "Link" and "File" chips that add more.
 */
export function TaskChips(props: {
  readonly task: TaskView;
  readonly project: TaskProjectOption | null;
  readonly projects: ReadonlyArray<TaskProjectOption>;
  readonly now: number;
  readonly handlers: TasksViewHandlers;
}) {
  const { task, project, projects, now, handlers } = props;
  return (
    <div className="flex flex-wrap items-center gap-[5px]">
      <TaskProjectChip
        task={task}
        project={project}
        projects={projects}
        onProjectChange={handlers.onProjectChange}
      />
      <TaskDuePopover
        taskId={task.id}
        dueAt={task.dueAt}
        now={now}
        onDueChange={handlers.onDueChange}
      />
      <TaskLinkChips task={task} handlers={handlers} />
      <TaskFileChips taskId={task.id} files={task.files} onRemoveFile={handlers.onRemoveFile} />
      <TaskLinkPopover task={task} project={project} handlers={handlers} />
      <TaskFileAddChip
        taskId={task.id}
        fileCount={task.files.length}
        onAddFiles={handlers.onAddFiles}
      />
    </div>
  );
}

function ProjectChipContent(props: { readonly project: TaskProjectOption | null }) {
  return props.project ? (
    <>
      <TaskProjectIcon project={props.project} />
      <span className={TASK_CHIP_LABEL_CLASS}>{props.project.name}</span>
    </>
  ) : (
    "No project"
  );
}

/** The project chip: a menu of projects, fixed (with a reason on hover) once the task has chats. */
function TaskProjectChip(props: {
  readonly task: TaskView;
  readonly project: TaskProjectOption | null;
  readonly projects: ReadonlyArray<TaskProjectOption>;
  readonly onProjectChange: TasksViewHandlers["onProjectChange"];
}) {
  const t = useTranslation(tasksMessages);
  const { task, project, projects } = props;
  if (task.projectLocked) {
    return (
      <Tooltip>
        <TooltipTrigger
          render={
            <button
              type="button"
              className={TASK_CHIP_CLASS}
              aria-disabled="true"
              aria-label={
                project ? t("chips.project", { project: project.name }) : t("chips.noProject")
              }
            >
              <ProjectChipContent project={project} />
            </button>
          }
        />
        <TooltipPopup side="top">{t("chips.projectFixed")}</TooltipPopup>
      </Tooltip>
    );
  }
  return (
    <Menu>
      <MenuTrigger
        className={TASK_CHIP_CLASS}
        disabled={projects.length === 0}
        aria-label={project ? t("chips.project", { project: project.name }) : t("chips.noProject")}
      >
        <ProjectChipContent project={project} />
      </MenuTrigger>
      <MenuPopup align="start" className={TASK_MENU_POPUP_CLASS}>
        {projects.map((option) => (
          <MenuItem
            key={option.projectId}
            className={TASK_MENU_ITEM_CLASS}
            onClick={() => props.onProjectChange(task.id, option.projectId)}
          >
            <TaskProjectIcon project={option} className="mt-px size-4" />
            <span className="min-w-0 truncate">{option.name}</span>
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/**
 * Each link as a chip, a pull request, issue or Jira item with the title it
 * was linked with and a linked chat by its title (which follows the chat);
 * hovering shows the × that unlinks it.
 */
function TaskLinkChips(props: {
  readonly task: TaskView;
  readonly handlers: Pick<TasksViewHandlers, "onRemoveLink" | "onOpenChatElsewhere">;
}) {
  const { task, handlers } = props;
  return task.links.map((link, index) => (
    <TaskLinkChip
      key={taskLinkKey(link)}
      task={task}
      link={link}
      index={index}
      handlers={handlers}
    />
  ));
}

function TaskLinkChip(props: {
  readonly task: TaskView;
  readonly link: TaskView["links"][number];
  readonly index: number;
  readonly handlers: Pick<TasksViewHandlers, "onRemoveLink" | "onOpenChatElsewhere">;
}) {
  const t = useTranslation(tasksMessages);
  const { task, link, index, handlers } = props;
  // A chat that moved to another machine opens there, or says where it lives: never a dead link.
  const otherEnvironmentId =
    link.kind === "thread" && link.environmentId !== undefined ? link.environmentId : null;
  const otherPhase = useWsConnectionStatusForEnvironment(otherEnvironmentId).phase;
  const target = taskThreadLinkTarget(link, () => otherPhase === "connected");
  const elsewhere = target?.kind === "elsewhere" ? target : null;
  const openElsewhere =
    elsewhere?.connected === true && handlers.onOpenChatElsewhere !== undefined
      ? () => handlers.onOpenChatElsewhere?.(elsewhere.environmentId, elsewhere.threadId)
      : null;
  const label = (
    <>
      {taskLinkText(t, link, task.chats)}
      {"title" in link && link.title ? (
        <span className="text-(--task-faint)"> {link.title}</span>
      ) : null}
    </>
  );
  return (
    <span
      className={TASK_CHIP_CLASS}
      data-removable=""
      title={
        elsewhere !== null
          ? taskElsewhereText(t, link, elsewhere)
          : "title" in link
            ? link.title
            : undefined
      }
    >
      <TaskLinkIcon kind={link.kind} className="size-3 shrink-0" />
      {openElsewhere !== null ? (
        <button
          type="button"
          className={`${TASK_CHIP_LABEL_CLASS} cursor-pointer underline-offset-2 hover:underline`}
          onClick={openElsewhere}
          data-task-link-elsewhere="open"
        >
          {label}
        </button>
      ) : (
        <span
          className={TASK_CHIP_LABEL_CLASS}
          {...(elsewhere !== null ? { "data-task-link-elsewhere": "offline" } : {})}
        >
          {label}
        </span>
      )}
      <button
        type="button"
        className={TASK_CHIP_REMOVE_CLASS}
        aria-label={t("chips.unlink", { link: describeTaskLink(link) })}
        onClick={() => handlers.onRemoveLink(task.id, index)}
      >
        <XIcon className="size-3" aria-hidden />
      </button>
    </span>
  );
}
