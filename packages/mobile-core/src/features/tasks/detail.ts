import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  collectGroupChats,
  dueAtDayStart,
  dueAtForDay,
  groupChatOptions,
  groupMembers,
  hasTaskLink,
  isThreadGroup,
  retainLocalTaskSnapshot,
  selectLocalTasksEnvironment,
  selectTaskView,
  taskProjectLocked,
  useLocalTasksStore,
  visibleTaskThread,
  type GroupChat,
  type LocalTasksEnvironmentState,
  type LocalTaskView,
  type TaskSaveResult,
} from "@ryco/client-runtime/state/tasks";
import {
  fullThreadEntry,
  selectEnvironmentShellLive,
  selectEnvironmentState,
  useStore,
  type Project,
  type SharingPrivacy,
} from "@ryco/client-runtime/state/threads";
import type { LocalTaskLink } from "@ryco/contracts";
import { EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts/base-schemas";
import {
  LOCAL_TASK_ASSIGNEE_MAX_LENGTH,
  LOCAL_TASK_MAX_FILES,
  LOCAL_TASK_MAX_LINKS,
  LOCAL_TASK_NOTES_MAX_LENGTH,
  LOCAL_TASK_TITLE_MAX_LENGTH,
} from "@ryco/contracts/local-tasks";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, every, subscribeAll } from "../../bridge/source.ts";
import { readEnvironmentMutationReady } from "../../connection/environmentMutationReady.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { classifyPickedDocument } from "../composer/model/draftAttachments.ts";
import type { tasksContract } from "./contract.ts";
import type { PendingTaskFile, PickedTaskFile } from "./fileUploads.ts";
import { cutTaskTitle, dueAtOfChoice } from "./model/taskCaptureModel.ts";
import {
  linkableTaskChats,
  taskChatRows,
  taskLinkRowKey,
  taskLinkRows,
  titleToSave,
} from "./model/taskDetailModel.ts";
import {
  DETAIL_PRIORITIES,
  type LINK_PROMPTS,
  linkFromPrompt,
  NOTES_SAVE_DELAY_MS,
  THREAD_GROUP_CHOICES,
} from "./model/taskDetailText.ts";
import { canEditTaskGroup, isCurrentGroupTask } from "./model/taskGroupsModel.ts";
import { TASK_CHAT_WORDS, type TaskPriority } from "./model/tasksListModel.ts";
import { taskDueChoices } from "./model/tasksListView.ts";
import type { TaskMachine } from "./model/tasksMachinesModel.ts";
import type { TaskGroupEdit } from "./actions.ts";
import { createTaskProjects } from "./slices.ts";
import {
  assigneeProblemText,
  detailNames,
  dueChoiceText,
  dueDayText,
  groupThreadText,
  readAtText,
  taskFileSizeText,
  taskTexts,
  type TaskTexts,
} from "./texts.ts";

type DetailTopic = (typeof tasksContract)["topics"]["detail"];
type DetailValue = TopicValue<DetailTopic>;
type Detail = NonNullable<DetailValue["state"]["task"]>;
type Picked = (typeof tasksContract)["commands"]["addFiles"]["payload"]["Type"]["files"][number];
type Field = "title" | "notes";

export type TasksCore = Pick<PhoneCore, "platform" | "registry" | "settings" | "tasks">;
export interface TaskTarget {
  readonly environmentId: string;
  readonly taskId: string;
}

const CLOCK_MS = 60_000;
const NO_FILES: ReadonlyArray<PendingTaskFile> = [];
const EMPTY_LISTS: DetailValue["lists"] = {
  chats: [],
  links: [],
  files: [],
  groupMembers: [],
  groupSuggestions: [],
};

/** What the sheet itself holds: nothing of it is the task's. */
interface SheetView {
  /** An assignee edit belongs to the revision and the connection it was begun on. */
  readonly assignee: { readonly revision: number; readonly session: object } | null;
  readonly assigneeResult: TaskSaveResult | "saving" | null;
  readonly groupEditor: boolean;
  readonly groupQuery: string;
  /** Text the machine did not take, shown until it does. */
  readonly unsaved: Readonly<Record<Field, string | null>>;
}

