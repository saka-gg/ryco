import { i18n } from "@ryco/client-runtime/i18n";
import { mobileTaskSourceMessages } from "@ryco/client-runtime/i18n/messages/mobileTaskSource";
import {
  initialDraftModelSelection,
  resolveNewDraftModelSelection,
} from "@ryco/client-runtime/state/settings";
import {
  describeNewDraftUsageFallback,
  resolveNodeNewDraftUsageFallback,
  type NewDraftUsageFallbackCopy,
} from "@ryco/client-runtime/state/settings/usageFallback";
import {
  newThreadUsageFallbackNotice,
  type Project,
  type SidebarWorktreeSummary,
  type UsageLimitNotice,
} from "@ryco/client-runtime/state/threads";
import {
  normalizeInteractionModeForProviderTarget,
  type SendTurnDispatchAttachment,
} from "@ryco/client-runtime/state/composer";
import { newWorktreeBaseBranch } from "@ryco/client-runtime/state/worktree-setup";
import type {
  AgentTokenMode,
  EffectiveProjectPreferences,
  EnvironmentId,
  ModelSelection,
  ProjectId,
  ProviderInteractionMode,
  RuntimeMode,
  ServerConfig,
  ServerProvider,
} from "@ryco/contracts";

import type { ProjectEnvironment } from "../../chats/model/projectsModel.ts";
import {
  createNewTaskAttempt,
  type NewTaskAttempt,
  type NewTaskProjectContext,
  type NewTaskWorktreeContext,
} from "../delivery/newTaskController.ts";
import type { NewTaskLaunchDraft } from "../delivery/newTaskLaunchStore.ts";
import { canQueueNewTaskFor } from "./newTaskModel.ts";
import { inferNodeProjectTitle, validateNodeWorkspacePath } from "./projectActions.ts";
import type { MobilePromptLinkPlan } from "./promptLinkModel.ts";

/** What the New Task screen shows and does with what was chosen on it, without its state. */

/** What a task needs to know of the worktree it works in. */
export type NewTaskWorktree = Pick<
  SidebarWorktreeSummary,
  "id" | "title" | "branch" | "worktreePath"
>;

export type NewTaskWorktreeSelection = NewTaskLaunchDraft["worktree"];

/** Over a form that starts the chat of a task on the Tasks page. */
export const TASK_NOTICE = {
  title: "Starts a chat for the task",
  action: "Unlink",
  dismissable: false,
} as const;

export const NEW_TASK_PREFERENCES_ERROR =
  "Could not load this node's project defaults. Reconnect and try again.";

/** What a project that does not exist yet is called: as typed, else after its folder. */
export function newProjectDisplayTitle(input: {
  readonly title: string;
  readonly path: string;
}): string {
  const typed = input.title.trim();
  if (typed) return typed;
  try {
    return inferNodeProjectTitle(validateNodeWorkspacePath(input.path));
  } catch {
    // The neutral label until the user enters a complete node path.
    return "New project";
  }
}

/** A worktree's row: its title, and under it the branch, or the folder when that is the title. */
export function newTaskWorktreeLabels(
  worktree: Pick<SidebarWorktreeSummary, "title" | "branch" | "worktreePath">,
): { readonly label: string; readonly detail: string } {
  const title = worktree.title?.trim();
  return {
    label: title || worktree.branch,
    detail:
      title && title !== worktree.branch ? worktree.branch : (worktree.worktreePath ?? "Worktree"),
  };
}

/** Where the task works, and on which branch (for a new worktree: from which). */
export function newTaskLocationLabels(input: {
  readonly selection: NewTaskWorktreeSelection;
  readonly worktree: Pick<SidebarWorktreeSummary, "title" | "branch"> | null | undefined;
  readonly baseBranch: string;
  /** The branch the project's checkout is on, once it is known. */
  readonly currentBranch: string | null;
}): { readonly location: string; readonly branch: string | null } {
  const { selection, worktree, currentBranch } = input;
  switch (selection.kind) {
    case "local":
      return { location: "Project root", branch: currentBranch };
    case "new":
      return {
        location: "New worktree",
        branch: input.baseBranch.trim() || currentBranch || "current branch",
      };
    case "existing": {
      if (!worktree) return { location: "Choose worktree", branch: null };
      const title = worktree.title?.trim();
      return {
        location: title && title !== worktree.branch ? title : "Worktree",
        branch: worktree.branch,
      };
    }
  }
}

