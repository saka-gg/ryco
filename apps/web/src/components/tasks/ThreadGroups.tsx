import {
  collectGroupChats,
  type LocalTasksEnvironmentState,
  selectLocalTasksEnvironment,
  taskViewsOf,
  useLocalTasksStore,
} from "@ryco/client-runtime/state/tasks";
import { WS_METHODS, type EnvironmentId, type ServerConfig } from "@ryco/contracts";
import { useRouter } from "@tanstack/react-router";
import { useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useSharingPrivacy } from "~/sharingMode";
import type { readNodeCatalogSnapshot } from "~/environments/nodeCatalog";
import { useEnvironmentServerConfigSelector } from "~/hooks/useChatsAvailability";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";
import { selectEnvironmentState, useStore } from "~/store";
import { selectEnvironmentShellLive } from "@ryco/client-runtime/state/threads";
import { buildTaskCardLocation } from "~/tasksRoute";
import { buildThreadRouteParams } from "~/threadRoutes";
import { newLocalTaskId } from "./localTaskIds";
import { localTaskWriterFor } from "./useLocalTasks";
import { canWriteTask, saveBoardCard, useTaskMachines } from "./useTaskBoard";
import { ThreadGroupsView } from "./ThreadGroupsView";

const supported = (config: ServerConfig | null) =>
  config?.environment.capabilities.localTaskThreadGroups;

function completeList(state: LocalTasksEnvironmentState) {
  return state.status === "ready" && state.readAt !== null && !state.saved && !state.truncated;
}

/** Read only sidebar summaries from connected nodes. Browsing groups never wakes another machine. */
function useGroupChats(nodes: ReturnType<typeof readNodeCatalogSnapshot>["nodes"]) {
  const privacy = useSharingPrivacy();
  const summaries = useStore(
    useShallow((state) =>
      nodes.map((node) =>
        node.presence === "online" &&
        node.canMutate &&
        selectEnvironmentShellLive(state, node.environmentId)
          ? selectEnvironmentState(state, node.environmentId).sidebarThreadSummaryById
          : null,
      ),
    ),
  );
  const projects = useStore(
    useShallow((state) =>
      nodes.map((node) => selectEnvironmentState(state, node.environmentId).projectById),
    ),
  );
  return useMemo(
    () => collectGroupChats(nodes, summaries, projects, privacy),
    [summaries, projects, nodes, privacy],
  );
}

export function ThreadGroups({ environmentId }: { readonly environmentId: EnvironmentId }) {
  const router = useRouter();
  const { catalog, forbidden, machines } = useTaskMachines(environmentId);
  const machine = machines[0];
  const nodes = useMemo(
    () =>
      catalog.nodes.filter(
        ({ environmentId: id }) => catalog.ownerEnvironmentIds.has(id) && !forbidden[id],
      ),
    [catalog, forbidden],
  );
  const owner = machine && nodes.find((node) => node.environmentId === environmentId);
  const chats = useGroupChats(nodes);
  const enabled = useEnvironmentServerConfigSelector(environmentId, supported);
  const create = useHostedRpcCapability(WS_METHODS.serverCreateLocalTask, environmentId);
  const tasksState = useLocalTasksStore((state) =>
    selectLocalTasksEnvironment(state, environmentId),
  );
  const tasks = useMemo(
    () => (owner ? taskViewsOf(environmentId, tasksState) : []),
    [owner, environmentId, tasksState],
  );
  const writable = !!enabled && !!machine?.writable && create.allowed && completeList(tasksState);
  return (
    <ThreadGroupsView
      key={environmentId}
      owner={environmentId}
      ownerName={owner?.label ?? "this machine"}
      tasks={tasks}
      chats={chats}
      message={
        writable || tasksState.truncated
          ? null
          : (tasksState.error?.message ??
            (tasksState.readAt === null
              ? "Loading tasks…"
              : enabled === undefined && owner?.presence === "online"
                ? "Update this machine to edit thread groups."
                : "Reconnect to edit groups."))
      }
      truncated={tasksState.truncated}
      onCreate={async (title) => {
        if (
          !writable ||
          !machine ||
          !completeList(
            selectLocalTasksEnvironment(useLocalTasksStore.getState(), environmentId),
          ) ||
          !readHostedRpcCapability(WS_METHODS.serverCreateLocalTask, environmentId).allowed ||
          !canWriteTask(machine, { threadGroup: "listed" })
        )
          return null;
        const group = await localTaskWriterFor(environmentId).create({
          taskId: newLocalTaskId(),
          title,
          notes: "",
          priority: "normal",
          projectId: null,
          dueAt: null,
          threadGroup: "listed",
        });
        return group?.taskId ?? null;
      }}
      onUpdate={async (task, patch) => {
        if (!writable || !machine) return "unavailable";
        return saveBoardCard(machine, {
          taskId: task.taskId,
          expectedRevision: task.revision,
          ...patch,
        });
      }}
      onOpenThread={(ref) =>
        void router.navigate({
          to: "/$environmentId/$threadId",
          params: buildThreadRouteParams(ref),
        })
      }
      onOpenTask={(task) => void router.navigate(buildTaskCardLocation(environmentId, task))}
    />
  );
}
