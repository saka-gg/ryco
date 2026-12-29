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
  type LocalTaskPatch,
  type TaskSaveResult,
} from "@ryco/client-runtime/state/tasks";
import {
  fullThreadEntry,
  selectEnvironmentState,
  useStore,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, LocalTaskFile, ScopedThreadRef, ServerConfig } from "@ryco/contracts";
import { LOCAL_TASK_ASSIGNEE_MAX_LENGTH, LOCAL_TASK_MAX_LINKS } from "@ryco/contracts/local-tasks";
import { WS_METHODS } from "@ryco/contracts/rpc";

import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import type { NodeMethodCapability } from "../../connection/nodeMethodCapability.ts";
import type { TaskCaptureInput } from "./model/taskCaptureModel.ts";
import { isCurrentGroupTask } from "./model/taskGroupsModel.ts";
import { offerTaskUndo } from "./model/taskUndo.ts";
import type { TaskRuntime } from "./runtime.ts";
import type { TaskTexts } from "./texts.ts";

type TaskRevision = { readonly taskId: string; readonly revision: number };
type TaskEditCapability = "localTaskThreadGroups" | "localTaskAssignees";

export type TaskGroupEdit =
  | { readonly kind: "add"; readonly ref: ScopedThreadRef }
  | { readonly kind: "up" | "down" | "remove"; readonly key: string };

/**
 * What the Tasks list and the task sheet do to a task, through the machine's
 * one writer: each change shows at once and is rolled back if the node refuses.
 */
