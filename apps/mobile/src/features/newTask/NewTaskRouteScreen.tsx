import {
  initialDraftModelSelection,
  readEffectiveProjectPreferences,
} from "@ryco/client-runtime/state/settings";
import {
  describeNewDraftUsageFallback,
  resolveNodeNewDraftUsageFallback,
  type NewDraftUsageFallbackCopy,
} from "@ryco/client-runtime/state/settings/usageFallback";
import {
  newThreadUsageFallbackNotice,
  usageLimitNoticePresentation,
  type UsageLimitNotice,
} from "@ryco/client-runtime/state/threads";
import { buildTemporaryWorktreeBranchName } from "@ryco/shared/git";
import { excludeChatProjects } from "@ryco/shared/projectKind";
import { KeyboardAvoidingView, useKeyboardState } from "react-native-keyboard-controller";
import { StackActions, type StaticScreenProps, useNavigation } from "@react-navigation/native";
import { PROMPT_LINK_LOOKUP_WAIT_MS } from "@ryco/client-runtime/promptLinks";
import { promptLinkSearchFromParams } from "@ryco/shared/promptLinks";
import { useEffect, useEffectEvent, useMemo, useRef, useState } from "react";
import { Alert, Pressable, ScrollView, TextInput, View } from "react-native";

import {
  CHAT_PROJECT_LABEL,
  worktreeSourceIntent,
  type DraftWorktreeSource,
  getAutoRuntimeModeUnavailableReason,
  normalizeInteractionModeForProviderTarget,
  resolveChatsAvailability,
} from "@ryco/client-runtime/state/composer";
import { newWorktreeBaseBranch } from "@ryco/client-runtime/state/worktree-setup";
import { draftProjectCopiesByEnvironment } from "@ryco/client-runtime/state/workspace";
import { EnvironmentId, ProjectId, type ThreadId } from "@ryco/contracts/base-schemas";
import type { EffectiveProjectPreferences, ServerConfig } from "@ryco/contracts";
import { WS_METHODS } from "@ryco/contracts/rpc";
import type { CreateWorktreeIntent } from "@ryco/contracts/worktree";
import {
  DEFAULT_AGENT_TOKEN_MODE,
  type ModelSelection,
  type RuntimeMode,
  type ProviderInteractionMode,
} from "@ryco/contracts/orchestration";
import { WorktreeId } from "@ryco/contracts/worktree";

import { OverlayPortalScope } from "../../components/OverlayPortal";
import { AppText as Text } from "../../components/AppText";
import { EmptyState } from "../../components/EmptyState";
import { ErrorBanner } from "../../components/ErrorBanner";
import {
  pickComposerAttachmentsFrom,
  readComposerFileBytes,
  type ComposerAttachmentSource,
  type DraftComposerAttachment,
  type DraftComposerFileAttachment,
} from "../../lib/composerFiles";
import {
  composerFileUploadEngine,
  useComposerFileUploadMaxBytes,
  useComposerFileUploadRecords,
} from "../../state/composerFileUpload";
import { newCommandId, newMessageId, newProjectId, newThreadId } from "../../lib/ids";
import { buildModelOptions } from "@ryco/mobile-core/features/composer/model/modelOptions";
import { useThemeColor } from "../../lib/useThemeColor";
import { useEnvironmentServerConfigs } from "../../state/environmentServerConfigs";
import {
  getPreferencesSnapshot,
  isUsageLimitWarningsEnabled,
  usePreferences,
} from "../../state/preferencesStore";
import { useHomeWorkspaceData } from "../../state/homeData";
import { useStore } from "../../state/threadsRuntime";
import { ensureEnvironmentApi, readEnvironmentApi } from "../../connection/environmentApi";
import { nodeMethodBlockReason } from "@ryco/mobile-core/connection/nodeRoleAccess";
import { useHomeEnvironments } from "../home/useHomeEnvironments";
import {
  inferNodeProjectTitle,
  validateNodeWorkspacePath,
} from "@ryco/mobile-core/features/newTask/model/projectActions";
import {
  createNewTaskAttempt,
  resolveMobileNewTaskTarget,
  type NewTaskAttempt,
  type NewTaskProjectContext,
  type NewTaskWorktreeContext,
} from "@ryco/mobile-core/features/newTask/delivery/newTaskController";
import {
  discardNewTaskLaunch,
  queueNewTaskLaunch,
  readNewTaskLaunchDraftForEdit,
  setNewTaskLaunchEditing,
  startNewTaskLaunch,
  type NewTaskLaunchDraft,
} from "@ryco/mobile-core/features/newTask/delivery/newTaskLaunch";
import { createNewTaskLaunchDeps } from "./newTaskLaunchRuntime";
import { startNewTaskFromSource } from "@ryco/mobile-core/features/newTask/delivery/newTaskSourceStart";
import { NewTaskComposer } from "./NewTaskComposer";
import { NewTaskUsageFallbackNotice } from "./NewTaskUsageFallbackNotice";
import { NewTaskContextSheet, type NewTaskWorktreeSelection } from "./NewTaskContextSheet";
import {
  canQueueNewTaskFor,
  deriveNewTaskDefaults,
  resolveNewTaskProjectChoice,
} from "@ryco/mobile-core/features/newTask/model/newTaskModel";
import {
  CLEARED_PROMPT_LINK_PARAMS,
  isMobilePromptLinkLookupSettled,
  mobilePromptLinkDraftAction,
  planMobilePromptLink,
} from "@ryco/mobile-core/features/newTask/model/promptLinkModel";
import { useNewTaskRepository } from "./useNewTaskRepository";
import { sourceLocationLabel } from "@ryco/mobile-core/features/newTask/model/newTaskSourceModel";
import {
  keepsTaskLink,
  nextFreeTaskChatBranch,
  useTaskChatSeed,
  type NewTaskTaskLink,
} from "../tasks/useTaskChatSeed";
import { releaseIncomingShareCopy, takeIncomingShare } from "../sharing/incomingShare";
import { mergeIncomingShareText } from "../sharing/incomingShareModel";
import {
  admitDraftAttachments,
  newTaskAttachmentSendBlock,
  newTaskDraftImages,
  toNewTaskDispatchAttachments,
} from "@ryco/mobile-core/features/newTask/model/newTaskAttachments";

