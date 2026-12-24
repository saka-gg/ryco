import {
  hasTaskLink,
  selectLocalTasksEnvironment,
  taskViewsOf,
  useLocalTasksStore,
  type LocalTaskView,
  type LocalTasksEnvironmentState,
} from "@ryco/client-runtime/state/tasks";
import {
  LOCAL_TASK_MAX_LINKS,
  WS_METHODS,
  type EnvironmentId,
  type LocalTaskLink,
  type ProjectId,
  type ServerConfig,
} from "@ryco/contracts";
import { repositoryTaskUrlMatches, scopedWorkItemLinkKey } from "@ryco/shared/localTasks";
import { useRouter } from "@tanstack/react-router";
import { ArrowUpRightIcon, Columns3Icon, LinkIcon, PlusIcon } from "lucide-react";
import { useState } from "react";
import { useEnvironmentServerConfigSelector } from "~/hooks/useChatsAvailability";
import { usePresentationTier } from "~/hooks/usePresentationTier";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";
import { KANBAN_ROUTE_PATH } from "~/kanbanRoute";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Popover, PopoverPopup, PopoverTrigger } from "../ui/popover";
import { newLocalTaskId } from "./localTaskIds";
import { localTaskWriterFor, useLocalTasksSync } from "./useLocalTasks";
import { canWriteTask, saveBoardCard, useTaskMachines } from "./useTaskBoard";

const supportsKanban = (config: ServerConfig | null) =>
  config?.environment.capabilities.kanban === true;

export function useSupportsKanban(environmentId: EnvironmentId) {
  const supported = useEnvironmentServerConfigSelector(environmentId, supportsKanban);
  const tier = usePresentationTier();
  return supported && tier !== "phone";
}

export function kanbanTaskLocation(env: EnvironmentId, project: ProjectId, task: string) {
  return { to: KANBAN_ROUTE_PATH, search: { env, project, task } };
}

interface Props {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly link: LocalTaskLink | null;
  readonly title: string;
  readonly notes?: string;
}

/** Only a Ryco task is changed. The provider does not receive comments or edits. */
export function KanbanLinks(props: Props) {
  const supported = useSupportsKanban(props.environmentId);
  const link = props.link;
  if (
    !supported ||
    !link ||
    (link.kind === "workItem" && !scopedWorkItemLinkKey(link)) ||
    (link.kind !== "issue" && link.kind !== "pr" && link.kind !== "workItem")
  )
    return null;
  return (
    <ProjectLinks
      {...props}
      key={JSON.stringify([props.environmentId, props.projectId, link.url])}
      link={link}
    />
  );
}

function ready(state: LocalTasksEnvironmentState) {
  return state.status === "ready" && state.readAt !== null && !state.saved && !state.truncated;
}

