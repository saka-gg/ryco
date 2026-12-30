import type { Project, SidebarWorktreeSummary } from "@ryco/client-runtime/state/threads";
import type { EnvironmentId, ProjectId, WorktreeId } from "@ryco/contracts";
import { DEFAULT_MODEL } from "@ryco/contracts/model";
import {
  DEFAULT_AGENT_TOKEN_MODE,
  type AgentTokenMode,
  type ModelSelection,
} from "@ryco/contracts/orchestration";
import { ProviderInstanceId } from "@ryco/contracts/provider-instance";
import { quoteCitationsToInlineText } from "@ryco/shared/quoteCitations";

import type { ProjectEnvironment } from "../../chats/model/projectsModel.ts";

const LEGACY_INITIAL_MODEL: ModelSelection = {
  instanceId: ProviderInstanceId.make("codex"),
  model: DEFAULT_MODEL,
};

export interface NewTaskLaunchContext {
  readonly environmentId?: EnvironmentId | null;
  readonly projectId?: ProjectId | null;
  readonly worktreeId?: WorktreeId | null;
}

export interface NewTaskDefaults {
  readonly environment: ProjectEnvironment | null;
  readonly project: Project | null;
  readonly worktree: SidebarWorktreeSummary | null;
  readonly modelSelection: ModelSelection;
  readonly runtimeMode: "full-access";
  readonly interactionMode: "default";
  readonly tokenMode: AgentTokenMode;
  readonly requiresProject: boolean;
}

function mutationReady(environment: ProjectEnvironment): boolean {
  return environment.connectionState === "connected";
}

/**
 * A machine a New Task can wait for on this device: away right now (offline or
 * reconnecting) and not one this device may only read. The task is sent once
 * it is live again.
 */
export function canQueueNewTaskFor(environment: ProjectEnvironment): boolean {
  return (
    (environment.connectionState === "offline" || environment.connectionState === "reconnecting") &&
    environment.role !== "viewer"
  );
}

/** The machines as a New Task offers them: those that take it now first, else in their order. */
export function machinesForNewTask<T extends Pick<ProjectEnvironment, "connectionState">>(
  environments: ReadonlyArray<T>,
): ReadonlyArray<T> {
  const isReady = (environment: T) => Number(environment.connectionState === "connected");
  return environments.toSorted((a, b) => isReady(b) - isReady(a));
}

export function deriveNewTaskDefaults(input: {
  readonly launch?: NewTaskLaunchContext;
  readonly environments: ReadonlyArray<ProjectEnvironment>;
  readonly projects: ReadonlyArray<Project>;
  readonly worktrees: ReadonlyArray<SidebarWorktreeSummary>;
}): NewTaskDefaults {
  const launched = (accept: (environment: ProjectEnvironment) => boolean) =>
    input.launch?.environmentId
      ? input.environments.find(
          (environment) =>
            environment.environmentId === input.launch?.environmentId && accept(environment),
        )
      : undefined;
  // A live machine first; with none, one the task can wait for.
  const environment =
    launched(mutationReady) ??
    input.environments.find((candidate) => mutationReady(candidate)) ??
    launched(canQueueNewTaskFor) ??
    input.environments.find((candidate) => canQueueNewTaskFor(candidate)) ??
    null;

  const projects = environment
    ? input.projects.filter((project) => project.environmentId === environment.environmentId)
    : [];
  const launchedProject = input.launch?.projectId
    ? projects.find((project) => project.id === input.launch?.projectId)
    : null;
  const project = launchedProject ?? projects[0] ?? null;

  const launchedWorktree =
    project && input.launch?.worktreeId
      ? input.worktrees.find(
          (worktree) =>
            worktree.environmentId === project.environmentId &&
            worktree.projectId === project.id &&
            worktree.id === input.launch?.worktreeId &&
            worktree.archivedAt === null,
        )
      : null;

  return {
    environment,
    project,
    worktree: launchedWorktree ?? null,
    modelSelection: LEGACY_INITIAL_MODEL,
    runtimeMode: "full-access",
    interactionMode: "default",
    tokenMode: DEFAULT_AGENT_TOKEN_MODE,
    requiresProject: environment !== null && project === null,
  };
}

export function newTaskContextLabel(input: {
  readonly environmentLabel: string | null;
  readonly projectTitle: string | null;
  readonly worktreeTitle: string | null;
}): string {
  return [
    input.environmentLabel ?? "Choose machine",
    input.projectTitle ?? "Choose project",
    input.worktreeTitle ?? "Local workspace",
  ].join(" · ");
}

export function inferTaskTitle(prompt: string): string {
  // A quote token reads as its quoted preview.
  const firstLine = quoteCitationsToInlineText(prompt)
    .trim()
    .split(/\r?\n/u)
    .find((line) => line.trim());
  const title = firstLine?.trim() ?? "New task";
  return title.length <= 72 ? title : `${title.slice(0, 69).trimEnd()}…`;
}

/** Project ids are scoped to their machine; choosing a row must retain both. */
export function resolveNewTaskProjectChoice(input: {
  readonly target: { readonly environmentId: EnvironmentId; readonly projectId: ProjectId };
  readonly projects: ReadonlyArray<Project>;
  readonly environments: ReadonlyArray<ProjectEnvironment>;
}): Project | null {
  if (
    !input.environments.some(
      (environment) =>
        environment.environmentId === input.target.environmentId &&
        (mutationReady(environment) || canQueueNewTaskFor(environment)),
    )
  )
    return null;
  return (
    input.projects.find(
      (project) =>
        project.environmentId === input.target.environmentId &&
        project.id === input.target.projectId,
    ) ?? null
  );
}
