import { i18n } from "@ryco/client-runtime/i18n";
import { mobileShortcutsMessages } from "@ryco/client-runtime/i18n/messages/mobileShortcuts";
import { PROMPT_LINK_LOOKUP_WAIT_MS } from "@ryco/client-runtime/promptLinks";
import {
  getEnvironmentServerConfigsSnapshot,
  readEnvironmentServerConfig,
  subscribeEnvironmentServerConfigs,
} from "@ryco/client-runtime/rpc";
import { mobileTaskSourceMessages } from "@ryco/client-runtime/i18n/messages/mobileTaskSource";
import {
  pullRequestWorktreeSource,
  resolveChatsAvailability,
  worktreeSourceIntent,
  type DraftWorktreeSource,
} from "@ryco/client-runtime/state/composer";
import {
  initialDraftModelSelection,
  readEffectiveProjectPreferences,
} from "@ryco/client-runtime/state/settings";
import {
  nextFreeTaskBranch,
  selectLocalTasksEnvironment,
  selectTaskView,
  useLocalTasksStore,
} from "@ryco/client-runtime/state/tasks";
import { scopedThreadKey, scopeThreadRef } from "@ryco/client-runtime/scoped";
import {
  selectEnvironmentState,
  usageLimitNoticePresentation,
  useStore,
  type Project,
  type Thread,
} from "@ryco/client-runtime/state/threads";
import { draftProjectCopiesByEnvironment } from "@ryco/client-runtime/state/workspace";
import type {
  AgentTokenMode,
  EnvironmentApi,
  EnvironmentId,
  ModelSelection,
  ServerConfig,
} from "@ryco/contracts";
import { ProjectId, ThreadId } from "@ryco/contracts/base-schemas";
import { WS_METHODS } from "@ryco/contracts/rpc";
import { DEFAULT_AGENT_TOKEN_MODE } from "@ryco/contracts/orchestration";
import { buildTemporaryWorktreeBranchName } from "@ryco/shared/git";
import { excludeChatProjects } from "@ryco/shared/projectKind";

import { derived, subscribeAll } from "../../bridge/source.ts";
import { nodeMethodBlockReason } from "../../connection/nodeRoleAccess.ts";
import type { PreferencesStore } from "../../preferences/preferences.ts";
import type { ProjectEnvironment } from "../chats/model/projectsModel.ts";
import type { workspaceSource } from "../chats/sources.ts";
import type { Composer } from "../composer/composer.ts";
import { attachesInline } from "../composer/model/composerAttachmentBudget.ts";
import type { ComposerBlock } from "../composer/model/composerGate.ts";
import type { PickedFile } from "../composer/attachments.ts";
import {
  UNSTARTED_ENVIRONMENT_ID,
  unstartedChatRef,
  type UnstartedChat,
} from "../composer/unstartedChats.ts";
import { hostReason } from "../pullRequests/presentation.ts";
import { taskChatSeed, type TaskChatSeed } from "../tasks/model/taskChatSeedModel.ts";
import type { TaskRuntime } from "../tasks/runtime.ts";
import { resolveMobileNewTaskTarget, type NewTaskAttempt } from "./delivery/newTaskController.ts";
import { readNewTaskLaunch, readNewTaskLaunchDraftForEdit } from "./delivery/newTaskLaunch.ts";
import { newTaskSourceAttempt } from "./delivery/newTaskSourceStart.ts";
import type { NewTaskLaunches } from "./launches.ts";
import { joinSharedTexts, mergeIncomingShareText } from "./model/incomingShare.ts";
import { newTaskDraftImages, toNewTaskDispatchAttachments } from "./model/newTaskAttachments.ts";
import {
  newTaskAttemptOf,
  newTaskChoicesComplete,
  newTaskDefaultModel,
  newTaskInteractionMode,
  newTaskLaunchDraftOf,
  newTaskPlaceOf,
  newTaskReadiness,
  promptLinkQuestion,
  type NewTaskChoices,
  type NewTaskUsageFallback,
  type NewTaskWorktreeSelection,
} from "./model/newTaskFormModel.ts";
import {
  canQueueNewTaskFor,
  deriveNewTaskDefaults,
  resolveNewTaskProjectChoice,
  type NewTaskLaunchContext,
} from "./model/newTaskModel.ts";
import { keepsTaskLink, type NewTaskTaskLink } from "./model/newTaskTaskLink.ts";
import { validateNodeWorkspacePath, workspaceActionErrorMessage } from "./model/projectActions.ts";
import {
  isMobilePromptLinkLookupSettled,
  mobilePromptLinkDraftAction,
  planMobilePromptLink,
} from "./model/promptLinkModel.ts";
import { watchRepositoryStatus } from "./repositoryWatch.ts";

export interface NewTaskFormDeps {
  readonly composer: Composer;
  readonly preferences: PreferencesStore;
  readonly launches: NewTaskLaunches;
  readonly workspace: ReturnType<typeof workspaceSource>;
  readonly tasks: Pick<TaskRuntime, "retainMobileLocalTasks">;
}