function ProjectLinks({
  environmentId,
  projectId,
  link,
  title,
  notes,
}: Props & { link: Extract<LocalTaskLink, { kind: "pr" | "issue" | "workItem" }> }) {
  const router = useRouter({ warn: false });
  const machine = useTaskMachines(environmentId).machines[0];
  const create = useHostedRpcCapability(WS_METHODS.serverCreateLocalTask, environmentId);
  useLocalTasksSync(environmentId, !!machine?.connected);
  const environment = useLocalTasksStore((state) =>
    selectLocalTasksEnvironment(state, environmentId),
  );
  const [query, setQuery] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  if (!machine?.session || !ready(environment)) return null;
  const needle = query.trim().toLowerCase();
  const linked: LocalTaskView[] = [];
  const available: LocalTaskView[] = [];
  for (const task of taskViewsOf(environmentId, environment)) {
    if (task.projectId !== projectId) continue;
    if (hasTaskLink(task.links, link)) {
      // A pasted URL for a different repository can have the same number.
      if (
        link.kind === "workItem" ||
        task.links.some(
          (entry) =>
            entry.kind === link.kind &&
            entry.number === link.number &&
            repositoryTaskUrlMatches(entry.url, link.url),
        )
      )
        linked.push(task);
    } else if (
      task.state === "todo" &&
      task.links.length < LOCAL_TASK_MAX_LINKS &&
      (!needle || task.title.toLowerCase().includes(needle))
    )
      available.push(task);
  }
  const writable = machine.writable && !pending;
  const add = async (task?: LocalTaskView) => {
    if (
      !writable ||
      !ready(selectLocalTasksEnvironment(useLocalTasksStore.getState(), environmentId)) ||
      !canWriteTask(machine, { links: [link] })
    ) {
      setError("Reconnect to edit tasks.");
      return;
    }
    setPending(true);
    setError("");
    if (task) {
      const result = await saveBoardCard(machine, {
        taskId: task.taskId,
        expectedRevision: task.revision,
        links: [...task.links, link],
      });
      if (result !== "saved")
        setError("Could not confirm the link. Check the latest card before trying again.");
    } else if (
      create.allowed &&
      readHostedRpcCapability(WS_METHODS.serverCreateLocalTask, environmentId).allowed
    ) {
      const result = await localTaskWriterFor(environmentId).create({
        taskId: newLocalTaskId(),
        projectId,
        title,
        notes: notes ?? "",
        priority: "normal",
        dueAt: null,
        ...(link.kind === "pr" ? { links: [link] } : { ensureIssue: link }),
      });
      if (!result) setError("Could not confirm creation. Check Kanban before trying again.");
    } else setError("Reconnect to create a task.");
    setPending(false);
    setQuery("");
  };
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open) {
          setQuery("");
          setError("");
        }
      }}
    >
      <PopoverTrigger render={<Button size="xs" variant="outline" />}>
        <Columns3Icon /> Kanban{" "}
        {linked.length ? (
          <span className="text-muted-foreground tabular-nums">{linked.length}</span>
        ) : null}
      </PopoverTrigger>
      <PopoverPopup align="start" className="w-72" viewportClassName="p-2 overflow-y-auto">
        {linked.length ? (
          <div className="max-h-44 overflow-y-auto">
            <p className="px-2 py-1 text-xs text-muted-foreground">Linked tasks</p>
            {linked.map((task) => (
              <Button
                key={task.taskId}
                size="sm"
                variant="ghost"
                className="w-full justify-start"
                disabled={task.creating}
                onClick={() =>
                  void router.navigate(kanbanTaskLocation(environmentId, projectId, task.taskId))
                }
              >
                <ArrowUpRightIcon />
                <span className="truncate">{task.title}</span>
                {task.state === "done" ? (
                  <span className="ml-auto text-xs text-muted-foreground">Done</span>
                ) : null}
              </Button>
            ))}
          </div>
        ) : null}
        {!linked.some((task) => task.state === "todo") ? (
          <Button
            size="sm"
            variant="ghost"
            className="w-full justify-start"
            disabled={!writable || !create.allowed}
            onClick={() => void add()}
          >
            <PlusIcon /> Create linked task
          </Button>
        ) : null}
        <Input
          className="my-1 h-8 text-xs"
          aria-label="Find a project task"
          placeholder="Link an existing task…"
          value={query}
          onChange={(e) => setQuery(e.currentTarget.value)}
        />
        <div className="max-h-52 overflow-y-auto">
          {available.map((task) => (
            <Button
              key={task.taskId}
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              disabled={!writable || task.creating || task.saving}
              onClick={() => void add(task)}
            >
              <LinkIcon />
              <span className="truncate">{task.title}</span>
            </Button>
          ))}
          {!available.length ? (
            <p className="px-2 py-1 text-xs text-muted-foreground">No matching open tasks</p>
          ) : null}
        </div>
        {error ? (
          <p role="alert" className="px-2 py-1 text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </PopoverPopup>
    </Popover>
  );
}