/** The mode a task starts in: the chosen one, as far as its provider has it. */
export function newTaskInteractionMode(
  provider: Pick<ServerProvider, "showInteractionModeToggle" | "supportsAskMode"> | undefined,
  selected: ProviderInteractionMode,
): {
  readonly supported: boolean;
  readonly askSupported: boolean;
  readonly mode: ProviderInteractionMode;
} {
  const supported = provider?.showInteractionModeToggle ?? true;
  const askSupported = provider?.supportsAskMode ?? false;
  return {
    supported,
    askSupported,
    mode: supported ? normalizeInteractionModeForProviderTarget(selected, askSupported) : "default",
  };
}

export interface NewTaskUsageFallback {
  /** The default this is about, on its machine: a dismissal holds for it. */
  readonly key: string;
  readonly notice: UsageLimitNotice;
  readonly copy: NewDraftUsageFallbackCopy;
}

/** This app keeps no last-used model. */
const NO_LAST_MODEL = { stickyActiveProvider: null, stickyModelSelectionByProvider: {} } as const;

/**
 * The model a task opens on: the node's default, unless its agent cannot run there (it is turned
 * off, signed out, gone) or its account is out of usage.
 */
export function newTaskDefaultModel(input: {
  readonly environmentId: EnvironmentId;
  readonly config: ServerConfig;
  readonly effective: Pick<EffectiveProjectPreferences, "initialModelSelection"> | null;
  readonly fallback: ModelSelection;
  readonly favorites: Parameters<typeof resolveNodeNewDraftUsageFallback>[0]["favorites"];
  readonly runtimeMode: RuntimeMode;
  readonly interactionMode: ProviderInteractionMode;
  readonly nowMs: number;
}): { readonly selection: ModelSelection; readonly usageFallback: NewTaskUsageFallback | null } {
  const { config } = input;
  const { effective } = input;
  const initial =
    resolveNewDraftModelSelection({
      effective: effective ?? {
        initialModelSelection: { value: input.fallback, source: "builtin" },
      },
      sticky: NO_LAST_MODEL,
      providers: config.providers,
    }) ?? initialDraftModelSelection({ effective, fallback: input.fallback });
  const fallback = resolveNodeNewDraftUsageFallback({
    config,
    selection: initial,
    sticky: NO_LAST_MODEL,
    favorites: input.favorites,
    runtimeMode: input.runtimeMode,
    interactionMode: input.interactionMode,
    nowMs: input.nowMs,
  });
  return {
    selection: fallback?.action === "switched" ? fallback.to : initial,
    usageFallback: fallback && {
      key: `${input.environmentId}:${fallback.from.instanceId}`,
      notice: newThreadUsageFallbackNotice(fallback.action),
      copy: describeNewDraftUsageFallback(fallback, config.providers),
    },
  };
}

/**
 * Whether the task goes out now, waits on this device for its machine, or cannot be sent, and
 * why. A machine that is away takes the task once it is back: it waits in the outbox, written
 * with the settings shown.
 */
export function newTaskReadiness(input: {
  readonly environment: ProjectEnvironment | undefined;
  readonly environments: ReadonlyArray<ProjectEnvironment>;
  /** The machine's settings and the project's defaults arrived. */
  readonly settingsReady: boolean;
  /** The chosen model's agent as the machine reports it. Without one that is on nobody replies. */
  readonly provider?: Pick<ServerProvider, "enabled"> | undefined;
}): {
  readonly connected: boolean;
  readonly queueing: boolean;
  readonly blockedReason: string | null;
  readonly queueNotice: string | null;
} {
  const { environment, environments } = input;
  const connected = environment?.connectionState === "connected";
  const queueing = environment !== undefined && !connected && canQueueNewTaskFor(environment);
  return {
    connected,
    queueing,
    blockedReason: connected
      ? !input.settingsReady
        ? "Loading node settings"
        : input.provider?.enabled === false
          ? i18n.translator(i18n.getSnapshot(), mobileTaskSourceMessages)("blocked.agentOff")
          : null
      : queueing || environments.some((candidate) => candidate.connectionState === "connected")
        ? null
        : "No verified machine available",
    queueNotice: queueing
      ? `${environment.label} is not connected. The task starts when it is back.`
      : null,
  };
}

/** Whether the task has everything it needs beside its prompt. */
export function newTaskChoicesComplete(input: {
  readonly chat: boolean;
  readonly chatsAvailable: boolean;
  readonly hasProject: boolean;
  readonly newProjectPath: string;
  readonly worktree: NewTaskWorktreeSelection;
  readonly newBranch: string;
}): boolean {
  if (input.chat) return input.chatsAvailable;
  return (
    (input.hasProject || input.newProjectPath.trim().length > 0) &&
    (input.worktree.kind !== "new" || input.newBranch.trim().length > 0)
  );
}

