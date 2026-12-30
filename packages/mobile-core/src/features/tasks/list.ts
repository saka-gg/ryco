import { refreshLocalTasks } from "@ryco/client-runtime/state/tasks";
import type { SharingPrivacy } from "@ryco/client-runtime/state/threads";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, every, subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import {
  buildMachinePickerModel,
  machinePickerEnvironmentsAmong,
} from "../chats/model/machinePickerModel.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { machineFactsSource, type MachineFactsOf } from "../chats/sources.ts";
import type { tasksContract } from "./contract.ts";
import { createSettlingChecks } from "./model/settlingChecks.ts";
import { dueAtOfChoice } from "./model/taskCaptureModel.ts";
import { DETAIL_PRIORITIES } from "./model/taskDetailText.ts";
import { buildTaskGroups, taskGroupItems } from "./model/taskGroupsModel.ts";
import type { TaskRowModel } from "./model/tasksListModel.ts";
import {
  TASK_LIST_MODES,
  taskDueChoices,
  taskFilterProjects,
  taskListItems,
  tasksListStatus,
  type TaskListMode,
  type TaskListSlice,
  type TasksEmptyText,
} from "./model/tasksListView.ts";
import {
  resolveTaskMachineFilter,
  resolveTaskProjectFilter,
  selectTaskMachine,
  selectTaskProject,
  type TaskMachine,
  type TasksTabState,
} from "./model/tasksMachinesModel.ts";
import { wireRow, type ListItem } from "./rows.ts";
import { createTaskSlices } from "./slices.ts";
import { dueChoiceText, readAtText, taskTexts, type TaskTexts } from "./texts.ts";

type ListTopic = (typeof tasksContract)["topics"]["list"];
type ListValue = TopicValue<ListTopic>;

/** Due labels count calendar days: midnight moves them. */
const CLOCK_MS = 60_000;

interface ListView {
  readonly mode: TaskListMode;
  /** One group is open at a time. */
  readonly expandedGroup: string | null;
  /** Null while nothing is searched. */
  readonly query: string | null;
}

interface ListInput extends Record<string, unknown> {
  readonly machines: ReadonlyArray<TaskMachine>;
  readonly environments: ReadonlyArray<InboxEnvironment>;
  readonly slices: ReadonlyArray<TaskListSlice>;
  readonly tabState: TasksTabState;
  readonly tabStateLoaded: boolean;
  readonly view: ListView;
  readonly settling: ReadonlyMap<string, boolean>;
  readonly factsOf: MachineFactsOf;
  readonly privacy: SharingPrivacy;
  readonly nowMs: number;
  /** A moment of today, the same one all day. */
  readonly dayMs: number;
  readonly t: TaskTexts;
}

/** The machine and the project the list is narrowed to. */
function filterOf(input: Pick<ListInput, "machines" | "slices" | "tabState">) {
  const machine = resolveTaskMachineFilter(input.machines, input.tabState.environmentId);
  const slice =
    input.slices.find((one) => one.machine.environmentId === machine?.environmentId) ?? null;
  return {
    machine,
    slice,
    projectId: slice === null ? null : resolveTaskProjectFilter(input.tabState, slice.projects),
  };
}

function emptyText(empty: TasksEmptyText, t: TaskTexts) {
  switch (empty.kind) {
    case "loading":
      return { title: t("empty.loading"), detail: "" };
    case "unread":
      // The machine's own words.
      return { title: t("empty.unread"), detail: empty.detail };
    case "project":
      return { title: t("empty.project"), detail: t("empty.noneDetail") };
    default:
      return { title: t(`empty.${empty.kind}`), detail: t(`empty.${empty.kind}Detail`) };
  }
}

/** Which machines are away, and what that means for their tasks. */
function offlineText(slices: ReadonlyArray<TaskListSlice>, t: TaskTexts): string {
  const offline = slices.filter((slice) => !slice.machine.reachable);
  const names = offline.map((slice) => slice.machine.label).join(", ");
  const wasRead = offline.some((slice) => slice.environment.readAt !== null);
  return `${t("list.offline", { count: offline.length, names })} ${t(
    wasRead ? "list.offlineRead" : "list.offlineUnread",
  )}`;
}

