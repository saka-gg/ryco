import { i18n } from "@ryco/client-runtime/i18n";
import { CHAT_PROJECT_LABEL } from "@ryco/client-runtime/state/composer";
import { useStore, type Project } from "@ryco/client-runtime/state/threads";
import { EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts/base-schemas";
import { WorktreeId } from "@ryco/contracts/worktree";
import { mobileShortcutsMessages } from "@ryco/client-runtime/i18n/messages/mobileShortcuts";
import { readEnvironmentServerConfig } from "@ryco/client-runtime/rpc";
import { promptLinkSearchFromParams } from "@ryco/shared/promptLinks";

import { implementFeature, type Feature } from "../../bridge/implement.ts";
import { subscribeAll } from "../../bridge/source.ts";
import type { PhoneCore } from "../../runtime.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import { buildMachinePickerModel } from "../chats/model/machinePickerModel.ts";
import { machineFactsSource, workspaceSource, type MachineFactsOf } from "../chats/sources.ts";
import { UNSTARTED_ENVIRONMENT_ID } from "../composer/unstartedChats.ts";
import { newTaskContract } from "./contract.ts";
import {
  launchAttachmentsLabel,
  launchStepLabel,
  newTaskLaunchKey,
} from "./delivery/newTaskLaunch.ts";
import { createScreenViews } from "../pullRequests/view.ts";
import { createNewTaskForm, isTakenBy, type NewTaskForm } from "./form.ts";
import { openTaskSourceBrowser, taskSourceText, type TaskSourceBrowser } from "./sourceBrowser.ts";
import { createTaskSourceReads } from "./sourceReads.ts";
import {
  NEW_TASK_PREFERENCES_ERROR,
  newProjectDisplayTitle,
  newTaskLocationLabels,
  newTaskWorktreeLabels,
  taskNotice,
} from "./model/newTaskFormModel.ts";
import { machinesForNewTask } from "./model/newTaskModel.ts";

type Topics = (typeof newTaskContract)["topics"];
type FormParams = Topics["form"]["params"]["Type"];
type FormState = Topics["form"]["state"]["Type"];
type LaunchParams = Topics["launch"]["params"]["Type"];
type Reading = ReturnType<NewTaskForm["read"]>;

/** A form outlives a short interruption of its subscription, which a covering screen makes. */
const FORM_GRACE_MS = 1_000;

const refOf = ({ environmentId, threadId }: LaunchParams) =>
  [EnvironmentId.make(environmentId), ThreadId.make(threadId)] as const;

const pullRequestOf = ({ sourcePullRequest, sourceTitle }: FormParams) =>
  sourcePullRequest !== null && /^[1-9]\d*$/.test(sourcePullRequest)
    ? { number: Number(sourcePullRequest), title: sourceTitle }
    : null;

/** The link's parts as the shared parser reads them; null when the screen came from no link. */
const linkOf = ({ prompt, repo, pr, provider, model }: FormParams) =>
  promptLinkSearchFromParams(
    Object.fromEntries(
      Object.entries({ prompt, repo, pr, provider, model }).filter(([, value]) => value !== null),
    ),
  );

const iconOf = (project: Project, environment: InboxEnvironment | undefined) => ({
  environmentId: project.environmentId,
  projectId: project.id,
  revision: project.customAvatarContentHash ?? null,
  readable:
    environment !== undefined &&
    ["connected", "read-only"].includes(environment.connectionState) &&
    readEnvironmentServerConfig(project.environmentId)?.environment.capabilities.projectIcons ===
      true,
});

function machinesOf({ environments, state }: Reading, factsOf: MachineFactsOf) {
  const picker = buildMachinePickerModel({
    environments: machinesForNewTask(environments),
    selected: state.environmentId,
    factsOf,
    now: Date.now(),
  });
  const byId = new Map(environments.map((entry) => [entry.environmentId, entry]));
  return picker.rows.map((row) => ({
    id: row.environmentId,
    label: row.label,
    kind: factsOf(row.environmentId, row.label).kind,
    tone: row.tone,
    status: row.status,
    detail: row.detail,
    selectable: isTakenBy(byId.get(row.environmentId)),
  }));
}

function projectOf(form: Reading): FormState["project"] {
  const { state, chat, project, environment } = form;
  if (chat) {
    return {
      kind: "chat",
      title: CHAT_PROJECT_LABEL,
      hint: "Its own folder on this machine. Turn it into a project any time.",
      icon: null,
    };
  }
  if (project) {
    return { kind: "project", title: project.name, hint: null, icon: iconOf(project, environment) };
  }
  if (state.projectId !== null) {
    return { kind: "none", title: "Choose project", hint: null, icon: null };
  }
  const title = newProjectDisplayTitle({
    title: state.newProjectTitle,
    path: state.newProjectPath,
  });
  return { kind: "new", title, hint: null, icon: null };
}

function locationOf(form: Reading): FormState["location"] {
  const { state, chat, project, worktree, currentBranch } = form;
  const { worktree: selection, newBranch, baseBranch, source } = state;
  if (chat) return null;
  const t = taskSourceText();
  const { location: label, branch } = newTaskLocationLabels({
    selection,
    worktree,
    baseBranch,
    currentBranch,
  });
  const kinds = { local: "root", new: "new-worktree", existing: "worktree" } as const;
  return {
    kind: kinds[selection.kind],
    worktreeId: selection.kind === "existing" ? selection.worktreeId : null,
    label: source ? t("location", { source: source.label }) : label,
    branch: source ? null : branch,
    newBranch,
    baseBranch,
    basePlaceholder: currentBranch ?? "Current branch (HEAD)",
    rootDetail: currentBranch ? `On ${currentBranch}` : "Use the current checkout",
    source: source && {
      label: source.label,
      detail: t(state.starting ? "creating" : "locationDetail"),
      busy: state.starting,
    },
    sourceEntry: project
      ? { title: t(source ? "change" : "entry"), detail: t("entryDetail") }
      : null,
  };
}

function noticesOf({ state, usageFallback }: Reading): FormState["notices"] {
  const notices: Array<FormState["notices"][number]> = [];
  if (state.task !== null) {
    notices.push({ id: "task", text: state.task.title, isError: false, ...taskNotice() });
  }
  if (state.preferences === "failed") {
    notices.push({
      id: "preferences",
      title: null,
      text: NEW_TASK_PREFERENCES_ERROR,
      isError: true,
      action: "Reload project defaults",
      dismissable: false,
    });
  }
  if (usageFallback) {
    notices.push({
      id: "usage-limit",
      title: usageFallback.title,
      text: usageFallback.description,
      isError: false,
      action: usageFallback.action?.label ?? null,
      dismissable: true,
    });
  }
  if (state.linkNotice !== null) {
    notices.push({
      id: "link",
      title: "Prompt from a link",
      text: state.linkNotice,
      isError: false,
      action: null,
      dismissable: true,
    });
  }
  if (state.shareNotice) {
    const t = i18n.translator(i18n.getSnapshot(), mobileShortcutsMessages);
    notices.push({
      id: "share",
      title: t(state.shareNotice === "gone" ? "share.goneTitle" : "share.waitsTitle"),
      text: t(state.shareNotice === "gone" ? "share.gone" : "share.waits"),
      isError: false,
      action: null,
      dismissable: true,
    });
  }
  return notices;
}

function formValue(form: Reading, factsOf: MachineFactsOf) {
  const { state, environments, projects, projectWorktrees, environment, chat, project } = form;
  const machines = machinesOf(form, factsOf);
  const byId = new Map(environments.map((entry) => [entry.environmentId, entry]));
  return {
    state: {
      hasMachines: environments.length > 0,
      composerEnvironmentId: UNSTARTED_ENVIRONMENT_ID,
      title: chat ? "New Chat" : "New Task",
      machine: machines.find((machine) => machine.id === state.environmentId) ?? null,
      project: projectOf(form),
      location: locationOf(form),
      newProject:
        chat || project || state.projectId !== null
          ? null
          : {
              prompt: `Enter the workspace path on ${environment?.label ?? "the selected node"}.`,
              path: state.newProjectPath,
              title: state.newProjectTitle,
              titlePlaceholder: newProjectDisplayTitle({ title: "", path: state.newProjectPath }),
            },
      // The chat of a task on the Tasks page works in a project.
      offersChat: form.chatsAvailable && state.task === null,
      notices: noticesOf(form),
      started: state.started,
    },
    lists: {
      machines,
      projects: projects.map((entry) => ({
        id: `${entry.environmentId}:${entry.id}`,
        icon: iconOf(entry, byId.get(entry.environmentId)),
        title: entry.name,
        machine: byId.get(entry.environmentId)?.label ?? "",
        selected: entry === project,
        selectable: isTakenBy(byId.get(entry.environmentId)),
      })),
      worktrees: projectWorktrees.map((entry) => ({
        id: entry.id,
        ...newTaskWorktreeLabels(entry),
      })),
    },
  };
}

export function newTaskFeature(core: PhoneCore): Feature {
  const { composer, preferences, newTaskLaunches: launches } = core;
  const workspace = workspaceSource(core);
  const facts = machineFactsSource(core);
  interface Open {
    readonly form: NewTaskForm;
    views: number;
    closing: ReturnType<typeof setTimeout> | null;
  }
  const forms = new Map<string, Open>();
  const browsers = createScreenViews<TaskSourceBrowser>();
  const sourceReads = createTaskSourceReads(
    (environmentId) => core.pullRequests.supervisor.read(environmentId)?.client ?? null,
  );

  /** The screen's form, opened with its first subscription. */
  function open(params: FormParams): Open {
    const { formId } = params;
    const known = forms.get(formId);
    if (known) return known;
    const { environmentId, projectId, worktreeId, editLaunchKey, chat, localTaskId } = params;
    const form = createNewTaskForm(
      { composer, preferences, launches, workspace, tasks: core.tasks.runtime },
      {
        formId,
        launch: {
          environmentId: environmentId === null ? null : EnvironmentId.make(environmentId),
          projectId: projectId === null ? null : ProjectId.make(projectId),
          worktreeId: worktreeId === null ? null : WorktreeId.make(worktreeId),
        },
        chat,
        editLaunchKey,
        localTaskId,
        link: linkOf(params),
        pullRequest: pullRequestOf(params),
      },
    );
    const opened: Open = { form, views: 0, closing: null };
    forms.set(formId, opened);
    return opened;
  }

  function leave(formId: string, opened: Open): void {
    opened.views -= 1;
    if (opened.views > 0) return;
    opened.closing = setTimeout(() => {
      forms.delete(formId);
      opened.form.close();
    }, FORM_GRACE_MS);
  }

  /** Nothing about a task changes once it is on its way. */
  const isOpen = (form: NewTaskForm) => {
    const { started, starting } = form.read().state;
    return started === null && !starting;
  };

  /** A command for a form that is gone changes nothing. */
  const onForm = (formId: string, act: (form: NewTaskForm) => boolean) => {
    const form = forms.get(formId)?.form;
    return { done: form !== undefined && isOpen(form) && act(form) };
  };

  return implementFeature(newTaskContract, {
    topics: {
      form: (params) => {
        const { form } = open(params);
        return {
          read: () => formValue(form.read(), facts.read()),
          subscribe: (onChange) => {
            const opened = open(params);
            opened.views += 1;
            if (opened.closing !== null) clearTimeout(opened.closing);
            opened.closing = null;
            const stop = subscribeAll(
              [opened.form.subscribe, facts.subscribe, i18n.subscribe],
              onChange,
            );
            return () => {
              stop();
              leave(params.formId, opened);
            };
          },
        };
      },
      sources: ({ formId }) => ({
        read: () => {
          const browser = browsers.get(formId);
          if (browser === undefined) throw new Error("The source picker is not open.");
          return browser.read();
        },
        subscribe: (onChange) =>
          browsers.hold(
            formId,
            () => {
              const form = forms.get(formId)?.form;
              if (form === undefined) throw new Error("The New Task form is not open.");
              return openTaskSourceBrowser(core, sourceReads, form);
            },
            onChange,
          ),
      }),
      launch: (params) => ({
        read: () => {
          const ref = refOf(params);
          const view = launches.view(...ref);
          return {
            state: {
              card: view && {
                prompt: view.prompt,
                attachments: launchAttachmentsLabel(view),
                title: view.title,
                status: view.statusLabel,
                waiting: view.queued,
                steps: view.steps.map((step) => ({
                  id: step.id,
                  label: launchStepLabel(step),
                  status: step.status,
                })),
                failure: view.failureMessage,
                canRetry: view.canRetry,
                editKey: view.canEdit ? newTaskLaunchKey(...ref) : null,
                canRemove: view.canRemove,
              },
            },
            lists: {},
          };
        },
        subscribe: (onChange) =>
          subscribeAll([launches.subscribe, (changed) => useStore.subscribe(changed)], onChange),
      }),
      waiting: () => ({
        read: () => ({
          state: {},
          lists: { rows: launches.waiting().map(({ key, ...row }) => ({ id: key, ...row })) },
        }),
        subscribe: launches.subscribe,
      }),
    },
    commands: {
      selectMachine: async ({ formId, environmentId }) =>
        onForm(formId, (form) => form.selectMachine(EnvironmentId.make(environmentId))),
      selectProject: async ({ formId, project }) =>
        onForm(formId, (form) =>
          form.selectProject(
            project && {
              environmentId: EnvironmentId.make(project.environmentId),
              projectId: ProjectId.make(project.projectId),
            },
          ),
        ),
      selectChat: async ({ formId }) => onForm(formId, (form) => form.selectChat()),
      selectLocation: async ({ formId, kind, worktreeId }) =>
        onForm(formId, (form) => {
          switch (kind) {
            case "root":
              return form.chooseLocation({ kind: "local" });
            case "new-worktree":
              return form.chooseLocation({ kind: "new" });
            case "worktree":
              return (
                worktreeId !== null &&
                form.chooseLocation({ kind: "existing", worktreeId: WorktreeId.make(worktreeId) })
              );
          }
        }),
      showSourceKind: async ({ formId, kind }) => {
        browsers.get(formId)?.showKind(kind);
        return {};
      },
      searchSources: async ({ formId, query }) => {
        browsers.get(formId)?.search(query);
        return {};
      },
      refreshSources: async ({ formId }) => {
        await browsers.get(formId)?.refresh();
        return {};
      },
      pickSource: async ({ formId, id }) =>
        onForm(formId, () => browsers.get(formId)?.pick(id) ?? false),
      setField: async ({ formId, field, text }) => {
        onForm(formId, (form) => {
          form.write(FIELDS[field], text);
          return true;
        });
        return {};
      },
      answerNotice: async ({ formId, notice, accept }) => {
        onForm(formId, (form) => {
          if (notice === "preferences") form.reloadPreferences();
          else if (notice === "link") form.dismissLinkNotice();
          else if (notice === "task") form.unlinkTask();
          else if (notice === "share") form.dismissShareNotice();
          else form.answerUsageFallback(accept);
          return true;
        });
        return {};
      },
      // A form whose screen has gone would take the share with it.
      receiveShare: async ({ formId, share }) =>
        (forms.get(formId)?.views ?? 0) > 0
          ? onForm(formId, (form) => form.receiveShare(share))
          : { done: false },
      retryLaunch: async (payload) => ({
        done: launches.retry(newTaskLaunchKey(...refOf(payload))),
      }),
      removeLaunch: async (payload) => ({
        done: launches.remove(newTaskLaunchKey(...refOf(payload))),
      }),
    },
  });
}

const FIELDS = {
  "new-branch": "newBranch",
  "base-branch": "baseBranch",
  "project-path": "newProjectPath",
  "project-title": "newProjectTitle",
} as const;
