import type { EnvironmentId, ProjectId } from "@ryco/contracts";
import { ProjectId as ProjectIdSchema } from "@ryco/contracts/base-schemas";

import type { TopicSource, TopicValue } from "../../bridge/implement.ts";
import { createCell, derived, subscribeAll } from "../../bridge/source.ts";
import type { tasksContract } from "./contract.ts";
import type { TasksCore } from "./detail.ts";
import type { TasksList } from "./list.ts";
import {
  CAPTURE_PRIORITIES,
  CAPTURE_TEXT_MAX_LENGTH,
  dueAtOfChoice,
  taskCaptureChoices,
  readTaskCapture,
} from "./model/taskCaptureModel.ts";
import type { TaskPriority } from "./model/tasksListModel.ts";
import {
  rememberCapture,
  resolveCaptureMachine,
  resolveCaptureProject,
} from "./model/tasksMachinesModel.ts";
import { createTaskProjects } from "./slices.ts";
import { dueChoiceText, dueDayText, taskTexts, type TaskTexts } from "./texts.ts";

type CaptureTopic = (typeof tasksContract)["topics"]["capture"];
type CaptureValue = TopicValue<CaptureTopic>;

interface Draft {
  readonly environmentId: EnvironmentId | null;
  readonly text: string;
  readonly projectId: ProjectId | null;
  readonly dueAt: string | null;
  readonly priority: TaskPriority;
  readonly added: number;
}

type CaptureAnswer = (typeof tasksContract)["commands"]["captureAdd"]["result"]["Type"];

const refused = (text: string): CaptureAnswer => ({ added: false, opens: null, restore: text });