type NewTaskRouteScreenProps = StaticScreenProps<{
  readonly environmentId?: string;
  readonly projectId?: string;
  readonly worktreeId?: string;
  /** A launch whose thread screen chose Edit task: its draft comes back here. */
  readonly editLaunchKey?: string;
  // A prompt link (`ryco://tasks/new?prompt=…`): see `promptLinkModel.ts`.
  readonly prompt?: string | string[];
  readonly repo?: string | string[];
  readonly pr?: string | string[];
  readonly provider?: string | string[];
  readonly model?: string | string[];
  /** `incoming`: what another app shared through the share extension becomes this draft. */
  readonly share?: string | string[];
  /** A task (the user's to-do list) to start this chat for: see `features/tasks/taskChatStart.ts`. */
  readonly localTaskId?: string | string[];
  /** `1`: start a chat without a project (Chats' compose menu). */
  readonly chat?: string | string[];
}>;

/** Why a task that starts from a pull request, issue or Jira item cannot be sent yet. */
function sourceSendBlockReason(input: {
  readonly environment: Parameters<typeof nodeMethodBlockReason>[0] | undefined;
  readonly hasFiles: boolean;
  readonly starting: boolean;
}): string | null {
  if (input.starting) return "Creating the worktree…";
  const blocked = input.environment
    ? nodeMethodBlockReason(
        input.environment,
        WS_METHODS.gitCreateWorktreeForProject,
        "start from a pull request, issue or Jira item",
      )
    : "Choose a machine to start from a pull request, issue or Jira item.";
  if (blocked) return blocked;
  if (input.hasFiles) return "Attach files once the chat has started.";
  return null;
}

/**
 * The worktree (and the thread in it) the node makes for a picked source, under `threadId`: sent
 * again after a lost reply, the node answers with the thread it already made.
 */
async function createSourceWorktree(
  environmentId: EnvironmentId,
  projectId: ProjectId,
  intent: CreateWorktreeIntent,
  threadId: ThreadId,
) {
  const create = readEnvironmentApi(environmentId)?.git.createWorktreeForProject;
  if (!create) throw new Error("Worktree creation is unavailable on this machine.");
  return create({ projectId, intent, threadId, fetchOrigin: true });
}

/** A task for a new project needs a usable path on its machine; a chat or a known project does not. */
function validateNewProjectPath(input: {
  readonly hasProject: boolean;
  readonly chatDraft: boolean;
  readonly newProjectPath: string;
}): void {
  if (input.hasProject || input.chatDraft) return;
  validateNodeWorkspacePath(input.newProjectPath);
}

