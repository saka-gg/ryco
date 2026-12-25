import { StackActions, type NavigationProp, type ParamListBase } from "@react-navigation/native";
import { scopedThreadKey } from "@ryco/client-runtime/scoped";
import {
  groupMembers,
  groupThreadLink,
  isThreadGroup,
  swapGroupMembers,
  visibleTaskThread,
  selectLocalTasksEnvironment,
  selectTaskView,
  useLocalTasksStore,
  type GroupChat,
  type LocalTaskPatch,
  type TaskSaveResult,
} from "@ryco/client-runtime/state/tasks";
import { readSharingPrivacy } from "../../state/sharingMode";
import { readEnvironmentServerConfig } from "../../state/environmentServerConfigs";
import { readEnvironmentMutationReady } from "@ryco/mobile-core/connection/environmentMutationReady";
import { fullThreadEntry, selectEnvironmentState, useStore } from "../../state/threadsRuntime";
import type { EnvironmentId, ProjectId, ScopedThreadRef, ThreadId } from "@ryco/contracts";
import { LOCAL_TASK_ASSIGNEE_MAX_LENGTH, LOCAL_TASK_MAX_LINKS } from "@ryco/contracts/local-tasks";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { Alert } from "react-native";

import { readEnvironmentSession } from "../../connection/environmentApi";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";
import { uuidv4 } from "../../lib/uuid";
import type { TaskCaptureInput } from "./TaskCaptureSheet";
import { isCurrentGroupTask } from "@ryco/mobile-core/features/tasks/model/taskGroupsModel";
import { mobileLocalTaskWriter } from "./tasksRuntime";
import { offerTaskUndo } from "@ryco/mobile-core/features/tasks/model/taskUndo";

// What the Tasks list and the task sheet do to a task, through the machine's
// one writer: each change shows at once and is rolled back if the node refuses.

type Navigation = Pick<NavigationProp<ParamListBase>, "navigate" | "dispatch">;

/** A task id the node accepts (`LocalTaskId`: letters, digits, `-` and `_`). */
export function newLocalTaskId(): string {
  return uuidv4();
}

export function addTasks(
  environmentId: EnvironmentId,
  inputs: ReadonlyArray<TaskCaptureInput>,
): ReadonlyArray<string> {
  const writer = mobileLocalTaskWriter(environmentId);
  return inputs.map((input) => {
    const taskId = newLocalTaskId();
    void writer.create({
      taskId,
      title: input.title,
      notes: "",
      priority: input.priority,
      dueAt: input.dueAt,
      projectId: input.projectId,
    });
    // Creating takes no links; they follow as the task's first save, queued behind it.
    if (input.links.length > 0) writer.update(taskId, { links: [...input.links] });
    return taskId;
  });
}

export function updateTask(environmentId: EnvironmentId, taskId: string, patch: LocalTaskPatch) {
  mobileLocalTaskWriter(environmentId).update(taskId, patch);
}

type TaskRevision = { readonly taskId: string; readonly revision: number };
type TaskEditCapability = "localTaskThreadGroups" | "localTaskAssignees";

function canWriteTaskEdit(environmentId: EnvironmentId, capability: TaskEditCapability) {
  return (
    readEnvironmentMutationReady(environmentId) &&
    !!readEnvironmentServerConfig(environmentId)?.environment.capabilities[capability] &&
    mobileNodeMethodCapability(environmentId, WS_METHODS.serverUpdateLocalTask).allowed
  );
}

/** Recheck access and revision at press time. Menus can outlive the row that opened them. */
function currentTaskForEdit(
  environmentId: EnvironmentId,
  task: TaskRevision,
  capability: TaskEditCapability,
) {
  if (!canWriteTaskEdit(environmentId, capability)) return null;
  const state = useLocalTasksStore.getState();
  const environment = selectLocalTasksEnvironment(state, environmentId);
  const current = selectTaskView(state, environmentId, task.taskId);
  if (
    !current ||
    current.revision !== task.revision ||
    !isCurrentGroupTask(environment, current) ||
    state.forbidden[environmentId]
  )
    return null;
  return current;
}

