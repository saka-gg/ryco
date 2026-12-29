import { StackActions, type NavigationProp, type ParamListBase } from "@react-navigation/native";
import type { GroupChat } from "@ryco/client-runtime/state/tasks";
import type { EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts";
import { createTaskActions } from "@ryco/mobile-core/features/tasks/actions";
import { englishTaskTexts } from "@ryco/mobile-core/features/tasks/texts";
import { Alert } from "react-native";

import { readEnvironmentSession } from "../../connection/environmentApi";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";
import { uuidv4 } from "../../lib/uuid";
import { readEnvironmentServerConfig } from "../../state/environmentServerConfigs";
import { readSharingPrivacy } from "../../state/sharingMode";
import { taskRuntime } from "./tasksRuntime";

type Navigation = Pick<NavigationProp<ParamListBase>, "navigate" | "dispatch">;

export type { TaskGroupEdit } from "@ryco/mobile-core/features/tasks/actions";

/** Asks with a native alert; dismissing it is a no. */
function confirm(question: {
  readonly title: string;
  readonly message: string;
  readonly confirmLabel: string;
}): Promise<boolean> {
  return new Promise((resolve) => {
    Alert.alert(
      question.title,
      question.message,
      [
        { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
        { text: question.confirmLabel, style: "destructive", onPress: () => resolve(true) },
      ],
      { cancelable: true, onDismiss: () => resolve(false) },
    );
  });
}

const actions = createTaskActions({
  runtime: taskRuntime,
  newId: uuidv4,
  texts: englishTaskTexts,
  readSession: readEnvironmentSession,
  readMethodCapability: mobileNodeMethodCapability,
  readServerConfig: readEnvironmentServerConfig,
  readSharingPrivacy,
  reportFailure: (title, message) => Alert.alert(title, message),
  confirm,
});

export const {
  newLocalTaskId,
  addTasks,
  updateTask,
  setTaskAssignee,
  setTaskGroupVisibility,
  editTaskGroup,
  setTaskDone,
  setTaskDue,
  confirmDeleteTask,
  confirmRemoveTaskFile,
} = actions;

/** Don't route to a stale, hidden or removed member if the shell changed mid-tap. */
export function openTaskGroupMember(navigation: Navigation, chat: GroupChat): void {
  if (actions.currentGroupMember(chat.ref))
    openTaskChat(navigation, chat.ref.environmentId, chat.ref.threadId);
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