/** The Tasks tab: every machine's tasks by due day, or the groups of their chats. */
export function createTasksList(
  core: Pick<PhoneCore, "platform" | "registry" | "settings" | "tasks">,
) {
  const { tasks, platform } = core;
  const { actions, machines, tabState } = tasks;
  const { sharingMode } = core.settings;
  const facts = machineFactsSource(core);
  const readSlices = createTaskSlices();
  const view = createCell<ListView>({ mode: "list", expandedGroup: null, query: null });
  // In front once the host says so: the Hub's machines are asked for only then.
  const focused = createCell(false);
  const checks = createSettlingChecks<TaskRowModel>({
    write: (row, done) => actions.setTaskDone(row.environmentId, row, done),
  });
  const change = (next: Partial<ListView>) => view.write({ ...view.read(), ...next });

  let itemsById: ReadonlyMap<string, ListItem> = new Map();
  const itemsOf = derived(
    (
      input: Pick<
        ListInput,
        "machines" | "slices" | "tabState" | "view" | "privacy" | "dayMs" | "t"
      >,
    ): ReadonlyArray<ListItem> => {
      const { machine, projectId } = filterOf(input);
      const filter = {
        environmentId: machine?.environmentId ?? null,
        projectId,
        query: input.view.query ?? "",
      };
      return input.view.mode === "groups"
        ? taskGroupItems(
            buildTaskGroups(input.slices, filter, input.privacy),
            input.view.expandedGroup,
          )
        : taskListItems({
            slices: input.slices,
            filter,
            showMachine: input.machines.length > 1 && machine === null,
            nowMs: input.dayMs,
            showAllDone: input.tabState.showAllDone,
            privacy: input.privacy,
            savedLabel: (readAt) => input.t("row.saved", { when: readAtText(readAt) }),
          }).items;
    },
  );

  const build = derived((input: ListInput): ListValue => {
    const { t } = input;
    const { mode, query } = input.view;
    const filter = filterOf(input);
    const items = itemsOf({
      machines: input.machines,
      slices: input.slices,
      tabState: input.tabState,
      view: input.view,
      privacy: input.privacy,
      dayMs: input.dayMs,
      t,
    });
    itemsById = new Map(items.map((item) => [item.key, item]));
    const picker = buildMachinePickerModel({
      environments: machinePickerEnvironmentsAmong(
        input.environments,
        input.machines.map((machine) => machine.environmentId),
      ),
      selected: filter.machine?.environmentId ?? null,
      factsOf: input.factsOf,
      now: input.nowMs,
      title: t("list.pickerTitle"),
    });
    const projects = taskFilterProjects(input.slices, filter.machine);
    const showMachine = input.machines.length > 1 && filter.machine === null;
    const { empty, ...status } = tasksListStatus({
      machines: input.machines,
      slices: filter.slice === null ? input.slices : [filter.slice],
      groupsOnly: mode === "groups",
      searching: query !== null,
      query: query ?? "",
      projectFiltered: filter.projectId !== null,
      tabStateLoaded: input.tabStateLoaded,
    });
    // Of the machines shown: nothing of them is there to show, not even a saved copy.
    const shown = filter.slice === null ? input.slices : [filter.slice];
    const neverRead = shown.every((slice) => slice.environment.readAt === null);
    const filteredProject = projects.find((project) => project.id === filter.projectId);
    return {
      state: {
        listKey: JSON.stringify([mode, filter.machine?.environmentId ?? null, filter.projectId]),
        mode,
        modes:
          input.machines.length === 0
            ? []
            : TASK_LIST_MODES.map(({ value }) => ({ mode: value, label: t(`mode.${value}`) })),
        machines: picker.rows.map((row) => ({
          id: row.environmentId,
          label: row.label,
          kind: input.factsOf(row.environmentId, row.label).kind,
          tone: row.tone,
          status: row.status,
          detail: row.detail,
        })),
        selectedMachineId: filter.machine?.environmentId ?? null,
        machinesStatus: picker.allStatus,
        machinesDetail: picker.allDetail,
        pickerTitle: picker.title,
        projects: projects.map((project) => ({
          id: projectKey(project.environmentId, project.id),
          title: project.name,
          machine: showMachine ? project.machineLabel : null,
        })),
        selectedProjectId:
          filter.machine === null || filter.projectId === null
            ? null
            : projectKey(filter.machine.environmentId, filter.projectId),
        projectFilterLabel:
          filteredProject === undefined
            ? t("list.filter")
            : t("list.filtered", { name: filteredProject.name }),
        scheduled:
          mode === "groups" || query !== null
            ? null
            : {
                environmentId: filter.machine?.environmentId ?? null,
                projectId: filter.projectId,
              },
        searchPlaceholder: t(mode === "groups" ? "list.searchGroups" : "list.search"),
        ...status,
        offlineNotice: status.offlineNotice === null ? null : offlineText(shown, t),
        groupNotice: status.groupNotice === null ? null : t("list.groupNotice"),
        empty:
          status.loading || items.length > 0
            ? null
            : {
                ...emptyText(empty, t),
                isProblem: empty.variant === "card",
                action:
                  empty.actionLabel !== null
                    ? { kind: "add", label: t("words.addTask") }
                    : input.machines.length === 0
                      ? input.tabStateLoaded
                        ? { kind: "connect", label: t("list.connect") }
                        : null
                      : status.readError !== null || neverRead
                        ? { kind: "retry", label: t("list.retry") }
                        : null,
              },
        dueChoices: taskDueChoices(input.dayMs).map((choice) => ({
          id: choice.id,
          title: dueChoiceText(choice.id, t),
          selected: false,
        })),
        priorities: DETAIL_PRIORITIES.map((priority) => ({
          priority,
          label: t(`priority.${priority}`),
        })),
      },
      lists: { rows: items.map((item) => wireRow(item, input.settling, input.dayMs, t)) },
    };
  });

  // Read at the clock's own pace, so a store change alone never moves it.
  let nowMs = Date.now();
  /** Moves only with the calendar day: what the rows say does not change in between. */
  let dayMs = nowMs;
  const moveClock = () => {
    nowMs = Date.now();
    if (new Date(nowMs).toDateString() !== new Date(dayMs).toDateString()) dayMs = nowMs;
  };
  const readFilter = () => {
    const listed = machines.read();
    return filterOf({ machines: listed, slices: readSlices(listed), tabState: tabState.read() });
  };

  const source: TopicSource<ListTopic> = {
    read: () => {
      const listed = machines.read();
      return build({
        machines: listed,
        environments: tasks.environments.read(),
        slices: readSlices(listed),
        tabState: tabState.read(),
        tabStateLoaded: tabState.isLoaded(),
        view: view.read(),
        settling: checks.read(),
        factsOf: facts.read(),
        privacy: sharingMode.privacy(),
        nowMs,
        dayMs,
        t: taskTexts.read(),
      });
    },
    subscribe: (onChange) => {
      const surface = tasks.openSurface();
      const follow = () => {
        const listed = machines.read();
        const filtered = resolveTaskMachineFilter(listed, tabState.read().environmentId);
        surface.show({
          environmentIds: listed.map((machine) => machine.environmentId),
          // A group is a passive view of connected machines and saved tasks: following a
          // reference must not bring a machine into a live slot.
          priority:
            focused.read() && view.read().mode === "list"
              ? filtered === null
                ? []
                : [filtered.environmentId]
              : null,
        });
        onChange();
      };
      const tick = () => {
        moveClock();
        onChange();
      };
      let stopClock: (() => void) | null = null;
      const onFocus = () => {
        stopClock?.();
        stopClock = focused.read() ? every(CLOCK_MS)(tick) : null;
        if (focused.read()) moveClock();
        follow();
      };
      const stop = subscribeAll([machines.subscribe, view.subscribe, tabState.subscribe], follow);
      const stopRest = subscribeAll(
        [facts.subscribe, checks.subscribe, sharingMode.subscribe, taskTexts.subscribe],
        onChange,
      );
      const stopFocus = focused.subscribe(onFocus);
      const stopLifecycle = platform.appLifecycle.subscribe((event) => {
        if (event === "foreground") tick();
        // The app may not come back.
        else if (event === "background") checks.flush();
      });
      onFocus();
      return () => {
        stop();
        stopRest();
        stopFocus();
        stopLifecycle();
        stopClock?.();
        surface.close();
        // Leaving the list sends the checks still settling at once.
        checks.flush();
      };
    },
  };

  return {
    source,
    readFilter,
    item: (rowId: string) => itemsById.get(rowId) ?? null,
    setFocused: focused.write,
    selectMode: (mode: TaskListMode) => change({ mode }),
    search: (query: string | null) => change({ query }),
    toggleGroup: (rowId: string) => {
      const item = itemsById.get(rowId);
      if (item?.kind === "group") change({ expandedGroup: item.expanded ? null : item.group.key });
    },
    toggleRow: (rowId: string) => {
      const item = itemsById.get(rowId);
      if (item?.kind === "row") checks.toggle(item.row);
    },
    toggleAllDone: () =>
      tabState.update((state) => ({ ...state, showAllDone: !state.showAllDone })),
    selectMachine: (machineId: string | null) =>
      tabState.update((state) => selectTaskMachine(state, machineId)),
    selectProject: (id: string | null) => {
      const target =
        id === null
          ? null
          : readSlices(machines.read())
              .flatMap(({ machine: { environmentId }, projects }) =>
                projects.map((project) => ({ environmentId, projectId: project.id })),
              )
              .find(({ environmentId, projectId }) => projectKey(environmentId, projectId) === id);
      if (target !== undefined) tabState.update((state) => selectTaskProject(state, target));
    },
    setRowDue: (rowId: string, choice: string) => {
      const item = itemsById.get(rowId);
      if (item?.kind === "row" && !item.row.readOnly)
        actions.setTaskDue(item.row.environmentId, item.row, dueAtOfChoice(choice, Date.now()));
    },
    refresh: async (): Promise<void> => {
      // Hub machines not connected now are read once more, one at a time.
      if (view.read().mode === "list") tasks.demand.rereadTaskMachines();
      await Promise.all(
        machines
          .read()
          .filter((machine) => machine.connected)
          .map((machine) => refreshLocalTasks(machine.environmentId)),
      );
    },
  };
}

const projectKey = (environmentId: string, projectId: string) => `${environmentId}:${projectId}`;

export type TasksList = ReturnType<typeof createTasksList>;