export interface NewTaskFormParams {
  /** Also the id of the chat the task becomes: its files upload for it before it starts. */
  readonly formId: string;
  readonly launch: NewTaskLaunchContext;
  readonly chat: boolean;
  /** A waiting or failed task to write again. */
  readonly editLaunchKey: string | null;
  /** The task of the launch's machine, on its Tasks page, that this starts a chat for. */
  readonly localTaskId: string | null;
  /** What a prompt link asks for, as its query. */
  readonly link: URLSearchParams | null;
  /** The pull request of `launch`'s project to start from. */
  readonly pullRequest?: { readonly number: number; readonly title: string | null } | null;
}

interface FormState extends NewTaskChoices {
  readonly environmentId: EnvironmentId | null;
  /** Null: as the machine's settings say. */
  readonly tokenMode: AgentTokenMode | null;
  readonly preferences: "waiting" | "loading" | "ready" | "failed";
  readonly usageFallback: NewTaskUsageFallback | null;
  readonly linkNotice: string | null;
  /** What the share sheet left is no longer on this phone, or its files do not fit beside others. */
  readonly shareNotice: "gone" | "waits" | null;
  /** The task on the Tasks page this starts a chat for. */
  readonly task: NewTaskTaskLink | null;
  /** The pull request, issue or work item it starts from; its worktree is made when it is sent. */
  readonly source: DraftWorktreeSource | null;
  /** That worktree is being made. */
  readonly starting: boolean;
  readonly started: { readonly environmentId: EnvironmentId; readonly threadId: ThreadId } | null;
}

/** What the share extension or Shortcuts handed over, its files copied into the app. */
export interface IncomingShare {
  readonly note: string;
  readonly texts: ReadonlyArray<string>;
  readonly files: ReadonlyArray<{
    readonly name: string;
    readonly isImage: boolean;
    readonly copy: PickedFile | null;
  }>;
}

export interface ProjectTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
}

const PLACEHOLDER = "What should we do?";

export const isTakenBy = (environment: ProjectEnvironment | undefined) =>
  environment !== undefined &&
  (environment.connectionState === "connected" || canQueueNewTaskFor(environment));

const incomplete = (message: string): ComposerBlock => ({ reason: "incomplete", message });

/**
 * One New Task screen: what is chosen on it, and the chat its composer writes to. The prompt, the
 * attachments, the model and the access live in the composer's own seat, so writing a task is
 * writing a message. Works from creation until `close`.
 */
