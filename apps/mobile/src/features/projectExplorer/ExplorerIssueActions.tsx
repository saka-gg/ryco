import { useNavigation } from "@react-navigation/native";
import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import { selectLocalTasksForbidden, useLocalTasksStore } from "@ryco/client-runtime/state/tasks";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { View } from "react-native";

import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import { selectProjectByRef, useStore } from "../../state/threadsRuntime";
import { openTaskDetail } from "../tasks/taskActions";
import {
  canLinkIssues,
  ensureExplorerIssueTask,
  isIssueProject,
  resolveTaskIssue,
  type IssueTaskTarget,
} from "./issueTaskAction";
import { CardButton } from "./ProjectExplorerParts";
import type { ExplorerChange } from "./useExplorerChange";

/** Share the same explicit node action across repository and Jira details. */
export function ExplorerIssueActions(
  props: IssueTaskTarget & {
    readonly change: ExplorerChange;
    readonly onComment: (() => void) | null;
  },
) {
  const { environmentId, projectId, source, change, onComment } = props;
  const navigation = useNavigation();
  const task = change.offer(WS_METHODS.serverCreateLocalTask);
  const config = useEnvironmentServerConfigs().get(environmentId);
  const forbidden = useLocalTasksStore((state) => selectLocalTasksForbidden(state, environmentId));
  const project = useStore((state) =>
    selectProjectByRef(state, scopeProjectRef(environmentId, projectId)),
  );
  const showTask =
    task.offered &&
    change.liveOwner &&
    !forbidden &&
    canLinkIssues(config?.environment.capabilities) &&
    isIssueProject(props, project) &&
    !!resolveTaskIssue(source);
  if (!showTask && !onComment) return null;
  const busy = change.pending !== null;
  const ready =
    showTask && !busy && !task.blockedReason && source.read.isCurrent && !!source.read.liveSession;
  const add = () => {
    if (!ready) return;
    change.run({
      kind: "task",
      failure: "The issue could not be added to Tasks.",
      perform: () => ensureExplorerIssueTask({ environmentId, projectId, source }),
      onDone: (taskId) => {
        if (taskId && navigation.isFocused()) openTaskDetail(navigation, environmentId, taskId);
      },
    });
  };
  return (
    <View className="flex-row gap-2 px-4">
      {onComment ? (
        <CardButton label="Comment" symbol="text.bubble" disabled={busy} onPress={onComment} />
      ) : null}
      {showTask ? (
        <CardButton
          label={change.pending === "task" ? "Opening…" : "Add to Tasks"}
          accessibilityHint="Opens this project’s task for the issue or creates one with a link to it."
          symbol="checkmark.circle"
          disabled={!ready}
          onPress={add}
        />
      ) : null}
    </View>
  );
}