function firstParam(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

export function NewTaskRouteScreen(props: NewTaskRouteScreenProps) {
  return (
    <OverlayPortalScope>
      <NewTaskContent {...props} />
    </OverlayPortalScope>
  );
}

function NewTaskContent(props: NewTaskRouteScreenProps) {
  const keyboardVisible = useKeyboardState((state) => state.isVisible);
  const navigation = useNavigation();
  const environments = useHomeEnvironments();
  const eligibleEnvironmentIds = useMemo(
    () => new Set(environments.map((environment) => environment.environmentId)),
    [environments],
  );
  const workspace = useHomeWorkspaceData(eligibleEnvironmentIds);
  const { worktrees, threads } = workspace;
  // "No project" chats are never a place to start a task: every default, choice and
  // execution-target variant below reads this chat-free list.
  const projects = excludeChatProjects(workspace.projects);
  const launch = useMemo(() => {
    const environmentId = firstParam(props.route.params?.environmentId);
    const projectId = firstParam(props.route.params?.projectId);
    const worktreeId = firstParam(props.route.params?.worktreeId);
    return {
      environmentId: environmentId ? EnvironmentId.make(environmentId) : null,
      projectId: projectId ? ProjectId.make(projectId) : null,
      worktreeId: worktreeId ? WorktreeId.make(worktreeId) : null,
    };
  }, [props.route.params]);
  const defaults = useMemo(
    () => deriveNewTaskDefaults({ launch, environments, projects, worktrees }),
    [environments, launch, projects, worktrees],
  );
  const resolvedDefaultTarget = useMemo(() => {
    if (!defaults.environment || !defaults.project) return null;
    return resolveMobileNewTaskTarget({
      environmentId: defaults.environment.environmentId,
      projectId: defaults.project.id,
      projects,
      environments,
      threads,
      overrideEnvironmentId: launch.environmentId,
    });
  }, [
    defaults.environment,
    defaults.project,
    environments,
    launch.environmentId,
    projects,
    threads,
  ]);
  const editLaunchKey = firstParam(props.route.params?.editLaunchKey);
  // Read once: the draft a failed launch hands back. The launch itself stays
  // until the edited task is sent, so backing out of the sheet loses nothing;
  // until then it is held, so the outbox cannot start it under the edit.
  const [restored] = useState<NewTaskLaunchDraft | null>(() =>
    editLaunchKey ? readNewTaskLaunchDraftForEdit(editLaunchKey) : null,
  );
  useEffect(() => {
    if (!restored || !editLaunchKey) return;
    setNewTaskLaunchEditing(editLaunchKey, true);
    return () => setNewTaskLaunchEditing(editLaunchKey, false);
  }, [editLaunchKey, restored]);
  const initialized = useRef(restored !== null);
  const modelEdited = useRef(restored !== null);
  const locationEdited = useRef(restored !== null);
  const [preferencesRevision, setPreferencesRevision] = useState(0);
  const [preferencesReady, setPreferencesReady] = useState(false);
  const [preferencesError, setPreferencesError] = useState<string | null>(null);
  const [environmentId, setEnvironmentId] = useState<EnvironmentId | null>(
    restored?.environmentId ?? null,
  );
  const [projectId, setProjectId] = useState<ProjectId | null>(restored?.projectId ?? null);
  // A chat without a project: the node makes its folder on the first send. The project
  // choice is kept underneath, so picking a project again goes back to it.
  const [chatMode, setChatMode] = useState(
    () => restored?.chat ?? firstParam(props.route.params?.chat) === "1",
  );
  const [worktreeSelection, setWorktreeSelection] = useState<NewTaskWorktreeSelection>(
    restored?.worktree ?? { kind: "local" },
  );
  // A pull request, issue or Jira item to start from: the node makes its worktree (and the
  // thread in it) when the task is sent, as web's first send does.
  const [worktreeSource, setWorktreeSource] = useState<DraftWorktreeSource | null>(null);
  const [startingFromSource, setStartingFromSource] = useState(false);
  // A source's worktree can take a while; the sheet may be closed before it answers.
  const mounted = useRef(true);
  const sourceThread = useRef<{ readonly key: string; readonly threadId: ThreadId } | null>(null);
  useEffect(
    () => () => {
      mounted.current = false;
    },
    [],
  );
  const [newProjectPath, setNewProjectPath] = useState(restored?.newProjectPath ?? "");
  const [newProjectTitle, setNewProjectTitle] = useState(restored?.newProjectTitle ?? "");
  const [newBranch, setNewBranch] = useState(restored?.newBranch ?? "");
  const [baseBranch, setBaseBranch] = useState(restored?.baseBranch ?? "");
  const [prompt, setPrompt] = useState(restored?.prompt ?? "");
  const [attachments, setAttachments] = useState<ReadonlyArray<DraftComposerAttachment>>(
    restored?.attachments ?? [],
  );
  // The thread this task creates. Files upload for it before the task starts,
  // so the id is chosen with the draft and the attempt reuses it.
  const [draftThreadId] = useState(newThreadId);
  const [modelSelection, setModelSelection] = useState<ModelSelection>(
    restored?.modelSelection ?? defaults.modelSelection,
  );
  const [selectedInteractionMode, setInteractionMode] = useState<ProviderInteractionMode>(
    restored?.interactionMode ?? "default",
  );
  const [runtimeMode, setRuntimeMode] = useState<RuntimeMode>(
    restored?.runtimeMode ?? defaults.runtimeMode,
  );
  const [workspacePickerVisible, setWorkspacePickerVisible] = useState(false);
  const [failure, setFailure] = useState<{ readonly message: string } | null>(null);
  const [attachmentError, setAttachmentError] = useState<string | null>(null);
  // A prompt link's notice (`promptLinkModel.ts`), until the user dismisses it.
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  // The default's account is out of usage (`resolveNodeNewDraftUsageFallback`): what the task
  // switched to or is offered, until dismissed. A dismissal holds for that default on that node.
  const [usageFallback, setUsageFallback] = useState<{
    readonly key: string;
    readonly notice: UsageLimitNotice;
    readonly copy: NewDraftUsageFallbackCopy;
  } | null>(null);
  // With usage-limit warnings off only an offer of another provider shows
  // (`usageLimitNoticePresentation`).
  const usageLimitWarnings = isUsageLimitWarningsEnabled(usePreferences());
  const usageFallbackDismissed = useRef<string | null>(null);
  // A chat started for a task: seeded once from the task, then sent as the task's.
  const taskSeed = useTaskChatSeed(
    launch.environmentId,
    firstParam(props.route.params?.localTaskId),
  );
  const [taskLink, setTaskLink] = useState<NewTaskTaskLink | null>(restored?.task ?? null);
  const taskSeeded = useRef(restored !== null);
  const placeholderColor = useThemeColor("--color-placeholder");
  const textColor = useThemeColor("--color-foreground");
  const serverConfigs = useEnvironmentServerConfigs();
  const serverConfig = environmentId ? serverConfigs.get(environmentId) : null;
  const tokenModeReady = serverConfig !== null && serverConfig !== undefined;
  const fileUploadMaxBytes = useComposerFileUploadMaxBytes(environmentId);
  const fileUploadRecords = useComposerFileUploadRecords();
  const tokenMode = serverConfig?.settings.defaultAgentTokenMode ?? DEFAULT_AGENT_TOKEN_MODE;

  useEffect(() => {
    if (initialized.current || !defaults.environment) return;
    initialized.current = true;
    const target =
      resolvedDefaultTarget?.status === "resolved" ? resolvedDefaultTarget.target : null;
    setEnvironmentId(target?.environmentId ?? defaults.environment.environmentId);
    setProjectId(target?.projectId ?? defaults.project?.id ?? null);
    setWorktreeSelection(
      defaults.worktree
        ? { kind: "existing", worktreeId: defaults.worktree.id }
        : { kind: "local" },
    );
    setModelSelection(defaults.modelSelection);
    setRuntimeMode(defaults.runtimeMode);
  }, [defaults, resolvedDefaultTarget]);

  useEffect(() => {
    if (taskSeeded.current || taskSeed === null || launch.environmentId === null) return;
    if (!initialized.current) return;
    taskSeeded.current = true;
    // The task says where its chat runs: a new worktree on its own branch.
    locationEdited.current = true;
    setPrompt(taskSeed.prompt);
    setWorktreeSelection({ kind: "new" });
    setNewBranch(taskSeed.branch);
    setBaseBranch(taskSeed.baseBranch);
    setTaskLink({
      environmentId: launch.environmentId,
      taskId: taskSeed.taskId,
      title: taskSeed.title,
      projectId: taskSeed.projectId,
    });
  }, [defaults.environment, launch.environmentId, taskSeed]);

  useEffect(() => {
    if (environmentId) useStore.getState().setActiveEnvironmentId(environmentId);
  }, [environmentId]);

  // A prompt link fills this draft once its machines sent their projects (or the wait ran out).
  // Clearing the params lets the same link open again later.
  const linkSearch = useMemo(
    () => promptLinkSearchFromParams(props.route.params),
    [props.route.params],
  );
  const linkKey = linkSearch?.toString() ?? null;
  const handledLinkRef = useRef<string | null>(null);
  const linkLookupSettled = isMobilePromptLinkLookupSettled(environments);
  const [linkWaitedOut, setLinkWaitedOut] = useState(false);
  useEffect(() => {
    if (linkKey === null || linkLookupSettled) return;
    const timer = setTimeout(() => setLinkWaitedOut(true), PROMPT_LINK_LOOKUP_WAIT_MS);
    return () => clearTimeout(timer);
  }, [linkKey, linkLookupSettled]);

  const environment = environments.find((candidate) => candidate.environmentId === environmentId);
  const chatsAvailable = resolveChatsAvailability(serverConfig).available;
  // A machine that cannot hold chats (older, or its chats folder is unusable) gets no chat draft.
  const chatDraft = chatMode && (chatsAvailable || serverConfig === undefined);
  const project = chatDraft
    ? undefined
    : projects.find(
        (candidate) => candidate.environmentId === environmentId && candidate.id === projectId,
      );
  const worktree =
    worktreeSelection.kind === "existing"
      ? worktrees.find(
          (candidate) =>
            candidate.environmentId === environmentId &&
            candidate.projectId === projectId &&
            candidate.id === worktreeSelection.worktreeId &&
            candidate.archivedAt === null,
        )
      : null;
  // The model a task opens on: the node's default, unless its account is out of usage.
  const seedDefaultModel = useEffectEvent(
    (effective: EffectiveProjectPreferences | null, config: ServerConfig) => {
      const initial = initialDraftModelSelection({ effective, fallback: defaults.modelSelection });
      const fallback = resolveNodeNewDraftUsageFallback({
        config,
        selection: initial,
        // This app keeps no last-used model; favorites still count.
        sticky: { stickyActiveProvider: null, stickyModelSelectionByProvider: {} },
        favorites: getPreferencesSnapshot().favorites ?? [],
        runtimeMode,
        interactionMode: selectedInteractionMode,
        nowMs: Date.now(),
      });
      setModelSelection(fallback?.action === "switched" ? fallback.to : initial);
      const key = fallback ? `${environmentId}:${fallback.from.instanceId}` : null;
      setUsageFallback(
        fallback && key !== null && usageFallbackDismissed.current !== key
          ? {
              key,
              notice: newThreadUsageFallbackNotice(fallback.action),
              copy: describeNewDraftUsageFallback(fallback, config.providers),
            }
          : null,
      );
    },
  );
  useEffect(() => {
    let current = true;
    setPreferencesReady(false);
    setPreferencesError(null);
    if (!environmentId || !serverConfig || environment?.connectionState !== "connected") return;
    void Promise.resolve()
      .then(() =>
        readEffectiveProjectPreferences({
          api: ensureEnvironmentApi(environmentId),
          config: serverConfig,
          ...(projectId && !chatDraft ? { projectId } : {}),
        }),
      )
      .then((effective) => {
        if (!current) return;
        if (!modelEdited.current) seedDefaultModel(effective, serverConfig);
        if (effective) {
          if (
            !locationEdited.current &&
            !(
              defaults.worktree &&
              defaults.worktree.projectId === projectId &&
              defaults.worktree.environmentId === environmentId
            )
          ) {
            setWorktreeSelection({
              kind: effective.defaultThreadEnvMode.value === "worktree" ? "new" : "local",
            });
            setNewBranch(buildTemporaryWorktreeBranchName(effective.worktreeBranchPrefix.value));
          }
        }
        setPreferencesReady(true);
      })
      .catch(() => {
        if (current)
          setPreferencesError(
            "Could not load this node's project defaults. Reconnect and try again.",
          );
      });
    return () => {
      current = false;
    };
  }, [
    environmentId,
    projectId,
    chatDraft,
    serverConfig,
    environment?.connectionState,
    defaults.worktree,
    defaults.modelSelection,
    preferencesRevision,
  ]);

  const modelOptions = buildModelOptions(serverConfig, modelSelection);
  const selectedModelOption = modelOptions.find(
    (option) =>
      option.selection.instanceId === modelSelection.instanceId &&
      option.selection.model === modelSelection.model,
  );
  const modelLabel = selectedModelOption?.label ?? modelSelection.model;
  const selectedProvider = serverConfig?.providers.find(
    (provider) => provider.instanceId === modelSelection.instanceId,
  );
  const interactionModeSupported = selectedProvider?.showInteractionModeToggle ?? true;
  const askModeSupported = selectedProvider?.supportsAskMode ?? false;
  const autoModeUnavailableReason = getAutoRuntimeModeUnavailableReason(
    selectedProvider?.models ?? [],
    modelSelection.model,
  );
  const interactionMode = interactionModeSupported
    ? normalizeInteractionModeForProviderTarget(selectedInteractionMode, askModeSupported)
    : "default";

  const repository = useNewTaskRepository(environmentId, project?.cwd ?? null);

  // A task's branch may exist in the project already (an earlier chat, a manual
  // checkout): move past it, like the desktop does, while the field still holds
  // the name filled in for it. Checked once per project.
  const checkedTaskBranch = useRef<string | null>(null);
  const taskCwd =
    taskLink !== null && worktreeSelection.kind === "new" ? (project?.cwd ?? null) : null;
  useEffect(() => {
    if (taskSeed === null || environmentId === null || taskCwd === null) return;
    const seeded = newBranch;
    if (seeded.length === 0 || !seeded.startsWith("task/")) return;
    const key = JSON.stringify([environmentId, taskCwd, taskSeed.taskId]);
    if (checkedTaskBranch.current === key) return;
    checkedTaskBranch.current = key;
    void nextFreeTaskChatBranch(environmentId, taskCwd, taskSeed).then((next) => {
      if (next !== null) setNewBranch((current) => (current === seeded ? next : current));
    });
  }, [environmentId, newBranch, taskCwd, taskSeed]);

  let draftProjectTitle = newProjectTitle.trim() || "New project";
  try {
    if (!newProjectTitle.trim()) {
      draftProjectTitle = inferNodeProjectTitle(validateNodeWorkspacePath(newProjectPath));
    }
  } catch {
    // Keep the neutral label until the user enters a complete node path.
  }
  const locationLabel = worktreeSource
    ? sourceLocationLabel(worktreeSource)
    : worktreeSelection.kind === "existing"
      ? worktree
        ? worktree.title?.trim() && worktree.title.trim() !== worktree.branch
          ? worktree.title.trim()
          : "Worktree"
        : "Choose worktree"
      : worktreeSelection.kind === "new"
        ? "New worktree"
        : "Project root";
  const branchLabel = worktreeSource
    ? null
    : worktreeSelection.kind === "existing"
      ? (worktree?.branch ?? null)
      : worktreeSelection.kind === "new"
        ? baseBranch.trim() || repository?.refName || "current branch"
        : (repository?.refName ?? null);

  const resetAttempt = () => {
    setFailure(null);
  };

  const selectEnvironment = (nextEnvironmentId: EnvironmentId) => {
    if (nextEnvironmentId === environmentId) return;
    // The device menu offers connected destinations. Never pair a different
    // machine's project ID with the selected machine when a copy is missing.
    const nextProject = project
      ? draftProjectCopiesByEnvironment(project, projects).get(nextEnvironmentId)
      : undefined;
    if (
      taskLink &&
      !keepsTaskLink(taskLink, {
        environmentId: nextEnvironmentId,
        projectId: nextProject?.id ?? null,
      })
    )
      setTaskLink(null);
    modelEdited.current = false;
    locationEdited.current = false;
    setPreferencesReady(false);
    setModelSelection(
      initialDraftModelSelection({ effective: null, fallback: defaults.modelSelection }),
    );
    setEnvironmentId(nextEnvironmentId);
    setProjectId(nextProject?.id ?? null);
    setWorktreeSource(null);
    setWorktreeSelection({ kind: "local" });
    setBaseBranch("");
    setNewBranch("");
    resetAttempt();
  };

  const selectProject = (
    target: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId } | null,
  ) => {
    const nextEnvironmentId = target?.environmentId ?? environmentId;
    const nextProjectId = target?.projectId ?? null;
    if (
      !environments.some(
        (candidate) =>
          candidate.environmentId === nextEnvironmentId &&
          (candidate.connectionState === "connected" || canQueueNewTaskFor(candidate)),
      )
    )
      return;
    const nextProject = target
      ? resolveNewTaskProjectChoice({ target, projects, environments })
      : null;
    if (target && !nextProject) return;
    setChatMode(false);
    setWorktreeSource(null);
    if (
      taskLink &&
      !keepsTaskLink(taskLink, { environmentId: nextEnvironmentId, projectId: nextProjectId })
    )
      setTaskLink(null);
    modelEdited.current = false;
    locationEdited.current = false;
    setPreferencesReady(false);
    setModelSelection(
      initialDraftModelSelection({ effective: null, fallback: defaults.modelSelection }),
    );
    setEnvironmentId(nextEnvironmentId);
    setProjectId(nextProjectId);
    setWorktreeSelection({ kind: "local" });
    setBaseBranch("");
    setNewBranch("");
    resetAttempt();
  };

  /** "No project": a chat on the chosen machine. A task's chat keeps its project. */
  const selectChat = () => {
    if (taskLink) setTaskLink(null);
    locationEdited.current = true;
    setChatMode(true);
    setWorktreeSource(null);
    setWorktreeSelection({ kind: "local" });
    resetAttempt();
  };
  useEffect(() => {
    navigation.setOptions({ title: chatDraft ? "New Chat" : "New Task" });
  }, [chatDraft, navigation]);

  const openPromptLink = useEffectEvent((search: URLSearchParams) => {
    navigation.setParams(CLEARED_PROMPT_LINK_PARAMS as never);
    const plan = planMobilePromptLink({
      search,
      projects,
      threads,
      worktrees,
      environments,
      serverConfigs,
      // Right after the sheet chose its defaults, its state still holds the earlier choice.
      fallbackEnvironmentId: environmentId ?? defaults.environment?.environmentId ?? null,
    });
    if (plan.kind === "invalid") {
      Alert.alert("Could not open the link", plan.message);
      return;
    }
    // Nothing is sent: the draft shows what the link asked for, and the user sends it.
    const movesProject =
      plan.target !== null &&
      (plan.target.environmentId !== environmentId || plan.target.projectId !== projectId);
    const apply = () => {
      if (plan.target && movesProject) selectProject(plan.target);
      if (plan.target && plan.worktreeId) {
        locationEdited.current = true;
        setWorktreeSelection({ kind: "existing", worktreeId: plan.worktreeId });
      }
      if (plan.modelSelection) {
        modelEdited.current = true;
        setModelSelection(plan.modelSelection);
      }
      if (plan.prompt.length > 0) setPrompt(plan.prompt);
      resetAttempt();
      // It stays on the sheet until dismissed: the prompt must be read before it is sent.
      setLinkNotice(plan.notice);
    };
    // The user's text, attachments and hand-picked choices never change without asking.
    const action = mobilePromptLinkDraftAction(plan, {
      prompt,
      attachments: attachments.length,
      environmentId,
      projectId,
      worktreeId: worktreeSelection.kind === "existing" ? worktreeSelection.worktreeId : null,
      modelSelection,
      modelEdited: modelEdited.current,
      locationEdited: locationEdited.current,
    });
    if (action !== "ask") {
      apply();
      return;
    }
    const linkedPrompt = plan.prompt.length > 0;
    Alert.alert(
      "Linked prompt ready",
      `${linkedPrompt ? "Your task holds your own text, attachments or choices. Replace its text with the linked prompt?" : "Your task holds your own text, attachments or choices. Start it where the link says?"} ${plan.notice}`,
      [
        { text: "Keep mine", style: "cancel" },
        { text: linkedPrompt ? "Replace" : "Use the link", onPress: apply },
      ],
    );
  });

  useEffect(() => {
    if (linkSearch === null || linkKey === null) {
      handledLinkRef.current = null;
      return;
    }
    if (handledLinkRef.current === linkKey || !defaults.environment) return;
    if (!linkLookupSettled && !linkWaitedOut) return;
    handledLinkRef.current = linkKey;
    openPromptLink(linkSearch);
  }, [defaults.environment, linkKey, linkLookupSettled, linkSearch, linkWaitedOut]);

  const connected = environment?.connectionState === "connected";
  // A machine that is away takes the task once it is back: it waits in this
  // device's outbox, written with the settings shown here.
  const queueing = environment !== undefined && !connected && canQueueNewTaskFor(environment);
  const draftComplete =
    prompt.trim().length > 0 &&
    (chatDraft
      ? chatsAvailable
      : (project !== undefined || newProjectPath.trim().length > 0) &&
        (worktreeSelection.kind !== "new" || newBranch.trim().length > 0));
  const attachmentSendBlock = newTaskAttachmentSendBlock({
    attachments,
    getRecord: (id) => fileUploadRecords.get(id) ?? null,
    queueing,
    nowMs: Date.now(),
  });
  const sourceSendBlock = worktreeSource
    ? sourceSendBlockReason({
        environment,
        hasFiles: attachments.some((attachment) => attachment.type === "file"),
        starting: startingFromSource,
      })
    : null;
  const canSend =
    draftComplete &&
    !startingFromSource &&
    attachmentSendBlock === null &&
    sourceSendBlock === null &&
    (connected ? tokenModeReady && preferencesReady : queueing);
  const sendDisabledReason = sourceSendBlock
    ? sourceSendBlock
    : attachmentSendBlock
      ? attachmentSendBlock
      : connected
        ? !tokenModeReady || !preferencesReady
          ? "Loading node settings"
          : null
        : queueing || environments.some((candidate) => candidate.connectionState === "connected")
          ? null
          : "No verified machine available";
  const queueNotice = queueing
    ? `${environment.label} is not connected. The task starts when it is back.`
    : null;

  const createAttempt = (threadId: ThreadId = draftThreadId): NewTaskAttempt => {
    if (!environment) throw new Error("Choose a connected node.");
    const projectContext: NewTaskProjectContext = chatDraft
      ? { kind: "chat" }
      : project
        ? { kind: "existing", projectId: project.id, workspaceRoot: project.cwd }
        : {
            kind: "new",
            workspaceRoot: newProjectPath,
            title: newProjectTitle.trim() || undefined,
          };
    const worktreeContext: NewTaskWorktreeContext = chatDraft
      ? { kind: "local" }
      : worktreeSelection.kind === "existing" && worktree
        ? {
            kind: "existing",
            worktreeId: worktree.id,
            branch: worktree.branch,
            worktreePath: worktree.worktreePath,
          }
        : worktreeSelection.kind === "new"
          ? {
              kind: "new",
              branch: newBranch,
              // The phone branches from the node's checkout as it always has: the
              // typed base, else the project's current HEAD, without fetching.
              baseBranch: newWorktreeBaseBranch(baseBranch, false),
              fetchOrigin: false,
            }
          : { kind: "local" };
    return createNewTaskAttempt({
      environmentId: environment.environmentId,
      prompt,
      attachments: toNewTaskDispatchAttachments({
        attachments,
        getRecord: composerFileUploadEngine.get,
        nowMs: Date.now(),
      }),
      project: projectContext,
      worktree: worktreeContext,
      modelSelection,
      runtimeMode,
      interactionMode,
      tokenMode,
      createdAt: new Date().toISOString(),
      localTaskId: taskLink?.taskId ?? null,
      ids: {
        projectId: newProjectId(),
        projectCommandId: newCommandId(),
        threadId,
        threadCommandId: newCommandId(),
        attachCommandId: newCommandId(),
        turnCommandId: newCommandId(),
        messageId: newMessageId(),
      },
    });
  };

  /**
   * Send the task and open its thread at once. The thread screen follows the
   * launch: the node's setup stages while it prepares a worktree, then the
   * agent's turn, or the failure with Retry and Edit task.
   */
  /**
   * A task started from a pull request, issue or Jira item: the node makes the worktree and its
   * thread first (`git.createWorktreeForProject`), then the task's first turn goes into that
   * thread through the same launch as any other task.
   */
  const sendFromSource = (source: DraftWorktreeSource) => {
    if (!environment || !project) return;
    // One thread id per source and project: a retry of the same one finds what the node made,
    // another source gets its own.
    const intent = worktreeSourceIntent(source);
    const sourceKey = JSON.stringify([environment.environmentId, project.id, intent]);
    const previous = sourceThread.current;
    const threadId = previous?.key === sourceKey ? previous.threadId : newThreadId();
    sourceThread.current = { key: sourceKey, threadId };
    const showFailure = (error: unknown, fallback: string) =>
      setFailure({
        message:
          error instanceof Error && error.message.trim().length > 0 ? error.message : fallback,
      });
    // Built before the node makes anything: a draft that cannot start fails here, not after an
    // empty worktree and thread exist.
    let baseAttempt: NewTaskAttempt;
    try {
      baseAttempt = createAttempt(threadId);
    } catch (error) {
      showFailure(error, "The task could not be started. Your draft is still here.");
      return;
    }
    const draft: NewTaskLaunchDraft = {
      environmentId: baseAttempt.environmentId,
      projectId,
      newProjectPath: "",
      newProjectTitle: "",
      worktree: { kind: "local" },
      newBranch: "",
      baseBranch: "",
      prompt,
      attachments: newTaskDraftImages(attachments),
      modelSelection,
      runtimeMode,
      interactionMode: selectedInteractionMode,
      ...(taskLink ? { task: taskLink } : {}),
    };
    setStartingFromSource(true);
    setFailure(null);
    void startNewTaskFromSource({
      attempt: baseAttempt,
      createWorktree: () =>
        createSourceWorktree(environment.environmentId, project.id, intent, threadId),
      // The node made the worktree and its thread: the task goes into it even when the sheet
      // was closed meanwhile, so no empty chat is left behind.
      launch: (attempt) => {
        if (mounted.current) setStartingFromSource(false);
        startNewTaskLaunch({
          attempt,
          draft,
          deps: createNewTaskLaunchDeps(attempt.environmentId),
        });
      },
      onFailure: (error) => {
        if (!mounted.current) return;
        setStartingFromSource(false);
        showFailure(error, "The worktree could not be created. Your draft is still here.");
      },
    }).then((attempt) => {
      if (!attempt) return;
      if (restored && editLaunchKey) discardNewTaskLaunch(editLaunchKey);
      if (!mounted.current) return;
      useStore.getState().setActiveEnvironmentId(attempt.environmentId);
      navigation.dispatch(
        StackActions.replace("Thread", {
          environmentId: attempt.environmentId,
          threadId: attempt.threadId,
        }),
      );
    });
  };

  const send = () => {
    if (!canSend || startingFromSource) return;
    if (worktreeSource && !chatDraft) {
      sendFromSource(worktreeSource);
      return;
    }
    let attempt: NewTaskAttempt;
    try {
      validateNewProjectPath({ hasProject: project !== undefined, chatDraft, newProjectPath });
      attempt = createAttempt();
    } catch (error) {
      setFailure({
        message:
          error instanceof Error && error.message.trim().length > 0
            ? error.message
            : "The task could not be started. Your draft is still here.",
      });
      return;
    }
    const draft: NewTaskLaunchDraft = {
      environmentId: attempt.environmentId,
      projectId,
      ...(chatDraft ? { chat: true } : {}),
      newProjectPath,
      newProjectTitle,
      worktree: worktreeSelection,
      newBranch,
      baseBranch,
      prompt,
      attachments: newTaskDraftImages(attachments),
      modelSelection,
      runtimeMode,
      interactionMode: selectedInteractionMode,
      ...(taskLink ? { task: taskLink } : {}),
    };
    if (queueing) queueNewTaskLaunch({ attempt, draft });
    else
      startNewTaskLaunch({ attempt, draft, deps: createNewTaskLaunchDeps(attempt.environmentId) });
    // The edited task replaces the one it came from, now that it is on its way.
    if (restored && editLaunchKey) discardNewTaskLaunch(editLaunchKey);
    useStore.getState().setActiveEnvironmentId(attempt.environmentId);
    navigation.dispatch(
      StackActions.replace("Thread", {
        environmentId: attempt.environmentId,
        threadId: attempt.threadId,
      }),
    );
  };

  const enqueueFileUpload = (
    file: DraftComposerFileAttachment,
    uploadEnvironmentId: EnvironmentId,
  ) =>
    composerFileUploadEngine.enqueue({
      attachmentId: file.id,
      threadId: draftThreadId,
      environmentId: uploadEnvironmentId,
      name: file.name,
      mimeType: file.mimeType,
      sizeBytes: file.sizeBytes,
      readBytes: () => readComposerFileBytes(file.readUri),
    });

  const pickAttachments = async (source: ComposerAttachmentSource) => {
    setAttachmentError(null);
    const result = await pickComposerAttachmentsFrom(source, {
      existingCount: attachments.length,
      existingTotalBytes: attachments.reduce(
        (total, attachment) => total + attachment.sizeBytes,
        0,
      ),
      fileUploadMaxBytes,
    });
    if (result.images.length > 0 || result.files.length > 0) {
      setAttachments((current) => [...current, ...result.images, ...result.files]);
      resetAttempt();
    }
    if (result.error) setAttachmentError(result.error);
  };

  // A file uploads to the machine the task goes to: a new file, or the draft
  // moved to another machine, uploads it there.
  useEffect(() => {
    if (!environmentId) return;
    for (const attachment of attachments) {
      if (attachment.type !== "file") continue;
      if (composerFileUploadEngine.get(attachment.id)?.environmentId === environmentId) continue;
      composerFileUploadEngine.release(attachment.id);
      enqueueFileUpload(attachment, environmentId);
    }
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- enqueueFileUpload only reads the draft's fixed thread id.
  }, [attachments, environmentId]);
  // The started task carries its files' tokens; a closed draft drops its uploads.
  const attachmentsRef = useRef(attachments);
  useEffect(() => {
    attachmentsRef.current = attachments;
  }, [attachments]);
  useEffect(
    () => () => {
      for (const attachment of attachmentsRef.current) {
        if (attachment.type !== "file") continue;
        composerFileUploadEngine.release(attachment.id);
        void releaseIncomingShareCopy(attachment.readUri);
      }
    },
    [],
  );

  // Text and files shared from another app (share extension): the user picks
  // the machine and project here. Shared text follows what is already typed.
  // It waits for the draft's machine: shared files must fit its upload limit.
  const shareParam = firstParam(props.route.params?.share);
  useEffect(() => {
    if (shareParam !== "incoming" || environmentId === null) return;
    navigation.setParams({ share: undefined } as never);
    void takeIncomingShare()
      .then((draft) => {
        if (!draft) return;
        if (draft.text) setPrompt((current) => mergeIncomingShareText(current, draft.text));
        const admitted = admitDraftAttachments({
          existing: attachmentsRef.current,
          incoming: draft.attachments,
          fileUploadMaxBytes,
        });
        for (const attachment of admitted.rejected) {
          if (attachment.type === "file") void releaseIncomingShareCopy(attachment.readUri);
        }
        if (admitted.accepted.length > 0) {
          setAttachments((current) => [...current, ...admitted.accepted]);
        }
        setFailure(null);
        const warnings = [...draft.warnings, ...admitted.warnings];
        if (warnings.length > 0) {
          Alert.alert("Some shared content was skipped", warnings.join("\n"));
        }
      })
      .catch(() => setAttachmentError("The shared content could not be read."));
    // oxlint-disable-next-line react-hooks/exhaustive-deps -- runs once per hand-off, once the draft has a machine.
  }, [shareParam, environmentId]);

  const removeAttachment = (id: string) => {
    composerFileUploadEngine.release(id);
    const removed = attachments.find((attachment) => attachment.id === id);
    if (removed?.type === "file") void releaseIncomingShareCopy(removed.readUri);
    setAttachments((current) => current.filter((attachment) => attachment.id !== id));
    resetAttempt();
  };

  if (environments.length === 0) {
    return (
      <ScrollView
        contentInsetAdjustmentBehavior="automatic"
        className="flex-1 bg-screen"
        contentContainerStyle={{ padding: 20, paddingVertical: 48 }}
      >
        <EmptyState
          variant="plain"
          title="No verified machine available"
          detail="Verify an online machine with operator access before starting work."
          actionLabel="Open Machines"
          onAction={() => navigation.navigate("Connections")}
        />
      </ScrollView>
    );
  }

  return (
    <>
      <KeyboardAvoidingView behavior="padding" automaticOffset style={{ flex: 1 }}>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          className="flex-1 bg-screen"
          contentContainerStyle={{
            flexGrow: 1,
            justifyContent: keyboardVisible ? "flex-end" : "flex-start",
            padding: 16,
            paddingTop: 12,
            paddingBottom: 12,
          }}
        >
          {preferencesError && (
            <View className="mb-4 gap-2">
              <ErrorBanner message={preferencesError} />
              <Pressable
                accessibilityRole="button"
                onPress={() => setPreferencesRevision((value) => value + 1)}
              >
                <Text>Reload project defaults</Text>
              </Pressable>
            </View>
          )}
          {failure ? (
            <View className="mb-4">
              <ErrorBanner message={failure.message} />
            </View>
          ) : null}
          {attachmentError ? (
            <View className="mb-4">
              <ErrorBanner message={attachmentError} />
            </View>
          ) : null}
          {taskLink ? (
            <View className="mb-4 flex-row items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3">
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className="text-xs font-sans text-foreground-muted">
                  Starts a chat for the task
                </Text>
                <Text className="font-ryco-medium text-sm text-foreground" numberOfLines={2}>
                  {taskLink.title}
                </Text>
              </View>
              <Pressable
                accessibilityRole="button"
                accessibilityHint="Sends this as a plain chat, not the task's"
                hitSlop={8}
                onPress={() => setTaskLink(null)}
              >
                <Text className="font-ryco-medium text-sm text-foreground">Unlink</Text>
              </Pressable>
            </View>
          ) : null}
          {usageFallback &&
          usageFallback.copy.shownForInstanceId === modelSelection.instanceId &&
          usageLimitNoticePresentation(usageFallback.notice, usageLimitWarnings) !== "hidden" ? (
            <NewTaskUsageFallbackNotice
              copy={usageFallback.copy}
              onSelect={(selection) => {
                modelEdited.current = true;
                setModelSelection(selection);
                setUsageFallback(null);
              }}
              onDismiss={() => {
                usageFallbackDismissed.current = usageFallback.key;
                setUsageFallback(null);
              }}
            />
          ) : null}
          {linkNotice ? (
            <View className="mb-4 gap-2 rounded-2xl border border-border bg-card px-3.5 py-3">
              <Text className="font-ryco-medium text-sm text-foreground">Prompt from a link</Text>
              <Text className="text-sm font-sans text-foreground-muted">{linkNotice}</Text>
              <Pressable accessibilityRole="button" hitSlop={8} onPress={() => setLinkNotice(null)}>
                <Text className="font-ryco-medium text-sm text-foreground">Dismiss</Text>
              </Pressable>
            </View>
          ) : null}

          {projectId === null && !chatDraft ? (
            <View className="mb-5 gap-3 rounded-[22px] border border-border bg-card p-4">
              <View className="gap-1">
                <Text className="text-base font-ryco-bold text-foreground">New project</Text>
                <Text className="text-sm font-sans text-foreground-muted">
                  Enter the workspace path on {environment?.label ?? "the selected node"}.
                </Text>
              </View>
              <TextInput
                value={newProjectPath}
                onChangeText={(value) => {
                  setNewProjectPath(value);
                  resetAttempt();
                }}
                placeholder="/srv/code/project"
                placeholderTextColor={placeholderColor as string}
                autoCapitalize="none"
                autoCorrect={false}
                className="min-h-12 rounded-2xl border border-border bg-screen px-4 py-3 font-mono text-sm"
                style={{ color: textColor as string }}
              />
              <TextInput
                value={newProjectTitle}
                onChangeText={(value) => {
                  setNewProjectTitle(value);
                  resetAttempt();
                }}
                placeholder={draftProjectTitle}
                placeholderTextColor={placeholderColor as string}
                className="min-h-12 rounded-2xl border border-border bg-screen px-4 py-3 font-sans text-base"
                style={{ color: textColor as string }}
              />
            </View>
          ) : null}

          <NewTaskComposer
            environmentId={environmentId}
            prompt={prompt}
            attachments={attachments}
            environments={environments}
            projects={projects}
            onSelectProject={selectProject}
            projectId={chatDraft ? null : projectId}
            chat={chatDraft}
            onSelectChat={chatsAvailable && taskLink === null ? selectChat : undefined}
            projectTitle={chatDraft ? CHAT_PROJECT_LABEL : (project?.name ?? draftProjectTitle)}
            customAvatarContentHash={project?.customAvatarContentHash}
            locationLabel={locationLabel}
            branchLabel={branchLabel}
            newWorktree={worktreeSelection.kind === "new"}
            newBranchName={worktreeSelection.kind === "new" ? newBranch.trim() : null}
            usesWorktree={worktreeSelection.kind !== "local" || worktreeSource !== null}
            modelProviderDriver={selectedModelOption?.providerDriver ?? null}
            machineLabel={environment?.label ?? "No verified machine available"}
            modelLabel={modelLabel}
            runtimeMode={runtimeMode}
            interactionMode={interactionMode}
            interactionModeSupported={interactionModeSupported}
            askModeSupported={askModeSupported}
            autoModeUnavailableReason={autoModeUnavailableReason}
            onChangeInteractionMode={(mode) => {
              setInteractionMode(mode);
              resetAttempt();
            }}
            // Nothing about the task changes while the node makes a source's worktree.
            busy={startingFromSource}
            canSend={canSend}
            sendDisabledReason={sendDisabledReason}
            queueNotice={queueNotice}
            onChangePrompt={(value) => {
              setPrompt(value);
              resetAttempt();
            }}
            onRemoveAttachment={removeAttachment}
            onPickAttachments={(source) => void pickAttachments(source)}
            fileUploadRecords={fileUploadRecords}
            onRetryFileUpload={(id) => composerFileUploadEngine.retry(id)}
            commandMenuContext={
              environmentId
                ? {
                    environmentId,
                    workspaceRoot: project?.cwd ?? null,
                    serverConfig: serverConfig ?? null,
                    providerInstanceId: modelSelection.instanceId,
                    currentThreadId: null,
                  }
                : null
            }
            onOpenWorkspace={() => setWorkspacePickerVisible(true)}
            onSelectEnvironment={selectEnvironment}
            modelOptions={modelOptions}
            providers={serverConfig?.providers}
            modelSelection={modelSelection}
            onSelectModel={(selection) => {
              modelEdited.current = true;
              setModelSelection(selection);
              resetAttempt();
            }}
            onChangeRuntimeMode={(mode) => {
              setRuntimeMode(mode);
              resetAttempt();
            }}
            onSend={send}
          />
        </ScrollView>
      </KeyboardAvoidingView>

      <NewTaskContextSheet
        visible={workspacePickerVisible}
        currentBranch={repository?.refName ?? null}
        baseBranch={baseBranch}
        onChangeBaseBranch={(branch) => {
          setBaseBranch(branch);
          resetAttempt();
        }}
        worktrees={worktrees}
        environmentId={environmentId}
        projectId={projectId}
        worktree={worktreeSelection}
        newBranch={newBranch}
        onSelectWorktree={(selection) => {
          locationEdited.current = true;
          setWorktreeSource(null);
          setWorktreeSelection(selection);
          resetAttempt();
        }}
        onChangeNewBranch={(branch) => {
          locationEdited.current = true;
          setNewBranch(branch);
          resetAttempt();
        }}
        // A task's chat brings its own branch; it does not start from another source.
        cwd={taskLink === null && !chatDraft ? (project?.cwd ?? null) : null}
        source={worktreeSource}
        onSelectSource={(source) => {
          locationEdited.current = true;
          setWorktreeSource(source);
          if (source) setWorktreeSelection({ kind: "local" });
          resetAttempt();
        }}
        onClose={() => setWorkspacePickerVisible(false)}
      />
    </>
  );
}
