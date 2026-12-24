import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import {
  projectRepositoryKey,
  selectTaskView,
  taskLinkKey,
  taskLinkLabel,
  useLocalTasksStore,
} from "@ryco/client-runtime/state/tasks";
import { WS_METHODS } from "@ryco/contracts";
import { useRouter } from "@tanstack/react-router";
import { MessageSquarePlusIcon, PaperclipIcon } from "lucide-react";
import { useNewTaskChat } from "~/hooks/useNewTaskChat";
import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { selectEnvironmentState, useStore } from "~/store";
import { Button } from "../../ui/button";
import { TaskActivity } from "../../tasks/TaskActivity";
import { TaskLinkIcon } from "../../tasks/TaskLinkIcon";
import { openTaskDraft } from "../../tasks/taskDraft";
import type { BoardCard } from "../../tasks/taskBoard.logic";
import { cardLink } from "./kanbanModel";

type Details = {
  source: BoardCard;
  checkout: ProjectCheckoutOption;
  save: (data: FormData) => Promise<boolean>;
  allowDraft: boolean;
};

export function KanbanTaskDetails(props: Details) {
  const { source } = props;
  const { task } = source;
  const router = useRouter({ warn: false });
  const references = task.links.filter(
    (link) =>
      link.kind !== "thread" &&
      link.kind !== "pr" &&
      !("url" in link && link.url && cardLink(link.url)),
  );
  return (
    <>
      {references.length || task.files.length ? (
        <div className="flex flex-wrap gap-1">
          {task.files.map((file) => (
            <span
              key={file.fileId}
              className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-1 text-xs"
            >
              <PaperclipIcon className="size-3 shrink-0" />
              <span className="truncate" title={file.name}>
                {file.name}
              </span>
            </span>
          ))}
          {references.map((link) => (
            <span
              key={taskLinkKey(link)}
              className="inline-flex max-w-full items-center gap-1 rounded bg-muted px-1.5 py-1 text-xs"
            >
              <TaskLinkIcon kind={link.kind} className="size-3 shrink-0" />
              {"url" in link && link.url && /^https?:\/\//iu.test(link.url) ? (
                <a
                  href={link.url}
                  target="_blank"
                  rel="noreferrer"
                  className="truncate hover:underline"
                >
                  {taskLinkLabel(link)}
                </a>
              ) : (
                <span className="truncate">{taskLinkLabel(link)}</span>
              )}
            </span>
          ))}
        </div>
      ) : null}
      <TaskActivity card={source} />
      {router &&
      task.state === "todo" &&
      props.allowDraft &&
      source.machine.writable &&
      source.coverage === "live" ? (
        <TaskDraft {...props} />
      ) : null}
    </>
  );
}

function TaskDraft({ source, checkout, save }: Details) {
  const { environmentId, projectId, cwd } = checkout;
  const open = useNewTaskChat();
  // hosted-capability: routed node
  const worktrees = useHostedRpcCapability(WS_METHODS.gitCreateWorktreeForProject, environmentId);
  async function start(form: HTMLFormElement | null) {
    if (!form?.reportValidity() || !(await save(new FormData(form)))) return;
    const taskId = source.task.taskId;
    const latest = selectTaskView(useLocalTasksStore.getState(), environmentId, taskId);
    if (!latest || latest.projectId !== projectId || latest.state !== "todo") return;
    const project = selectEnvironmentState(useStore.getState(), environmentId).projectById[
      projectId
    ];
    if (!project) return;
    await openTaskDraft({
      environmentId,
      taskId,
      project: {
        projectRef: scopeProjectRef(environmentId, projectId),
        cwd,
        repository: projectRepositoryKey(project.repositoryIdentity),
      },
      sourceWorktrees: worktrees.allowed,
      describeThread: (threadId) =>
        source.chats.find(
          (chat) => chat.environmentId === environmentId && chat.threadId === threadId,
        )?.title ?? null,
      open,
    });
  }
  return (
    <Button
      type="button"
      size="sm"
      variant="outline"
      onClick={(event) => void start(event.currentTarget.form)}
    >
      <MessageSquarePlusIcon /> Save and open chat draft
    </Button>
  );
}