type Summaries = ReturnType<typeof selectEnvironmentState>["sidebarThreadSummaryById"];

interface SheetInput extends Record<string, unknown> {
  readonly task: LocalTaskView | undefined;
  readonly environment: LocalTasksEnvironmentState;
  readonly machines: ReadonlyArray<TaskMachine>;
  readonly environments: ReadonlyArray<InboxEnvironment>;
  readonly projects: ReadonlyArray<Project>;
  readonly summaries: Summaries;
  /** Of the connected machines, while the group editor is open. */
  readonly groupChats: ReadonlyMap<string, GroupChat> | null;
  readonly pending: ReadonlyArray<PendingTaskFile>;
  readonly maxFileBytes: number | null;
  readonly view: SheetView;
  readonly privacy: SharingPrivacy;
  readonly nowMs: number;
  readonly t: TaskTexts;
}

/** One task's sheet: what it shows, what was typed on it, and what its controls do. */
function createSheet(core: TasksCore, target: TaskTarget) {
  const { tasks, platform } = core;
  const { actions, files, machines } = tasks;
  const { sharingMode } = core.settings;
  const environmentId = EnvironmentId.make(target.environmentId);
  const { taskId } = target;
  const projectsOf = createTaskProjects();
  const view = createCell<SheetView>({
    assignee: null,
    assigneeResult: null,
    groupEditor: false,
    groupQuery: "",
    unsaved: { title: null, notes: null },
  });
  const change = (next: Partial<SheetView>) => view.write({ ...view.read(), ...next });

  const readTask = () => selectTaskView(useLocalTasksStore.getState(), environmentId, taskId);
  const readEnvironment = () =>
    selectLocalTasksEnvironment(useLocalTasksStore.getState(), environmentId);
  const readSummaries = () =>
    selectEnvironmentState(useStore.getState(), environmentId).sidebarThreadSummaryById;
  const machineOf = (listed: ReadonlyArray<TaskMachine>) =>
    listed.find((machine) => machine.environmentId === environmentId);
  const update = (patch: Parameters<typeof actions.updateTask>[2]) =>
    actions.updateTask(environmentId, taskId, patch);
  const threadReader = (summaries: Summaries, privacy: SharingPrivacy) => (threadId: ThreadId) => {
    const summary = fullThreadEntry(summaries[threadId]);
    return visibleTaskThread(scopeThreadRef(environmentId, threadId), summary, privacy)
      ? summary
      : undefined;
  };

  /* ------------------------------- typed text ------------------------------- */

  /**
   * What the person wrote. "sent" was handed to the writer and never goes out a second time, so
   * a later edit from elsewhere stays. "failed" came back: it stays in the field, and goes out
   * again when the machine is back, the field is left or a chat starts.
   */
  const typed: Record<
    Field,
    | { readonly text: string; readonly state: "typing" | "failed" }
    /** `sent`: the value the task was given for the text. */
    | { readonly text: string; readonly state: "sent"; readonly sent: string }
    | null
  > = { title: null, notes: null };
  const setTyped = (field: Field, next: (typeof typed)[Field]) => {
    const showed = failedText(field);
    typed[field] = next;
    if (failedText(field) !== showed)
      change({ unsaved: { title: failedText("title"), notes: failedText("notes") } });
  };
  const failedText = (field: Field) =>
    typed[field]?.state === "failed" ? typed[field].text : null;
  let notesTimer: ReturnType<typeof setTimeout> | null = null;

  const stopNotesTimer = () => {
    if (notesTimer !== null) clearTimeout(notesTimer);
    notesTimer = null;
  };

  /** Saves what was typed into the field, if the task does not have it. */
  const save = (field: Field): void => {
    const own = typed[field];
    if (field === "notes") stopNotesTimer();
    const task = readTask();
    if (own === null || own.state === "sent" || !task) return;
    // Said once already; it goes out when the machine is back.
    if (own.state === "failed" && !readEnvironmentMutationReady(environmentId)) return;
    const title = field === "title" ? titleToSave(cutTaskTitle(own.text), task.title) : null;
    const sent = field === "notes" ? own.text : (title ?? task.title);
    // First, for a write can fail at once.
    setTyped(field, { text: own.text, state: "sent", sent });
    if (field === "notes" && sent !== task.notes) update({ notes: sent });
    if (title !== null) update({ title });
  };
  const write = (field: Field, text: string): void => {
    setTyped(field, { text, state: "typing" });
    if (field === "title") return;
    stopNotesTimer();
    notesTimer = setTimeout(() => save("notes"), NOTES_SAVE_DELAY_MS);
  };
  const flush = () => {
    save("title");
    save("notes");
  };
  const keepFailed: Parameters<typeof tasks.runtime.onWriteFailed>[0] = (failedOn, operation) => {
    if (failedOn !== environmentId || operation.kind !== "update" || operation.taskId !== taskId)
      return;
    for (const field of ["title", "notes"] as const) {
      const own = typed[field];
      // Not when newer text is on its way already: that one has its own answer.
      if (own?.state === "sent" && operation.patch?.[field] === own.sent)
        setTyped(field, { text: own.text, state: "failed" });
    }
  };
  let wasReady = readEnvironmentMutationReady(environmentId);
  /** What failed while the machine was away goes out once it is back. */
  const followMachine = () => {
    const ready = readEnvironmentMutationReady(environmentId);
    if (ready === wasReady) return;
    wasReady = ready;
    if (!ready) return;
    if (typed.title?.state === "failed") save("title");
    if (typed.notes?.state === "failed") save("notes");
  };

  /* ------------------------------- what it shows ------------------------------- */

  const groupChatsOf = derived(
    (input: {
      readonly machines: ReadonlyArray<TaskMachine>;
      readonly summaries: ReadonlyArray<Summaries | null>;
      readonly projects: ReadonlyArray<ReturnType<typeof selectEnvironmentState>["projectById"]>;
      readonly privacy: SharingPrivacy;
    }) => collectGroupChats(input.machines, input.summaries, input.projects, input.privacy),
  );
  const connectedOf = derived((input: { readonly machines: ReadonlyArray<TaskMachine> }) =>
    input.machines.filter((machine) => machine.groupAccess !== undefined),
  );
  /** Read only while the editor is open; suggestions never ask for a connection. */
  const readGroupChats = (listed: ReadonlyArray<TaskMachine>, privacy: SharingPrivacy) => {
    const connected = connectedOf({ machines: listed });
    const state = useStore.getState();
    return groupChatsOf({
      machines: connected,
      summaries: connected.map((machine) =>
        selectEnvironmentShellLive(state, machine.environmentId)
          ? selectEnvironmentState(state, machine.environmentId).sidebarThreadSummaryById
          : null,
      ),
      projects: connected.map(
        (machine) => selectEnvironmentState(state, machine.environmentId).projectById,
      ),
      privacy,
    });
  };

  const assigneeOf = (
    task: LocalTaskView,
    machine: TaskMachine | undefined,
    editable: boolean,
    { assignee: draft, assigneeResult: result }: SheetView,
    t: TaskTexts,
  ): Detail["assignee"] => {
    if (!task.assignee && (!machine || (!draft && !editable))) return null;
    const saving = result === "saving";
    const stale = result === "changed" || (draft !== null && draft.revision !== task.revision);
    const canSave = editable && !stale && !saving && result !== "unconfirmed";
    return {
      label: task.assignee ?? t("unassigned"),
      detail: t("detail.assignee"),
      canEdit: editable,
      edit:
        draft === null
          ? null
          : {
              text: task.assignee ?? "",
              maxLength: LOCAL_TASK_ASSIGNEE_MAX_LENGTH,
              saving,
              canSave,
              canClear: canSave && !!task.assignee,
              problem: assigneeProblemText(result === "saved" || saving ? null : result, stale, t),
            },
    };
  };

  const dueOf = (task: LocalTaskView, nowMs: number, t: TaskTexts): Detail["due"] => {
    const dayMs = dueAtDayStart(task.dueAt);
    const day = dayMs === null ? null : new Date(dayMs);
    const dueAt = dayMs === null ? null : dueAtForDay(dayMs);
    return {
      label: (task.dueAt === null ? null : dueDayText(task.dueAt, nowMs, t)) ?? t("due.none"),
      choices: taskDueChoices(nowMs)
        .filter((choice) => choice.id !== "none" || task.dueAt !== null)
        .map((choice) => ({
          id: choice.id,
          title: dueChoiceText(choice.id, t),
          selected: dueAt !== null && dueAtOfChoice(choice.id, nowMs) === dueAt,
        })),
      day:
        day === null
          ? null
          : { year: day.getFullYear(), month: day.getMonth() + 1, day: day.getDate() },
    };
  };

  const build = derived((input: SheetInput): DetailValue => {
    const { task, environment, projects, summaries, privacy, view: sheet, t } = input;
    if (!task)
      return {
        state: {
          task: null,
          missing:
            environment.readAt === null
              ? { title: t("empty.loading"), detail: "" }
              : { title: t("missing.title"), detail: t("missing.detail") },
        },
        lists: EMPTY_LISTS,
      };
    const machine = machineOf(input.machines);
    const savedReadAt = environment.saved?.ids.has(taskId) ? environment.saved.readAt : null;
    const readOnly =
      savedReadAt !== null
        ? t("detail.saved", { when: readAtText(savedReadAt) })
        : machine?.reachable
          ? null
          : t("detail.offline", { machine: machine?.label ?? t("detail.itsMachine") });
    const readThread = threadReader(summaries, privacy);
    const done = task.state === "done";
    const chats = taskChatRows(task, readThread, readThread, privacy, detailNames(t));
    const links = taskLinkRows(
      task.links,
      readThread,
      (linkedId) =>
        input.environments.some(
          (candidate) =>
            candidate.environmentId === linkedId &&
            (candidate.connectionState === "connected" ||
              candidate.connectionState === "read-only"),
        ),
      detailNames(t),
    );
    const latest = chats.find((chat) => chat.openable && chat.tone !== "gone");
    const project = projects.find((candidate) => candidate.id === task.projectId);
    const canEditGroup = canEditTaskGroup(machine, environment, task);
    const grouped = isThreadGroup(task);
    const members =
      input.groupChats === null || !grouped
        ? null
        : groupMembers(environmentId, task, input.groupChats);
    const linked = members?.filter(({ index }) => index !== null) ?? [];
    const full = task.links.length >= LOCAL_TASK_MAX_LINKS;
    const suggestions =
      members === null || input.groupChats === null || full
        ? []
        : groupChatOptions(input.groupChats, members, sheet.groupQuery);
    return {
      state: {
        missing: null,
        task: {
          title: sheet.unsaved.title ?? task.title,
          titleMaxLength: LOCAL_TASK_TITLE_MAX_LENGTH,
          notes: sheet.unsaved.notes ?? task.notes,
          notesPlaceholder: t("detail.notesPlaceholder"),
          notesMaxLength: LOCAL_TASK_NOTES_MAX_LENGTH,
          done,
          checkLabel: t(done ? "row.reopen" : "row.complete", { title: task.title }),
          saving: task.creating || task.saving,
          readOnly,
          opens: latest ? { environmentId, threadId: latest.threadId } : null,
          canStart: !done && readOnly === null,
          hint:
            readOnly !== null
              ? null
              : done
                ? t("detail.hintDone")
                : task.files.length > 0
                  ? t("detail.hintFiles")
                  : task.links.length > 0
                    ? t("detail.hint")
                    : null,
          priority: task.priority,
          priorities: DETAIL_PRIORITIES.map((priority) => ({
            priority,
            label: t(`priority.${priority}`),
          })),
          assignee: assigneeOf(
            task,
            machine,
            !!machine?.assignees && readOnly === null && isCurrentGroupTask(environment, task),
            sheet,
            t,
          ),
          due: dueOf(task, input.nowMs, t),
          project: {
            label: project?.name ?? t("noProject"),
            choices: [
              { id: "", title: t("noProject"), selected: task.projectId === null },
              ...projects.map((candidate) => ({
                id: candidate.id,
                title: candidate.name,
                selected: candidate.id === task.projectId,
              })),
            ],
            locked: taskProjectLocked(task, (threadId) => summaries[threadId] !== undefined)
              ? t("detail.projectLocked")
              : null,
          },
          group:
            machine?.groupAccess === "write" && !environment.saved && !environment.truncated
              ? {
                  choice: task.threadGroup ?? "off",
                  choices: THREAD_GROUP_CHOICES.map(({ value }) => ({
                    choice: value,
                    label: t(`group.${value}`),
                  })),
                  detail: t("detail.threadGroup"),
                  canEdit: canEditGroup,
                  editorLabel: !grouped
                    ? null
                    : sheet.groupEditor
                      ? t("detail.hideGroupEditor")
                      : t("detail.showGroupEditor"),
                  editor:
                    members === null
                      ? null
                      : {
                          note:
                            linked.length < members.length ? t("detail.startedChatsStay") : null,
                          full,
                          searchNote: full
                            ? t("detail.linksFull", { count: LOCAL_TASK_MAX_LINKS })
                            : t("detail.suggestions", { machine: machine.label }),
                          emptyNote:
                            full || suggestions.length > 0 ? null : t("detail.noMatchingThreads"),
                        },
                }
              : null,
          chatsTitle:
            chats.length === 1 ? t("words.chat") : t("detail.chats", { count: chats.length }),
          linksNote: t("detail.noLinks"),
          linkPrompts: (["paste", "branch"] as const).map((kind) => ({
            kind,
            menu: t(`link.${kind}.menu`),
            title: t(`link.${kind}.title`),
            message: t(`link.${kind}.message`),
          })),
          linkableChats: linkableTaskChats(
            task,
            Object.values(summaries).flatMap((entry) =>
              entry ? (readThread(entry.id) ?? []) : [],
            ),
          ).map(({ id, title }) => ({ id, title })),
          filesNote: t("detail.noFiles"),
          freeFileSlots: Math.max(
            0,
            LOCAL_TASK_MAX_FILES - task.files.length - input.pending.length,
          ),
          acceptsFiles: input.maxFileBytes !== null,
        },
      },
      lists: {
        chats: chats.map((chat) => ({
          id: chat.key,
          title: chat.title,
          detail: chat.error ?? chat.branch,
          status:
            chat.tone === "gone"
              ? { label: t("chat.gone"), tone: "unavailable" as const }
              : { label: t(`chat.${chat.tone}`), tone: chat.tone },
          linked: chat.linked,
          chat: chat.openable ? { environmentId, threadId: chat.threadId } : null,
        })),
        links: links.map(({ key, kind, label, detail, target: opens }) => ({
          id: key,
          kind: kind === "chats" || kind === "files" ? "url" : kind,
          label,
          detail: detail === label ? null : detail,
          url: opens?.kind === "url" ? opens.url : null,
          chat:
            opens === null || opens.kind === "url"
              ? null
              : {
                  environmentId: opens.kind === "elsewhere" ? opens.environmentId : environmentId,
                  threadId: opens.threadId,
                },
          removeLabel: t("removeLink", { name: label }),
        })),
        files: [
          ...task.files.map((file) => ({
            id: file.fileId as string,
            name: file.name,
            detail: taskFileSizeText(file.sizeBytes),
            state: file.type,
            removeLabel: t("removeLink", { name: file.name }),
          })),
          ...input.pending.map((file) => ({
            id: file.key,
            name: file.name,
            detail:
              file.error ?? t("detail.uploading", { percent: Math.round(file.progress * 100) }),
            state: file.error === null ? ("uploading" as const) : ("failed" as const),
            removeLabel: file.error === null ? null : t("dismissFile", { name: file.name }),
          })),
        ],
        groupMembers: linked.map(({ key, chat }, position) => ({
          id: key,
          ...groupThreadText(chat, t),
          canMoveUp: canEditGroup && position > 0,
          canMoveDown: canEditGroup && position < linked.length - 1,
          moveUpLabel: t("moveUp", { name: groupThreadText(chat, t).title }),
          moveDownLabel: t("moveDown", { name: groupThreadText(chat, t).title }),
          unlinkLabel: t("unlink", { name: groupThreadText(chat, t).title }),
        })),
        groupSuggestions: suggestions.map((chat) => ({
          id: scopedThreadKey(chat.ref),
          ...groupThreadText(chat, t),
          accessibilityLabel: t("group.linkThread", { title: chat.title, machine: chat.machine }),
        })),
      },
    };
  });

  let nowMs = Date.now();
  /** Text no machine has yet: it could not be saved, or its answer is still out. */
  const isWaiting = (): boolean => {
    // Gone with the task, or with its machine.
    if (machineOf(machines.read()) === undefined) return false;
    const task = readTask();
    if (!task) return false;
    return (["title", "notes"] as const).some((field) => {
      const own = typed[field];
      return own?.state === "failed" || (own?.state === "sent" && task.saving);
    });
  };
  /**
   * Saves what was typed on a sheet that is closed. What cannot be saved now is kept, only in
   * memory, for the sheet to show again, and goes out when its machine is back; `onSettled` then.
   */
  const saveAfterClosing = (onSettled: () => void): (() => void) => {
    // Without a connection only this keeps the machine's tasks as they were last read.
    const releaseSnapshot = retainLocalTaskSnapshot(environmentId);
    // Reads them once it is back; a Hub's machine is not asked for.
    const surface = tasks.openSurface();
    surface.show({ environmentIds: [environmentId], priority: null });
    let timer: ReturnType<typeof setTimeout> | null = null;
    const check = () => {
      timer = null;
      if (isWaiting()) return;
      stop();
      onSettled();
    };
    // After whoever says that a write failed, which comes with the change that takes it back.
    const checkSoon = () => {
      timer ??= setTimeout(check, 0);
    };
    const stopListening = subscribeAll(
      [
        (changed) =>
          tasks.runtime.onWriteFailed((...failure) => {
            keepFailed(...failure);
            changed();
          }),
        (changed) =>
          machines.subscribe(() => {
            followMachine();
            changed();
          }),
      ],
      checkSoon,
    );
    const stop = () => {
      if (timer !== null) clearTimeout(timer);
      stopListening();
      surface.close();
      releaseSnapshot();
    };
    flush();
    checkSoon();
    return stop;
  };

  const source: TopicSource<DetailTopic> = {
    read: () => {
      const listed = machines.read();
      const privacy = sharingMode.privacy();
      const sheet = view.read();
      return build({
        task: readTask(),
        environment: readEnvironment(),
        machines: listed,
        environments: tasks.environments.read(),
        projects: projectsOf(environmentId),
        summaries: readSummaries(),
        groupChats: sheet.groupEditor ? readGroupChats(listed, privacy) : null,
        pending: files.pendingFiles.getState().byTask[taskId] ?? NO_FILES,
        maxFileBytes: tasks.maxFileBytes(environmentId),
        view: sheet,
        privacy,
        nowMs,
        t: taskTexts.read(),
      });
    },
    subscribe: (onChange) => {
      const releaseSnapshot = retainLocalTaskSnapshot(environmentId);
      const surface = tasks.openSurface();
      // The sheet's machine comes first of the Hub's while it is open.
      surface.show({ environmentIds: [environmentId], priority: [environmentId] });
      const tick = () => {
        nowMs = Date.now();
        onChange();
      };
      const stop = subscribeAll(
        [
          machines.subscribe,
          view.subscribe,
          sharingMode.subscribe,
          taskTexts.subscribe,
          (changed) => files.pendingFiles.subscribe(changed),
        ],
        onChange,
      );
      const stopFailures = tasks.runtime.onWriteFailed(keepFailed);
      const stopMachine = machines.subscribe(followMachine);
      followMachine();
      const stopClock = every(CLOCK_MS)(tick);
      const stopLifecycle = platform.appLifecycle.subscribe((event) => {
        // The app may not come back: nothing typed waits for it.
        if (event === "background") flush();
        else if (event === "foreground") tick();
      });
      return () => {
        flush();
        stop();
        stopFailures();
        stopMachine();
        stopClock();
        stopLifecycle();
        surface.close();
        releaseSnapshot();
      };
    },
  };

  /* ------------------------------- what it does ------------------------------- */

  const setLinks = (links: ReadonlyArray<LocalTaskLink>) => update({ links: [...links] });
  const addLink = (link: LocalTaskLink): void => {
    const task = readTask();
    if (!task || hasTaskLink(task.links, link)) return;
    if (task.links.length >= LOCAL_TASK_MAX_LINKS) {
      const t = taskTexts.read();
      tasks.reportFailure(
        t("link.full.title"),
        t("link.full.message", { count: LOCAL_TASK_MAX_LINKS }),
      );
      return;
    }
    setLinks([...task.links, link]);
  };
  let savingAssignee = false;

  return {
    source,
    saveAfterClosing,
    write,
    endEditing: (field: Field): string => {
      save(field);
      return failedText(field) ?? readTask()?.[field] ?? "";
    },
    flush,
    update,
    setPriority: (priority: TaskPriority): void => {
      if (readTask()?.priority !== priority) update({ priority });
    },
    setDone: (done: boolean): void => {
      const task = readTask();
      if (task) actions.setTaskDone(environmentId, task, done);
    },
    setDue: (choice: string) => update({ dueAt: dueAtOfChoice(choice, Date.now()) }),
    setDueDay: (year: number, month: number, day: number) =>
      update({ dueAt: dueAtForDay(new Date(year, month - 1, day).getTime()) }),
    setProject: (project: string): void => {
      const task = readTask();
      const summaries = readSummaries();
      if (!task || taskProjectLocked(task, (threadId) => summaries[threadId] !== undefined)) return;
      update({ projectId: project === "" ? null : ProjectId.make(project) });
    },
    editAssignee: (): void => {
      const session = tasks.readSession(environmentId);
      const task = readTask();
      if (session && task)
        change({ assignee: { revision: task.revision, session }, assigneeResult: null });
    },
    cancelAssignee: (): void => {
      if (!savingAssignee) change({ assignee: null });
    },
    saveAssignee: async (text: string): Promise<void> => {
      const { assignee: draft, assigneeResult } = view.read();
      const task = readTask();
      const refused = assigneeResult === "changed" || assigneeResult === "unconfirmed";
      if (!draft || !task || savingAssignee || refused || draft.revision !== task.revision) return;
      savingAssignee = true;
      change({ assigneeResult: "saving" });
      const outcome = await actions
        .setTaskAssignee(environmentId, task, text.replace(/\p{Cc}/gu, " "), draft.session)
        .catch(() => "unconfirmed" as const);
      savingAssignee = false;
      change({ assigneeResult: outcome, ...(outcome === "saved" ? { assignee: null } : {}) });
    },
    setThreadGroup: (choice: "off" | "listed" | "pinned"): void => {
      const task = readTask();
      if (task && canEditTaskGroup(machineOf(machines.read()), readEnvironment(), task))
        actions.setTaskGroupVisibility(environmentId, task, choice);
    },
    toggleGroupEditor: () => change({ groupEditor: !view.read().groupEditor, groupQuery: "" }),
    searchGroupThreads: (groupQuery: string) => change({ groupQuery }),
    editGroup: (id: string, kind: TaskGroupEdit["kind"]): void => {
      const task = readTask();
      const listed = machines.read();
      if (!task || !canEditTaskGroup(machineOf(listed), readEnvironment(), task)) return;
      if (kind !== "add") {
        actions.editTaskGroup(environmentId, task, { kind, key: id });
        return;
      }
      const chat = readGroupChats(listed, sharingMode.privacy()).get(id);
      if (chat) actions.editTaskGroup(environmentId, task, { kind, ref: chat.ref });
    },
    addLink: (kind: keyof typeof LINK_PROMPTS, text: string): void => {
      const answer = linkFromPrompt(kind, text);
      if ("link" in answer) addLink(answer.link);
      else if (text.trim() !== "") {
        const t = taskTexts.read();
        const reason = kind === "branch" ? "noBranch" : "none";
        tasks.reportFailure(t(`link.${reason}.title`), t(`link.${reason}.message`));
      }
    },
    linkChat: (threadId: string) => addLink({ kind: "thread", threadId: ThreadId.make(threadId) }),
    removeLink: (id: string): void => {
      const task = readTask();
      if (task) setLinks(task.links.filter((link, index) => taskLinkRowKey(link, index) !== id));
    },
    addFiles: (picked: ReadonlyArray<Picked>): void => {
      const task = readTask();
      if (!task) return;
      const streamingMaxBytes = tasks.maxFileBytes(environmentId);
      let refused: string | null = null;
      const taken = picked.flatMap((file): PickedTaskFile[] => {
        const kind = classifyPickedDocument({ ...file, fileUploadMaxBytes: streamingMaxBytes });
        if (typeof kind === "object") {
          refused = taskTexts.read()("files.imagesOnly", { name: file.name });
          return [];
        }
        return [
          {
            name: file.name,
            type: file.mimeType,
            size: file.sizeBytes,
            ...tasks.fileTransfer(file.reference, kind === "image"),
          },
        ];
      });
      if (refused !== null) tasks.reportFailure(taskTexts.read()("files.refused"), refused);
      files.addPickedTaskFiles({
        environmentId,
        taskId,
        picked: taken,
        stored: task.files,
        streamingMaxBytes,
      });
    },
    removeFile: async (id: string): Promise<void> => {
      const file = readTask()?.files.find((stored) => stored.fileId === id);
      if (file) await actions.confirmRemoveTaskFile(environmentId, taskId, file);
      else files.dismissPendingTaskFile(taskId, id);
    },
    /** What was typed is saved first: the chat starts with it. */
    startChat: () => {
      flush();
      const task = readTask();
      return task ? { environmentId, taskId, projectId: task.projectId } : null;
    },
    remove: async (): Promise<boolean> => {
      const task = readTask();
      return task ? actions.confirmDeleteTask(environmentId, task) : false;
    },
  };
}