export function createTaskActions(deps: {
  readonly runtime: Pick<TaskRuntime, "mobileLocalTaskWriter">;
  readonly newId: () => string;
  /** What it says and asks, in the words of the app. */
  readonly texts: () => TaskTexts;
  /** Identity of the accepted shell on the machine's current socket attempt. */
  readonly readSession: (environmentId: EnvironmentId) => object | null;
  readonly readMethodCapability: (
    environmentId: EnvironmentId,
    method: string,
  ) => Pick<NodeMethodCapability, "allowed">;
  /** What the machine's config says it can do; undefined while it is unknown. */
  readonly readServerConfig: (environmentId: EnvironmentId) =>
    | {
        readonly environment: {
          readonly capabilities: Pick<
            ServerConfig["environment"]["capabilities"],
            TaskEditCapability
          >;
        };
      }
    | null
    | undefined;
  readonly readSharingPrivacy: () => SharingPrivacy;
  readonly reportFailure: (title: string, message: string) => void;
  /** Asks before something goes for good; true only when the person confirmed. */
  readonly confirm: (question: {
    readonly title: string;
    readonly message: string;
    readonly confirmLabel: string;
  }) => Promise<boolean>;
}) {
  const { mobileLocalTaskWriter } = deps.runtime;

  /** A task id the node accepts (`LocalTaskId`: letters, digits, `-` and `_`). */
  function newLocalTaskId(): string {
    return deps.newId();
  }

  /** Shows the tasks at once; `created` says whether the machine took each. */
  function createTasks(
    environmentId: EnvironmentId,
    inputs: ReadonlyArray<TaskCaptureInput>,
  ): ReadonlyArray<{ readonly taskId: string; readonly created: Promise<boolean> }> {
    const writer = mobileLocalTaskWriter(environmentId);
    return inputs.map((input) => {
      const taskId = newLocalTaskId();
      const created = writer.create({
        taskId,
        title: input.title,
        notes: "",
        priority: input.priority,
        dueAt: input.dueAt,
        projectId: input.projectId,
      });
      // Creating takes no links; they follow as the task's first save, queued behind it.
      if (input.links.length > 0) writer.update(taskId, { links: [...input.links] });
      return { taskId, created: created.then((task) => task !== null) };
    });
  }

  const addTasks = (
    environmentId: EnvironmentId,
    inputs: ReadonlyArray<TaskCaptureInput>,
  ): ReadonlyArray<string> => createTasks(environmentId, inputs).map(({ taskId }) => taskId);

  function updateTask(environmentId: EnvironmentId, taskId: string, patch: LocalTaskPatch) {
    mobileLocalTaskWriter(environmentId).update(taskId, patch);
  }

  function canWriteTaskEdit(environmentId: EnvironmentId, capability: TaskEditCapability) {
    return (
      readEnvironmentMutationReady(environmentId) &&
      !!deps.readServerConfig(environmentId)?.environment.capabilities[capability] &&
      deps.readMethodCapability(environmentId, WS_METHODS.serverUpdateLocalTask).allowed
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
    const memberSession = member && deps.readSession(member.environmentId);
    return mobileLocalTaskWriter(environmentId).updateAtRevision(
      { taskId: task.taskId, expectedRevision: task.revision, ...patch },
      () =>
        deps.readSession(environmentId) === session &&
        canWriteTaskEdit(
          environmentId,
          patch.assignee !== undefined ? "localTaskAssignees" : "localTaskThreadGroups",
        ) &&
        (!member ||
          (!!memberSession &&
            deps.readSession(member.environmentId) === memberSession &&
            currentGroupMember(member))),
    );
  }

  async function setTaskAssignee(
    environmentId: EnvironmentId,
    task: TaskRevision,
    label: string,
    session: object,
  ): Promise<TaskSaveResult> {
    if (deps.readSession(environmentId) !== session) return "changed";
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
    const session = deps.readSession(environmentId);
    if (!session) return;
    void saveTaskEdit(environmentId, task, session, patch, member).then((outcome) => {
      if (outcome === "saved") return;
      const t = deps.texts();
      deps.reportFailure(
        t(outcome === "changed" ? "group.changed" : "group.unconfirmed"),
        t("group.checkLatest"),
      );
    });
  }

  function setTaskGroupVisibility(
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
      !deps.readMethodCapability(environmentId, WS_METHODS.serverListLocalTasks).allowed
    )
      return false;
    const summary = fullThreadEntry(
      selectEnvironmentState(useStore.getState(), environmentId).sidebarThreadSummaryById[threadId],
    );
    return visibleTaskThread(ref, summary, deps.readSharingPrivacy());
  }

  /** Write only the owner's task links, never a remote title or a change to the thread. */
  function editTaskGroup(owner: EnvironmentId, task: TaskRevision, edit: TaskGroupEdit): void {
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
    if (target != null)
      saveGroupEdit(owner, task, { links: swapGroupMembers(links, index, target) });
  }

  /** Checks a task off (or reopens it) and offers Undo. */
  function setTaskDone(
    environmentId: EnvironmentId,
    task: { readonly taskId: string; readonly title: string },
    done: boolean,
  ): void {
    updateTask(environmentId, task.taskId, { state: done ? "done" : "todo" });
    offerTaskUndo(
      deps.texts()(done ? "undo.completed" : "undo.reopened", { title: task.title }),
      () => updateTask(environmentId, task.taskId, { state: done ? "todo" : "done" }),
    );
  }

  /** Moves the due day and offers Undo. */
  function setTaskDue(
    environmentId: EnvironmentId,
    task: { readonly taskId: string; readonly title: string; readonly dueAt: string | null },
    dueAt: string | null,
  ): void {
    if (dueAt === task.dueAt) return;
    const previous = task.dueAt;
    updateTask(environmentId, task.taskId, { dueAt });
    offerTaskUndo(deps.texts()(dueAt === null ? "undo.dueRemoved" : "undo.dueChanged"), () =>
      updateTask(environmentId, task.taskId, { dueAt: previous }),
    );
  }

  /**
   * Asks before deleting: the task, its notes and files go for good (its chats
   * stay). Resolves whether it was deleted.
   */
  async function confirmDeleteTask(
    environmentId: EnvironmentId,
    task: { readonly taskId: string; readonly title: string },
  ): Promise<boolean> {
    const t = deps.texts();
    const confirmed = await deps.confirm({
      title: t("ask.deleteTask"),
      message: t("ask.deleteTaskDetail", { title: task.title }),
      confirmLabel: t("words.delete"),
    });
    if (confirmed) void mobileLocalTaskWriter(environmentId).remove(task.taskId);
    return confirmed;
  }

  /** Asks before taking a file off the task. */
  async function confirmRemoveTaskFile(
    environmentId: EnvironmentId,
    taskId: string,
    file: Pick<LocalTaskFile, "fileId" | "name">,
  ): Promise<void> {
    const t = deps.texts();
    const confirmed = await deps.confirm({
      title: t("ask.removeFile"),
      message: t("ask.removeFileDetail", { name: file.name }),
      confirmLabel: t("ask.remove"),
    });
    if (confirmed) await mobileLocalTaskWriter(environmentId).removeFile(taskId, file.fileId);
  }

  return {
    newLocalTaskId,
    createTasks,
    addTasks,
    updateTask,
    setTaskAssignee,
    setTaskGroupVisibility,
    currentGroupMember,
    editTaskGroup,
    setTaskDone,
    setTaskDue,
    confirmDeleteTask,
    confirmRemoveTaskFile,
  };
}

export type TaskActions = ReturnType<typeof createTaskActions>;