export function createNewTaskForm(deps: NewTaskFormDeps, params: NewTaskFormParams) {
  const { composer, preferences, launches, workspace } = deps;
  const { apis, drafts, questions, uploads, unstartedChats, newId, newCommandId, newMessageId } =
    composer.services;
  const { editLaunchKey, launch } = params;
  const threadId = ThreadId.make(params.formId);
  const ref = unstartedChatRef(params.formId);
  const createdAt = new Date().toISOString();

  const editedDraft = editLaunchKey === null ? null : readNewTaskLaunchDraftForEdit(editLaunchKey);
  const editedAttempt = editedDraft && editLaunchKey && readNewTaskLaunch(editLaunchKey)?.attempt;

  /** Where a task that waited works, before its machine sent its projects again. */
  const editedPlace = editedAttempt ? newTaskPlaceOf(editedAttempt) : null;

  let state: FormState = {
    environmentId: editedDraft?.environmentId ?? null,
    projectId: editedDraft?.projectId ?? null,
    chat: editedDraft ? editedDraft.chat === true : params.chat,
    newProjectPath: editedDraft?.newProjectPath ?? "",
    newProjectTitle: editedDraft?.newProjectTitle ?? "",
    worktree: editedDraft?.worktree ?? { kind: "local" },
    newBranch: editedDraft?.newBranch ?? "",
    baseBranch: editedDraft?.baseBranch ?? "",
    modelSelection:
      editedDraft?.modelSelection ??
      deriveNewTaskDefaults({ environments: [], projects: [], worktrees: [] }).modelSelection,
    runtimeMode: editedDraft?.runtimeMode ?? "full-access",
    interactionMode: editedDraft?.interactionMode ?? "default",
    tokenMode: editedAttempt ? editedAttempt.tokenMode : null,
    preferences: "waiting",
    usageFallback: null,
    linkNotice: null,
    shareNotice: null,
    task: editedDraft?.task ?? null,
    source: params.pullRequest
      ? pullRequestWorktreeSource(params.pullRequest.number, params.pullRequest.title)
      : null,
    starting: false,
    started: null,
  };
  let closed = false;
  /** What the field held when the screen was closed while its chat was being made. */
  let left: string | null = null;
  let initialized = editedDraft !== null;
  /** Picked by hand: the project's defaults do not change it any more. */
  let modelEdited = editedDraft !== null;
  let locationEdited = editedDraft !== null || state.source !== null;
  let dismissedFallback: string | null = null;

  /** The branch of the chosen project's checkout, followed while the machine answers. */
  const repository = (() => {
    let followed: { readonly api: EnvironmentApi; readonly cwd: string } | null = null;
    let branch: string | null = null;
    let stop: (() => void) | null = null;
    return {
      branch: () => branch,
      follow: (api: EnvironmentApi | undefined, cwd: string | undefined) => {
        if (followed?.api === api && followed?.cwd === cwd) return;
        stop?.();
        stop = null;
        followed = null;
        branch = null;
        if (!api || cwd === undefined) return;
        followed = { api, cwd };
        stop = watchRepositoryStatus(api, cwd, {
          status: (status) => {
            branch = status.refName ?? null;
            unstartedChats.changed();
          },
          // Not a repository, or not readable now: a stream that answers later still tells.
          failure: () => {},
        });
      },
      stop: () => stop?.(),
    };
  })();

  // Chats without a project are never a place to start a task.
  const projectsOf = derived(
    ({ projects }: { readonly projects: ReturnType<typeof workspace.read>["projects"] }) =>
      excludeChatProjects(projects),
  );
  const defaultsOf = derived((input: Omit<Parameters<typeof deriveNewTaskDefaults>[0], "launch">) =>
    deriveNewTaskDefaults({ launch, ...input }),
  );

  /** Everything the screen shows and a command checks, read at once. */
  function read() {
    const { environments, worktrees, threads, ...rest } = workspace.read();
    const projects = projectsOf({ projects: rest.projects });
    const { environmentId } = state;
    const environment = environments.find((entry) => entry.environmentId === environmentId);
    const config = environmentId ? readEnvironmentServerConfig(environmentId) : undefined;
    const editedAway =
      environmentId === editedDraft?.environmentId && environment?.connectionState !== "connected"
        ? editedPlace
        : null;
    const chatsAvailable =
      resolveChatsAvailability(config).available || (!config && editedAway?.chat === true);
    // A machine that cannot hold chats (older, or its chats folder is unusable) gets no chat.
    const chat = state.chat && (chatsAvailable || !config);
    const project = chat
      ? undefined
      : (projects.find(
          (entry) => entry.environmentId === environmentId && entry.id === state.projectId,
        ) ?? (editedAway?.project?.id === state.projectId ? editedAway?.project : undefined));
    const projectWorktrees = project
      ? worktrees.filter(
          (entry) =>
            entry.environmentId === environmentId &&
            entry.projectId === project.id &&
            entry.archivedAt === null,
        )
      : [];
    const { worktree: selection } = state;
    const worktree =
      selection.kind === "existing"
        ? (projectWorktrees.find((entry) => entry.id === selection.worktreeId) ??
          (editedAway?.worktree?.id === selection.worktreeId ? editedAway.worktree : undefined))
        : undefined;
    return {
      state,
      environments,
      projects,
      worktrees,
      threads,
      defaults: defaultsOf({ environments, projects, worktrees }),
      environment,
      config,
      chatsAvailable,
      chat,
      project,
      projectWorktrees,
      worktree,
      currentBranch: project ? repository.branch() : null,
      readiness: newTaskReadiness({
        environment,
        environments,
        settingsReady: config !== undefined && state.preferences === "ready",
        provider: config?.providers.find(
          (entry) => entry.instanceId === state.modelSelection.instanceId,
        ),
      }),
      usageFallback:
        state.usageFallback?.copy.shownForInstanceId === state.modelSelection.instanceId &&
        usageLimitNoticePresentation(
          state.usageFallback.notice,
          preferences.isUsageLimitWarningsEnabled(),
        ) !== "hidden"
          ? state.usageFallback.copy
          : null,
    };
  }
  type Form = ReturnType<typeof read>;

  const providerOf = ({ config }: Form) =>
    config?.providers.find((entry) => entry.instanceId === state.modelSelection.instanceId);
  const tokenModeOf = ({ config }: Form) =>
    state.tokenMode ?? config?.settings.defaultAgentTokenMode ?? DEFAULT_AGENT_TOKEN_MODE;

  /** Why a task cannot start from its pull request, issue or work item now. */
  function sourceBlock({ environment, chat }: Form): ComposerBlock | null {
    if (state.source === null || chat) return null;
    const t = i18n.translator(i18n.getSnapshot(), mobileTaskSourceMessages);
    if (state.starting) return incomplete(t("creating"));
    if (!environment) return incomplete("Choose a machine.");
    const blocked = nodeMethodBlockReason(
      environment,
      WS_METHODS.gitCreateWorktreeForProject,
      t("blocked.action"),
    );
    if (blocked !== null) return incomplete(blocked);
    // Files upload for the chat this phone names; the machine's own one takes them once it is there.
    return drafts.read(key).attachments.some((attachment) => attachment.type === "file")
      ? incomplete(t("blocked.files"))
      : null;
  }

  function blockOf(form: Form): ComposerBlock | null {
    const { readiness, chat, chatsAvailable, project } = form;
    const blockedSource = sourceBlock(form);
    if (blockedSource !== null) return blockedSource;
    if (readiness.blockedReason !== null) {
      return {
        reason: readiness.connected ? "settings" : "no-machine",
        message: readiness.blockedReason,
      };
    }
    // Sent now, it would be a chat of its own, not the task's.
    if (seedsFrom && seed === null && taskPending(seedsFrom.environmentId))
      return incomplete("The task is still loading.");
    // The machine chosen is gone or only to be read, while another one could take the task.
    if (!readiness.connected && !readiness.queueing) return incomplete("Choose a machine.");
    if (
      newTaskChoicesComplete({ ...state, chat, chatsAvailable, hasProject: project !== undefined })
    ) {
      return null;
    }
    if (chat) return incomplete("Connect to this machine once, or choose a project.");
    if (project === undefined) {
      return incomplete(
        state.projectId === null
          ? "Enter the new project's folder first."
          : "Choose a project first.",
      );
    }
    return incomplete("Enter a name for the new branch first.");
  }

  const seat = derived(
    (input: {
      readonly machine: EnvironmentId;
      readonly project: Project | undefined;
      readonly worktree: Form["worktree"];
      readonly modelSelection: ModelSelection;
      readonly runtimeMode: FormState["runtimeMode"];
      readonly interactionMode: FormState["interactionMode"];
      readonly tokenMode: AgentTokenMode;
    }): Thread => ({
      id: threadId,
      environmentId: input.machine,
      codexThreadId: null,
      projectId: input.project?.id ?? ProjectId.make(params.formId),
      title: "",
      modelSelection: input.modelSelection,
      runtimeMode: input.runtimeMode,
      interactionMode: input.interactionMode,
      tokenMode: input.tokenMode,
      session: null,
      messages: [],
      proposedPlans: [],
      error: null,
      createdAt,
      archivedAt: null,
      latestTurn: null,
      branch: input.worktree?.branch ?? null,
      worktreePath: input.worktree?.worktreePath ?? null,
      worktreeId: input.worktree?.id ?? null,
      turnDiffSummaries: [],
      activities: [],
    }),
  );

  const chat: UnstartedChat = {
    read: () => {
      const form = read();
      const { readiness, project, worktree } = form;
      const { modelSelection, runtimeMode, interactionMode } = state;
      return {
        environmentId: state.environmentId,
        thread: seat({
          machine: state.environmentId ?? UNSTARTED_ENVIRONMENT_ID,
          project,
          worktree,
          modelSelection,
          runtimeMode,
          interactionMode: newTaskInteractionMode(providerOf(form), interactionMode).mode,
          tokenMode: tokenModeOf(form),
        }),
        project,
        placeholder: PLACEHOLDER,
        block: blockOf(form),
        queueing: readiness.queueing,
        note: readiness.queueNotice,
        started: state.starting || state.started !== null,
      };
    },
    change: (settings) => {
      if (settings.modelSelection) modelEdited = true;
      update(settings);
    },
    start: async ({ text, attachments }) => {
      if (closed) throw new Error("The task was not started: its screen was closed.");
      const form = read();
      const { environment, project, worktree, readiness } = form;
      // What was ready when it was sent may have gone while its images were read.
      const block = blockOf(form);
      if (block !== null || !environment) {
        throw new Error(block?.message ?? "No verified machine available");
      }
      const choices: NewTaskChoices = { ...choicesOf(state), chat: form.chat };
      if (!form.chat && !project) {
        try {
          validateNodeWorkspacePath(state.newProjectPath);
        } catch (error) {
          throw new Error(workspaceActionErrorMessage("add-project", error), { cause: error });
        }
      }
      const { environmentId } = environment;
      const { task } = state;
      const source = form.chat ? null : state.source;
      const launched = {
        attempt: newTaskAttemptOf({
          environmentId,
          choices,
          project,
          worktree,
          provider: providerOf(form),
          tokenMode: tokenModeOf(form),
          prompt: text,
          attachments: toNewTaskDispatchAttachments({
            attachments,
            getRecord: uploads.engine.get,
            nowMs: Date.now(),
          }),
          createdAt: new Date().toISOString(),
          localTaskId: task?.taskId ?? null,
          ids: {
            projectId: ProjectId.make(newId()),
            projectCommandId: newCommandId(),
            threadId: source ? sourceThreadId(source, form) : threadId,
            threadCommandId: newCommandId(),
            attachCommandId: newCommandId(),
            turnCommandId: newCommandId(),
            messageId: newMessageId(),
          },
        }),
        draft: newTaskLaunchDraftOf(environmentId, choices, {
          prompt: text,
          attachments: newTaskDraftImages(attachments),
          ...(task ? { task } : {}),
        }),
      };
      let { attempt } = launched;
      if (source && project) {
        attempt = await startFrom(source, project, launched);
        carryOver(text, environmentId, attempt.ids.threadId);
      } else if (readiness.queueing) launches.queue(launched);
      else launches.start(launched);
      // The edited task replaces the one it came from, now that it is on its way.
      if (editedDraft && editLaunchKey) launches.remove(editLaunchKey);
      if (closed) return;
      useStore.getState().setActiveEnvironmentId(environmentId);
      update({ started: { environmentId, threadId: attempt.ids.threadId } });
    },
  };

  /** What was written on while the machine made the worktree waits in the chat it was meant for. */
  function carryOver(sent: string, environmentId: EnvironmentId, chatId: ThreadId): void {
    const written = left ?? drafts.read(key).text;
    const more = (written.startsWith(sent) ? written.slice(sent.length) : written).trim();
    if (!more) return;
    drafts.replaceText(scopedThreadKey(scopeThreadRef(environmentId, chatId)), (held) =>
      held.trim() ? `${held}\n\n${more}` : more,
    );
  }

  /**
   * One chat per source: a second try for the same one finds what the machine already made. Never
   * the form's own id, which a task without a source would take after a lost answer.
   */
  const sourceThreads = new Map<string, ThreadId>();
  function sourceThreadId(source: DraftWorktreeSource, { project }: Form): ThreadId {
    const wanted = JSON.stringify([state.environmentId, project?.id, worktreeSourceIntent(source)]);
    const chosen = sourceThreads.get(wanted) ?? ThreadId.make(newId());
    sourceThreads.set(wanted, chosen);
    return chosen;
  }

  /**
   * Has the machine make the source's worktree and the chat in it, then sends the first turn into
   * that chat. It goes on when the screen is closed meanwhile; a failure then asks, since the
   * draft went with the screen.
   */
  async function startFrom(
    source: DraftWorktreeSource,
    project: Project,
    launched: Parameters<NewTaskLaunches["start"]>[0],
  ): Promise<NewTaskAttempt> {
    const t = i18n.translator(i18n.getSnapshot(), mobileTaskSourceMessages);
    const { environmentId, ids } = launched.attempt;
    update({ starting: true });
    try {
      for (;;) {
        try {
          const create = apis.ensure(environmentId).git.createWorktreeForProject;
          if (!create) throw new Error(t("blocked.unavailable"));
          const created = await create({
            projectId: project.id,
            intent: worktreeSourceIntent(source),
            threadId: ids.threadId,
            fetchOrigin: true,
          });
          const attempt = newTaskSourceAttempt(launched.attempt, created.sessionId);
          launches.start({ ...launched, attempt });
          return attempt;
        } catch (cause) {
          const error = new Error(
            hostReason(cause instanceof Error ? cause.message : t("failedDetail")),
            { cause },
          );
          if (!closed) throw error;
          const answer = await questions.ask({
            title: t("lost.title", { source: source.label }),
            message: error.message,
            choices: [
              { id: "retry", label: t("retry"), role: "default" },
              { id: "discard", label: t("lost.discard"), role: "cancel" },
            ],
          });
          if (answer !== "retry") throw error;
        }
      }
    } finally {
      update({ starting: false });
    }
  }

  /* -------------------------- what follows from a change -------------------------- */

  function chooseDefaults({ defaults, environments, projects, threads }: Form): void {
    const { environment, project, worktree } = defaults;
    if (initialized || !environment) return;
    initialized = true;
    const resolved =
      project &&
      resolveMobileNewTaskTarget({
        environmentId: environment.environmentId,
        projectId: project.id,
        projects,
        environments,
        threads,
        overrideEnvironmentId: launch.environmentId ?? null,
      });
    const target = resolved?.status === "resolved" ? resolved.target : null;
    // A number says nothing in another repository.
    const keepsSource = (target?.projectId ?? project?.id) === launch.projectId;
    state = {
      ...state,
      source: keepsSource ? state.source : null,
      environmentId: target?.environmentId ?? environment.environmentId,
      projectId: target?.projectId ?? project?.id ?? null,
      worktree: worktree ? { kind: "existing", worktreeId: worktree.id } : { kind: "local" },
      modelSelection: modelEdited ? state.modelSelection : defaults.modelSelection,
    };
  }

  interface PreferencesRead {
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId | null;
    readonly config: ServerConfig;
  }
  let reading: PreferencesRead | null = null;

  /** The project's own model and workspace, for whatever was not picked by hand. */
  function applyPreferences(
    { environmentId, config }: PreferencesRead,
    effective: Awaited<ReturnType<typeof readEffectiveProjectPreferences>>,
  ): void {
    const { defaults } = read();
    const changes: { -readonly [Key in keyof FormState]?: FormState[Key] } = {
      preferences: "ready",
    };
    if (!modelEdited) {
      const { selection, usageFallback } = newTaskDefaultModel({
        environmentId,
        config,
        effective,
        fallback: defaults.modelSelection,
        favorites: preferences.getPreferencesSnapshot().favorites ?? [],
        runtimeMode: state.runtimeMode,
        interactionMode: state.interactionMode,
        nowMs: Date.now(),
      });
      changes.modelSelection = selection;
      changes.usageFallback = usageFallback?.key === dismissedFallback ? null : usageFallback;
    }
    const opensWorktree =
      defaults.worktree !== null &&
      defaults.worktree.projectId === state.projectId &&
      defaults.worktree.environmentId === environmentId;
    if (effective && !locationEdited && !opensWorktree) {
      changes.worktree = {
        kind: effective.defaultThreadEnvMode.value === "worktree" ? "new" : "local",
      };
      changes.newBranch = buildTemporaryWorktreeBranchName(effective.worktreeBranchPrefix.value);
    }
    update(changes);
  }

  function readPreferences({ readiness, config, chat: isChat }: Form): void {
    const { environmentId } = state;
    const projectId = isChat ? null : state.projectId;
    if (!environmentId || !config || !readiness.connected) {
      reading = null;
      if (state.preferences !== "waiting") state = { ...state, preferences: "waiting" };
      return;
    }
    if (
      reading?.environmentId === environmentId &&
      reading.projectId === projectId &&
      reading.config === config
    ) {
      return;
    }
    const wanted: PreferencesRead = { environmentId, projectId, config };
    reading = wanted;
    state = { ...state, preferences: "loading" };
    void Promise.resolve()
      .then(() =>
        readEffectiveProjectPreferences({
          api: apis.ensure(environmentId),
          config,
          ...(projectId ? { projectId } : {}),
        }),
      )
      .then(
        (effective) => {
          if (reading === wanted && !closed) applyPreferences(wanted, effective);
        },
        () => {
          if (reading === wanted) update({ preferences: "failed" });
        },
      );
  }

  let link = params.link;
  let linkWaitedOut = false;
  const linkTimer =
    link &&
    setTimeout(() => {
      linkWaitedOut = true;
      settle();
    }, PROMPT_LINK_LOOKUP_WAIT_MS);

  /** Fills the task from its link once the machines sent their projects, or the wait ran out. */
  function openLink(form: Form): void {
    if (!link || !initialized) return;
    if (!linkWaitedOut && !isMobilePromptLinkLookupSettled(form.environments)) return;
    const search = link;
    link = null;
    const plan = planMobilePromptLink({
      search,
      projects: form.projects,
      threads: form.threads,
      worktrees: form.worktrees,
      environments: form.environments,
      serverConfigs: getEnvironmentServerConfigsSnapshot(),
      fallbackEnvironmentId: state.environmentId,
    });
    if (plan.kind === "invalid") {
      void questions.ask({
        title: "Could not open the link",
        message: plan.message,
        choices: [{ id: "ok", label: "OK", role: "cancel" }],
      });
      return;
    }
    const draft = drafts.read(key);
    const movesProject =
      plan.target !== null &&
      (plan.target.environmentId !== state.environmentId ||
        plan.target.projectId !== state.projectId);
    // Nothing is sent: the screen shows what the link asked for, and the person sends it.
    const apply = () => {
      if (closed || state.started !== null) return;
      if (plan.target && movesProject) selectProject(plan.target);
      if (plan.target && plan.worktreeId) {
        chooseLocation({ kind: "existing", worktreeId: plan.worktreeId });
      }
      if (plan.modelSelection) chat.change({ modelSelection: plan.modelSelection });
      if (plan.prompt.length > 0) drafts.replaceText(key, () => plan.prompt);
      update({ linkNotice: plan.notice });
    };
    // The person's text, attachments and hand-picked choices never change without asking.
    const action = mobilePromptLinkDraftAction(plan, {
      prompt: draft.text,
      attachments: draft.attachments.length,
      environmentId: state.environmentId,
      projectId: state.projectId,
      worktreeId: state.worktree.kind === "existing" ? state.worktree.worktreeId : null,
      modelSelection: state.modelSelection,
      modelEdited,
      locationEdited,
    });
    if (action !== "ask") {
      apply();
      return;
    }
    const question = promptLinkQuestion(plan);
    void questions
      .ask({
        title: question.title,
        message: question.message,
        choices: [
          { id: "use", label: question.useLabel, role: "default" },
          { id: "keep", label: question.keepLabel, role: "cancel" },
        ],
      })
      .then((choice) => {
        if (choice === "use") apply();
      });
  }

  /** What the task gives its chat, once it was read; its machine's tasks are kept until then. */
  let seed: TaskChatSeed | null = null;
  const seedsFrom =
    editedDraft === null && launch.environmentId && params.localTaskId !== null
      ? { environmentId: launch.environmentId, taskId: params.localTaskId }
      : null;
  let releaseTasks = seedsFrom && deps.tasks.retainMobileLocalTasks(seedsFrom.environmentId);
  /** Its machine is still chosen and has neither listed its tasks nor failed to. */
  function taskPending(environmentId: EnvironmentId): boolean {
    if (state.environmentId !== environmentId) return false;
    const { readAt, error } = selectLocalTasksEnvironment(
      useLocalTasksStore.getState(),
      environmentId,
    );
    return readAt === null && error === null;
  }
  function letTasksGo(): void {
    releaseTasks?.();
    releaseTasks = null;
  }

  /** The task says what its chat starts with and where: a new worktree on its own branch. */
  function seedFromTask(): void {
    if (!seedsFrom || seed !== null || !initialized) return;
    const { environmentId, taskId } = seedsFrom;
    const task = selectTaskView(useLocalTasksStore.getState(), environmentId, taskId);
    if (!task) return;
    const { sidebarThreadSummaryById } = selectEnvironmentState(useStore.getState(), environmentId);
    seed = taskChatSeed(task, (id) => {
      const chat = sidebarThreadSummaryById[id];
      // The text is kept as a draft and outlives a temporary chat.
      return chat === undefined || chat.temporary !== undefined ? null : chat.title;
    });
    const { prompt, title, projectId, branch, baseBranch } = seed;
    locationEdited = true;
    // The task may arrive after the person began to type.
    drafts.replaceText(key, (typed) => (typed.trim() === "" ? prompt : `${prompt}\n\n${typed}`));
    state = {
      ...state,
      worktree: { kind: "new" },
      newBranch: branch,
      baseBranch,
      task: { environmentId, taskId, title, projectId },
    };
  }

  let checkedBranch: string | null = null;
  /**
   * The task's branch may exist in the project already (an earlier chat, a manual checkout):
   * moves past it, once per project, while the field still holds the name filled in for it.
   */
  function moveToFreeBranch({ project, readiness }: Form): void {
    const { environmentId, task, worktree, newBranch } = state;
    if (!seed || !task || !project || !environmentId || !readiness.connected) return;
    if (worktree.kind !== "new" || !newBranch.startsWith("task/")) return;
    const checked = JSON.stringify([environmentId, project.cwd]);
    const api = apis.read(environmentId);
    if (checkedBranch === checked || !api) return;
    checkedBranch = checked;
    const { title, startBranches } = seed;
    void nextFreeTaskBranch(api.vcs, { cwd: project.cwd, title, startBranches }).then((next) => {
      if (next !== null && state.newBranch === newBranch) update({ newBranch: next });
    });
  }

  /** Shared files the draft shows as arriving, until the machine says which files it takes. */
  let sharedFiles: ReadonlyArray<{ readonly id: string; readonly file: PickedFile }> = [];

  const unreadable = (name: string) =>
    i18n.translator(i18n.getSnapshot(), mobileShortcutsMessages)("share.unreadable", { name });

  /** False leaves it where it is, for the next form. */
  function receiveShare(share: IncomingShare | null): boolean {
    if (share === null) {
      update({ shareNotice: "gone" });
      return true;
    }
    // The task is on its way, and what joins now would not go with it.
    if (state.started !== null || composer.attachments.isSending(ref)) return false;
    const { files } = share;
    const sizes = files.map(({ copy }) => copy?.sizeBytes ?? 0);
    // One that is too large for any message is taken by an empty one, which says so.
    if (!composer.attachments.isEmpty(ref) && !composer.attachments.hasRoom(ref, sizes)) {
      update({ shareNotice: "waits" });
      return false;
    }
    const text = joinSharedTexts([share.note, ...share.texts]);
    if (text !== "") drafts.replaceText(key, (current) => mergeIncomingShareText(current, text));
    if (files.length === 0) return true;
    const ids = composer.attachments.begin(
      ref,
      files.map(({ name, isImage }) => ({ name, kind: isImage ? "image" : "file" })),
    );
    const arrived: Array<{ readonly id: string; readonly file: PickedFile }> = [];
    for (const [index, { name, copy }] of files.entries()) {
      const id = ids[index]!;
      if (copy) arrived.push({ id, file: copy });
      else composer.attachments.fail(ref, id, unreadable(name));
    }
    sharedFiles = [...sharedFiles, ...arrived];
    attachShared(read());
    return true;
  }

  /** An image a message carries itself fits every machine; any other file waits for its settings. */
  function attachShared({ config }: Form): void {
    if (sharedFiles.length === 0) return;
    const fits = ({ file }: (typeof sharedFiles)[number]) =>
      config !== undefined || attachesInline(file.mimeType, file.sizeBytes);
    const now = sharedFiles.filter(fits);
    if (now.length === 0) return;
    // First: attaching comes back here through `settle`.
    sharedFiles = sharedFiles.filter((entry) => !fits(entry));
    for (const { id, file } of now) composer.attachments.finish(ref, id, file);
  }

  let machine: EnvironmentId | null = null;
  function moveToMachine(): void {
    const { environmentId } = state;
    if (environmentId === null || environmentId === machine) return;
    machine = environmentId;
    composer.moveUploads(ref, environmentId);
    useStore.getState().setActiveEnvironmentId(environmentId);
  }

  let settling = false;
  /** Brings everything that follows from the choices and from the machines up to date. */
  function settle(): void {
    // Its own writes come back here, and nothing changes any more once the task is sent.
    if (settling || closed || state.started !== null) return;
    settling = true;
    const before = state;
    try {
      chooseDefaults(read());
      moveToMachine();
      seedFromTask();
      const form = read();
      moveToFreeBranch(form);
      repository.follow(
        form.readiness.connected && state.environmentId
          ? apis.read(state.environmentId)
          : undefined,
        form.project?.cwd,
      );
      readPreferences(form);
    } finally {
      settling = false;
    }
    if (seed !== null) letTasksGo();
    if (state !== before) unstartedChats.changed();
    openLink(read());
    attachShared(read());
  }

  function update(changes: Partial<FormState>): void {
    if (closed) return;
    state = { ...state, ...changes };
    settle();
    unstartedChats.changed();
  }

  /* ---------------------------------- the choices --------------------------------- */

  /** Another place to work: what belonged to the last one starts over. */
  function moveTo(place: Pick<FormState, "environmentId" | "projectId"> & { chat?: boolean }) {
    modelEdited = false;
    locationEdited = false;
    reading = null;
    const { task } = state;
    update({
      ...place,
      task: task && keepsTaskLink(task, place) ? task : null,
      preferences: "waiting",
      usageFallback: null,
      modelSelection: initialDraftModelSelection({
        effective: null,
        fallback: read().defaults.modelSelection,
      }),
      source: null,
      worktree: { kind: "local" },
      newBranch: "",
      baseBranch: "",
    });
  }

  function selectMachine(environmentId: EnvironmentId): boolean {
    const { environments, project, projects } = read();
    if (!isTakenBy(environments.find((entry) => entry.environmentId === environmentId))) {
      return false;
    }
    if (environmentId === state.environmentId) return true;
    // Never another machine's project: its own copy, or none chosen.
    const copy = project && draftProjectCopiesByEnvironment(project, projects).get(environmentId);
    moveTo({ environmentId, projectId: copy?.id ?? null });
    return true;
  }

  /** Null is a project that does not exist yet. */
  function selectProject(target: ProjectTarget | null): boolean {
    const { environments, projects } = read();
    const environmentId = target?.environmentId ?? state.environmentId;
    if (!isTakenBy(environments.find((entry) => entry.environmentId === environmentId))) {
      return false;
    }
    if (target && !resolveNewTaskProjectChoice({ target, projects, environments })) return false;
    moveTo({ environmentId, projectId: target?.projectId ?? null, chat: false });
    return true;
  }

  function selectChat(): boolean {
    if (!read().chatsAvailable) return false;
    locationEdited = true;
    update({ chat: true, task: null, source: null, worktree: { kind: "local" } });
    return true;
  }

  function chooseLocation(selection: NewTaskWorktreeSelection): boolean {
    if (
      selection.kind === "existing" &&
      !read().projectWorktrees.some((entry) => entry.id === selection.worktreeId)
    ) {
      return false;
    }
    locationEdited = true;
    update({
      source: null,
      worktree: selection,
      // Without the machine's settings there is no name of its own to propose.
      ...(selection.kind === "new" && state.newBranch.trim() === ""
        ? { newBranch: buildTemporaryWorktreeBranchName() }
        : {}),
    });
    return true;
  }

  function chooseSource(source: DraftWorktreeSource): boolean {
    if (!read().project) return false;
    locationEdited = true;
    update({ source, worktree: { kind: "local" } });
    return true;
  }

  /** A new worktree from this branch. */
  function chooseBranch(baseBranch: string): boolean {
    if (!read().project || !chooseLocation({ kind: "new" })) return false;
    update({ baseBranch });
    return true;
  }

  const key = scopedThreadKey(ref);
  if (editedDraft) {
    drafts.replaceText(key, () => editedDraft.prompt);
    drafts.setAttachments(key, () => editedDraft.attachments);
  }
  // So the outbox cannot start the task while it is being changed.
  const letGo = editedDraft && editLaunchKey ? launches.hold(editLaunchKey) : null;
  const leaveSeat = unstartedChats.open(ref, chat);
  const stopFollowing = subscribeAll(
    [
      workspace.subscribe,
      subscribeEnvironmentServerConfigs,
      preferences.subscribePreferences,
      ...(seedsFrom ? [(changed: () => void) => useLocalTasksStore.subscribe(changed)] : []),
    ],
    settle,
  );
  settle();

  return {
    read,
    subscribe: (listener: () => void): (() => void) =>
      subscribeAll(
        [
          workspace.subscribe,
          subscribeEnvironmentServerConfigs,
          preferences.subscribePreferences,
          unstartedChats.subscribe,
        ],
        listener,
      ),
    selectMachine,
    selectProject,
    selectChat,
    chooseLocation,
    chooseSource,
    chooseBranch,
    write: (
      field: "newBranch" | "baseBranch" | "newProjectPath" | "newProjectTitle",
      text: string,
    ) => {
      if (field === "newBranch") locationEdited = true;
      update({ [field]: text });
    },
    reloadPreferences: () => {
      reading = null;
      settle();
    },
    /** It becomes a plain chat, with everything else on the form as it is. */
    unlinkTask: () => update({ task: null }),
    dismissLinkNotice: () => update({ linkNotice: null }),
    receiveShare,
    dismissShareNotice: () => update({ shareNotice: null }),
    /** Takes the model the notice offers, or leaves everything as it is. */
    answerUsageFallback: (take: boolean) => {
      const { usageFallback } = state;
      if (!usageFallback) return;
      if (take && usageFallback.copy.action) {
        modelEdited = true;
        update({ modelSelection: usageFallback.copy.action.selection, usageFallback: null });
        return;
      }
      dismissedFallback = usageFallback.key;
      update({ usageFallback: null });
    },
    close: () => {
      if (closed) return;
      closed = true;
      if (linkTimer) clearTimeout(linkTimer);
      stopFollowing();
      letTasksGo();
      repository.stop();
      leaveSeat();
      letGo?.();
      if (state.starting) left = drafts.read(key).text;
      composer.forgetChat(ref);
    },
  };
}

const choicesOf = (state: FormState): NewTaskChoices => ({
  chat: state.chat,
  projectId: state.projectId,
  newProjectPath: state.newProjectPath,
  newProjectTitle: state.newProjectTitle,
  worktree: state.worktree,
  newBranch: state.newBranch,
  baseBranch: state.baseBranch,
  modelSelection: state.modelSelection,
  runtimeMode: state.runtimeMode,
  interactionMode: state.interactionMode,
});

export type NewTaskForm = ReturnType<typeof createNewTaskForm>;