// The ordinary optimistic writer rebases on a conflict. An explicit assignment
// or group edit belongs only to the revision the person reviewed on this session.
function saveTaskEdit(
  environmentId: EnvironmentId,
  task: TaskRevision,
  session: object,
  patch: Pick<LocalTaskPatch, "assignee" | "threadGroup" | "links">,
  member?: ScopedThreadRef,
): Promise<TaskSaveResult> {
  const memberSession = member && readEnvironmentSession(member.environmentId);
  return mobileLocalTaskWriter(environmentId).updateAtRevision(
    { taskId: task.taskId, expectedRevision: task.revision, ...patch },
    () =>
      readEnvironmentSession(environmentId) === session &&
      canWriteTaskEdit(
        environmentId,
        patch.assignee !== undefined ? "localTaskAssignees" : "localTaskThreadGroups",
      ) &&
      (!member ||
        (!!memberSession &&
          readEnvironmentSession(member.environmentId) === memberSession &&
          currentGroupMember(member))),
  );
}

export async function setTaskAssignee(
  environmentId: EnvironmentId,
  task: TaskRevision,
  label: string,
  session: object,
): Promise<TaskSaveResult> {
  if (readEnvironmentSession(environmentId) !== session) return "changed";
  const assignee = label.trim() || null;
  if (assignee && (assignee.length > LOCAL_TASK_ASSIGNEE_MAX_LENGTH || /\p{Cc}/u.test(assignee)))
    return "unavailable";
  const current = currentTaskForEdit(environmentId, task, "localTaskAssignees");
  if (!current) return "unavailable";
  if ((current.assignee ?? null) === assignee) return "saved";
  return saveTaskEdit(environmentId, task, session, { assignee });
}

function saveGroupEdit(
  environmentId: EnvironmentId,
  task: TaskRevision,
  patch: Pick<LocalTaskPatch, "threadGroup" | "links">,
  member?: ScopedThreadRef,
): void {
  const session = readEnvironmentSession(environmentId);
  if (!session) return;
  void saveTaskEdit(environmentId, task, session, patch, member).then((outcome) => {
    if (outcome === "saved") return;
    Alert.alert(
      outcome === "changed" ? "This task changed" : "Group change not confirmed",
      "Check the latest group on its machine before trying again.",
    );
  });
}

export function setTaskGroupVisibility(
  environmentId: EnvironmentId,
  task: TaskRevision,
  threadGroup: NonNullable<LocalTaskPatch["threadGroup"]>,
): void {
  const current = currentTaskForEdit(environmentId, task, "localTaskThreadGroups");
  if (!current || (current.threadGroup ?? "off") === threadGroup) return;
  saveGroupEdit(environmentId, task, { threadGroup });
}

function currentGroupMember(ref: ScopedThreadRef): boolean {
  const { environmentId, threadId } = ref;
  if (
    !readEnvironmentMutationReady(environmentId) ||
    useLocalTasksStore.getState().forbidden[environmentId] ||
    !mobileNodeMethodCapability(environmentId, WS_METHODS.serverListLocalTasks).allowed
  )
    return false;
  const summary = fullThreadEntry(
    selectEnvironmentState(useStore.getState(), environmentId).sidebarThreadSummaryById[threadId],
  );
  return visibleTaskThread(ref, summary, readSharingPrivacy());
}

export type TaskGroupEdit =
  | { readonly kind: "add"; readonly ref: ScopedThreadRef }
  | { readonly kind: "up" | "down" | "remove"; readonly key: string };