type Sheet = ReturnType<typeof createSheet>;

interface OpenSheet {
  readonly sheet: Sheet;
  subscribers: number;
  /** While nobody shows it and its text is still to be saved. */
  stopSaving: (() => void) | null;
}

/** The open sheets, one per task however often it is shown, and those with text to save. */
export function createTaskSheets(core: TasksCore) {
  const open = new Map<string, OpenSheet>();
  const keyOf = (target: TaskTarget) => JSON.stringify([target.environmentId, target.taskId]);
  const newSheet = (target: TaskTarget): OpenSheet => ({
    sheet: createSheet(core, target),
    subscribers: 0,
    stopSaving: null,
  });
  /** Nobody shows it any more: it lives until its text is saved. */
  const close = (key: string, entry: OpenSheet): void => {
    const last = entry.stopSaving;
    open.set(key, entry);
    entry.stopSaving = entry.sheet.saveAfterClosing(() => {
      entry.stopSaving = null;
      if (open.get(key) === entry) open.delete(key);
    });
    last?.();
  };
  return {
    source: (target: TaskTarget): TopicSource<DetailTopic> => {
      const key = keyOf(target);
      const entry = open.get(key) ?? newSheet(target);
      const { source } = entry.sheet;
      return {
        read: source.read,
        subscribe: (onChange) => {
          entry.subscribers += 1;
          open.set(key, entry);
          // Each takes over before the other lets go: a machine nobody reads is forgotten.
          const stop = source.subscribe(onChange);
          entry.stopSaving?.();
          entry.stopSaving = null;
          return () => {
            entry.subscribers -= 1;
            if (entry.subscribers === 0 && open.get(key) === entry) close(key, entry);
            stop();
          };
        },
      };
    },
    /** Runs a command on the task's sheet; one that comes after the sheet closed saves at once. */
    with: <Result>(target: TaskTarget, run: (sheet: Sheet) => Result): Result => {
      const key = keyOf(target);
      const entry = open.get(key) ?? newSheet(target);
      const result = run(entry.sheet);
      if (entry.subscribers === 0) close(key, entry);
      return result;
    },
  };
}