export interface NewTaskChoices {
  readonly chat: boolean;
  readonly projectId: ProjectId | null;
  readonly newProjectPath: string;
  readonly newProjectTitle: string;
  readonly worktree: NewTaskWorktreeSelection;
  readonly newBranch: string;
  readonly baseBranch: string;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: RuntimeMode;
  /** As chosen; the attempt takes the mode its provider has (`newTaskInteractionMode`). */
  readonly interactionMode: ProviderInteractionMode;
}

/** The task as it is sent, under the ids it is sent with. */
export function newTaskAttemptOf(input: {
  readonly environmentId: EnvironmentId;
  readonly choices: NewTaskChoices;
  readonly project: Pick<Project, "id" | "cwd"> | undefined;
  readonly worktree: NewTaskWorktree | null | undefined;
  readonly provider: Parameters<typeof newTaskInteractionMode>[0];
  readonly tokenMode: AgentTokenMode;
  readonly prompt: string;
  readonly attachments: ReadonlyArray<SendTurnDispatchAttachment>;
  readonly createdAt: string;
  readonly localTaskId?: string | null;
  readonly ids: NewTaskAttempt["ids"];
}): NewTaskAttempt {
  const { choices, project, worktree } = input;
  const newTitle = choices.newProjectTitle.trim();
  const projectContext: NewTaskProjectContext = choices.chat
    ? { kind: "chat" }
    : project
      ? { kind: "existing", projectId: project.id, workspaceRoot: project.cwd }
      : {
          kind: "new",
          workspaceRoot: choices.newProjectPath,
          ...(newTitle ? { title: newTitle } : {}),
        };
  const worktreeContext: NewTaskWorktreeContext = choices.chat
    ? { kind: "local" }
    : choices.worktree.kind === "existing" && worktree
      ? {
          kind: "existing",
          worktreeId: worktree.id,
          branch: worktree.branch,
          worktreePath: worktree.worktreePath,
        }
      : choices.worktree.kind === "new"
        ? {
            kind: "new",
            branch: choices.newBranch,
            // The phone branches from the node's checkout as it always has: the
            // typed base, else the project's current HEAD, without fetching.
            baseBranch: newWorktreeBaseBranch(choices.baseBranch, false),
            fetchOrigin: false,
          }
        : { kind: "local" };
  return createNewTaskAttempt({
    environmentId: input.environmentId,
    prompt: input.prompt,
    attachments: input.attachments,
    project: projectContext,
    worktree: worktreeContext,
    modelSelection: choices.modelSelection,
    runtimeMode: choices.runtimeMode,
    interactionMode: newTaskInteractionMode(input.provider, choices.interactionMode).mode,
    tokenMode: input.tokenMode,
    createdAt: input.createdAt,
    localTaskId: input.localTaskId ?? null,
    ids: input.ids,
  });
}

/** Where a task that was sent works, as far as the task itself says. */
export function newTaskPlaceOf(
  attempt: Pick<
    NewTaskAttempt,
    "environmentId" | "project" | "projectId" | "projectReady" | "worktree"
  >,
): {
  readonly chat: boolean;
  readonly project: Project | null;
  readonly worktree: NewTaskWorktree | null;
} {
  const { environmentId, project, worktree } = attempt;
  // One it created itself is a project like any other from then on.
  const hasProject =
    project.kind === "existing" || (project.kind === "new" && attempt.projectReady);
  return {
    chat: project.kind === "chat",
    project: hasProject
      ? {
          id: attempt.projectId,
          environmentId,
          name:
            (project.kind === "new" && project.title) ||
            inferNodeProjectTitle(project.workspaceRoot),
          cwd: project.workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
        }
      : null,
    worktree:
      worktree.kind === "existing"
        ? { id: worktree.worktreeId, branch: worktree.branch, worktreePath: worktree.worktreePath }
        : null,
  };
}

/** What Edit task brings back of a task that was sent with these choices. */
export function newTaskLaunchDraftOf(
  environmentId: EnvironmentId,
  { chat, ...choices }: NewTaskChoices,
  message: Pick<NewTaskLaunchDraft, "prompt" | "attachments" | "task">,
): NewTaskLaunchDraft {
  return { environmentId, ...choices, ...(chat ? { chat } : {}), ...message };
}

/** The question before a link changes something the person wrote or picked. */
export function promptLinkQuestion(plan: Extract<MobilePromptLinkPlan, { kind: "draft" }>): {
  readonly title: string;
  readonly message: string;
  readonly keepLabel: string;
  readonly useLabel: string;
} {
  const replacesText = plan.prompt.length > 0;
  return {
    title: "Linked prompt ready",
    message: `${
      replacesText
        ? "Your task holds your own text, attachments or choices. Replace its text with the linked prompt?"
        : "Your task holds your own text, attachments or choices. Start it where the link says?"
    } ${plan.notice}`,
    keepLabel: "Keep mine",
    useLabel: replacesText ? "Replace" : "Use the link",
  };
}