/** Write only the owner's task links, never a remote title or a change to the thread. */
export function editTaskGroup(owner: EnvironmentId, task: TaskRevision, edit: TaskGroupEdit): void {
  const current = currentTaskForEdit(owner, task, "localTaskThreadGroups");
  if (!current || !isThreadGroup(current)) return;
  const members = groupMembers(owner, current, () => null);
  const { links } = current;
  if (edit.kind === "add") {
    if (
      links.length >= LOCAL_TASK_MAX_LINKS ||
      members.some(({ key }) => key === scopedThreadKey(edit.ref)) ||
      !currentGroupMember(edit.ref)
    )
      return;
    saveGroupEdit(owner, task, { links: [...links, groupThreadLink(owner, edit.ref)] }, edit.ref);
    return;
  }
  const position = members.findIndex(({ key }) => key === edit.key);
  const index = members[position]?.index;
  if (index == null) return;
  if (edit.kind === "remove") {
    saveGroupEdit(owner, task, { links: links.filter((_, at) => at !== index) });
    return;
  }
  const target = members[position + (edit.kind === "up" ? -1 : 1)]?.index;
  if (target != null) saveGroupEdit(owner, task, { links: swapGroupMembers(links, index, target) });
}

/** Don't route to a stale, hidden or removed member if the shell changed mid-tap. */
export function openTaskGroupMember(navigation: Navigation, chat: GroupChat): void {
  if (currentGroupMember(chat.ref))
    openTaskChat(navigation, chat.ref.environmentId, chat.ref.threadId);
}

/** Checks a task off (or reopens it) and offers Undo. */
export function setTaskDone(
  environmentId: EnvironmentId,
  task: { readonly taskId: string; readonly title: string },
  done: boolean,
): void {
  updateTask(environmentId, task.taskId, { state: done ? "done" : "todo" });
  offerTaskUndo(done ? `Completed “${task.title}”` : `Reopened “${task.title}”`, () =>
    updateTask(environmentId, task.taskId, { state: done ? "todo" : "done" }),
  );
}

/** Moves the due day and offers Undo. */
export function setTaskDue(
  environmentId: EnvironmentId,
  task: { readonly taskId: string; readonly title: string; readonly dueAt: string | null },
  dueAt: string | null,
): void {
  if (dueAt === task.dueAt) return;
  const previous = task.dueAt;
  updateTask(environmentId, task.taskId, { dueAt });
  offerTaskUndo(dueAt === null ? "Due date removed" : "Due date changed", () =>
    updateTask(environmentId, task.taskId, { dueAt: previous }),
  );
}

/**
 * Asks before deleting: the task, its notes and files go for good (its chats
 * stay). Resolves whether it was deleted.
 */
export function confirmDeleteTask(
  environmentId: EnvironmentId,
  task: { readonly taskId: string; readonly title: string },
): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      "Delete this task?",
      `“${task.title}” and its notes and files are deleted from the machine. Its chats stay.`,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        {
          text: "Delete",
          style: "destructive",
          onPress: () => {
            void mobileLocalTaskWriter(environmentId).remove(task.taskId);
            resolve(true);
          },
        },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

export function openTaskChat(
  navigation: Navigation,
  environmentId: EnvironmentId,
  threadId: ThreadId,
): void {
  navigation.navigate("Thread", { environmentId, threadId });
}

/**
 * Starts one more chat for the task, like the desktop's Start: the New Task
 * sheet opens with the task as its message (title, notes, links) in the
 * task's project, and sending it starts the chat as the task's, so the node
 * records it there and hands it the task's files.
 */
export function startTaskChat(
  navigation: Navigation,
  environmentId: EnvironmentId,
  task: { readonly taskId: string; readonly projectId: ProjectId | null },
  options?: { readonly replace?: boolean },
): void {
  const params = {
    environmentId,
    localTaskId: task.taskId,
    ...(task.projectId === null ? {} : { projectId: task.projectId }),
  };
  if (options?.replace) navigation.dispatch(StackActions.replace("NewTask", params));
  else navigation.navigate("NewTask", params);
}

export function openTaskDetail(
  navigation: Navigation,
  environmentId: EnvironmentId,
  taskId: string,
): void {
  navigation.navigate("TaskDetail", { environmentId, taskId });
}