/** The quick capture opened from the list: it starts on the machine and project shown there. */
function createCapture(core: TasksCore, list: Pick<TasksList, "readFilter">) {
  const { tasks } = core;
  const { machines, tabState, actions } = tasks;
  const projectsOf = createTaskProjects();
  const filter = list.readFilter();
  const requested = filter.machine?.environmentId ?? null;
  const projectOn = (environmentId: EnvironmentId) =>
    resolveCaptureProject(
      tabState.read(),
      environmentId,
      projectsOf(environmentId),
      requested === environmentId ? filter.projectId : undefined,
    );
  const start = resolveCaptureMachine(machines.read(), [
    requested,
    tabState.read().environmentId,
    tabState.read().captureEnvironmentId,
  ]);
  const environmentId = start === null || start === "unavailable" ? null : start.environmentId;
  const draft = createCell<Draft>({
    environmentId,
    text: "",
    projectId: environmentId === null ? null : projectOn(environmentId),
    dueAt: null,
    priority: "normal",
    added: 0,
  });
  const change = (next: Partial<Draft>) => draft.write({ ...draft.read(), ...next });
  /** Its sheet opens in place of the capture: nothing more is added. */
  let closing = false;

  const captureDraft = (current: Draft) => ({
    ...current,
    projects: projectsOf(current.environmentId).map((project) => ({
      projectId: project.id,
      name: project.name,
    })),
  });

  const build = derived(
    (input: {
      readonly draft: Draft;
      readonly projects: ReturnType<typeof projectsOf>;
      readonly machines: ReturnType<typeof machines.read>;
      readonly t: TaskTexts;
    }): CaptureValue => {
      const { t } = input;
      const current = captureDraft(input.draft);
      const choices = taskCaptureChoices(current, Date.now());
      const reachable = input.machines.filter((machine) => machine.reachable);
      return {
        state: {
          isUnavailable: current.environmentId === null,
          placeholder: t(current.added > 0 ? "capture.another" : "capture.new"),
          maxLength: CAPTURE_TEXT_MAX_LENGTH,
          canAdd: choices.canAdd,
          machine:
            input.machines.find((machine) => machine.environmentId === current.environmentId)
              ?.label ?? t("words.machine"),
          machines:
            reachable.length > 1
              ? reachable.map((machine) => ({
                  id: machine.environmentId,
                  title: machine.label,
                  selected: machine.environmentId === current.environmentId,
                }))
              : [],
          project: choices.projectName,
          projects:
            current.projects.length === 0
              ? []
              : [
                  { id: "", title: t("noProject"), selected: choices.projectId === null },
                  ...current.projects.map((project) => ({
                    id: project.projectId,
                    title: project.name,
                    selected: project.projectId === choices.projectId,
                  })),
                ],
          due:
            choices.dueAt === null
              ? t("words.due")
              : (dueDayText(choices.dueAt, Date.now(), t) ?? t("words.due")),
          hasDue: choices.dueAt !== null,
          dueChoices: choices.dueChoices.map((choice) => ({
            ...choice,
            title: dueChoiceText(choice.id, t),
          })),
          priority: current.priority,
          priorityLabel:
            current.priority === "normal" ? t("words.priority") : t(`priority.${current.priority}`),
          priorities: CAPTURE_PRIORITIES.map((priority) => ({
            priority,
            label: t(`priority.${priority}`),
          })),
          added: current.added === 0 ? null : t("capture.added", { count: current.added }),
        },
        lists: {},
      };
    },
  );

  const source: TopicSource<CaptureTopic> = {
    read: () => {
      const current = draft.read();
      return build({
        draft: current,
        projects: projectsOf(current.environmentId),
        machines: machines.read(),
        t: taskTexts.read(),
      });
    },
    subscribe: (onChange) => {
      if (environmentId === null) {
        const t = taskTexts.read();
        tasks.reportFailure(t("capture.noMachine"), t("capture.noMachineDetail"));
        return () => undefined;
      }
      const surface = tasks.openSurface();
      // Hub machines connect while it is open, the chosen one first, so they can take the task.
      const follow = () => {
        const chosen = draft.read().environmentId;
        surface.show({
          environmentIds: machines.read().map((machine) => machine.environmentId),
          priority: chosen === null ? [] : [chosen],
        });
        onChange();
      };
      const stop = subscribeAll([machines.subscribe, draft.subscribe, taskTexts.subscribe], follow);
      follow();
      return () => {
        stop();
        surface.close();
      };
    },
  };

  return {
    source,
    setText: (text: string) => change({ text }),
    setMachine: (id: string): void => {
      const machine = machines
        .read()
        .find((candidate) => candidate.reachable && candidate.environmentId === id);
      if (!machine || machine.environmentId === draft.read().environmentId) return;
      change({
        environmentId: machine.environmentId,
        projectId: projectOn(machine.environmentId),
      });
    },
    setProject: (id: string) => change({ projectId: id === "" ? null : ProjectIdSchema.make(id) }),
    setDue: (id: string) => change({ dueAt: dueAtOfChoice(id, Date.now()) }),
    setPriority: (priority: TaskPriority) => change({ priority }),
    /** `restore` is what could not be added, for the field to hold again. */
    add: async (text: string, openDetails: boolean): Promise<CaptureAnswer> => {
      const current = captureDraft({ ...draft.read(), text });
      const target = current.environmentId;
      if (closing || target === null) return refused(text);
      if (!machines.read().find((machine) => machine.environmentId === target)?.reachable) {
        const t = taskTexts.read();
        tasks.reportFailure(t("failed.create"), t("capture.offline"));
        return refused(text);
      }
      const lines = readTaskCapture(current, { single: openDetails, links: [] }, Date.now());
      const inputs = lines.map(({ input }) => input);
      if (inputs.length === 0) return refused(text);
      const created = actions.createTasks(target, inputs);
      tabState.update((state) =>
        rememberCapture(state, target, inputs.at(-1)?.projectId ?? current.projectId),
      );
      const first = created[0]?.taskId;
      if (openDetails && first !== undefined) {
        closing = true;
        return {
          added: true,
          opens: { environmentId: target, taskId: first },
          restore: null,
        };
      }
      const typed = draft.read();
      // What was typed since is the next task.
      change({
        text: typed.text === text ? "" : typed.text,
        added: typed.added + inputs.length,
      });
      const failed = await Promise.all(created.map((task) => task.created)).then((taken) =>
        lines.filter((_, index) => !taken[index]),
      );
      if (failed.length === 0) return { added: true, opens: null, restore: null };
      const now = draft.read();
      change({ added: now.added - failed.length });
      return failed.length === inputs.length
        ? refused(text)
        : {
            added: true,
            opens: null,
            restore: failed.map(({ line }) => line).join("\n"),
          };
    },
  };
}

type Capture = ReturnType<typeof createCapture>;

/** The captures on screen, each by the id the host named it with. */
export function createTaskCaptures(core: TasksCore, list: Pick<TasksList, "readFilter">) {
  const open = new Map<string, Capture>();
  return {
    source: (captureId: string): TopicSource<CaptureTopic> => {
      const capture = open.get(captureId) ?? createCapture(core, list);
      return {
        read: capture.source.read,
        subscribe: (onChange) => {
          open.set(captureId, capture);
          const stop = capture.source.subscribe(onChange);
          return () => {
            stop();
            open.delete(captureId);
          };
        },
      };
    },
    /** Undefined once it is closed. */
    read: (captureId: string): Capture | undefined => open.get(captureId),
  };
}
