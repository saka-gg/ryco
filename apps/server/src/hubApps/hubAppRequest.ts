/**
 * What every operation of a connected app works with: the services it goes through, the
 * integration it acts as, and the projects and threads that integration may see. One outside its
 * projects reads exactly like one that does not exist.
 *
 * @module hubApps/hubAppRequest
 */
import type {
  AgentControlExternalIntegration,
  OrchestrationProjectShell,
  OrchestrationThreadShell,
  ServerProvider,
  ServerSettings,
  ServerSettingsError,
  ThreadId,
} from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";
import { Clock, Effect, Option } from "effect";

import type { AgentControlActionValidatorShape } from "../agentControl/Services/AgentControlActionValidator.ts";
import type { AgentControlExternalIntegrationServiceShape } from "../agentControl/Services/AgentControlExternalIntegration.ts";
import type { AgentControlExternalTaskServiceShape } from "../agentControl/Services/AgentControlExternalTask.ts";
import type { AgentControlProjectPlansShape } from "../agentControl/Services/AgentControlProjectPlans.ts";
import type { AgentControlProposalEventsShape } from "../agentControl/Services/AgentControlProposalEvents.ts";
import type { AgentControlProposalServiceShape } from "../agentControl/Services/AgentControlProposalService.ts";
import type { CheckpointDiffQueryShape } from "../checkpointing/Services/CheckpointDiffQuery.ts";
import type { OrchestrationEngineShape } from "../orchestration/Services/OrchestrationEngine.ts";
import {
  readProjectShells,
  readScopedShellSnapshot,
  type ProjectionSnapshotQueryShape,
} from "../orchestration/Services/ProjectionSnapshotQuery.ts";
import type { TerminalManagerShape } from "../terminal/Services/Manager.ts";
import { failCall, listChoices } from "./hubAppFailure.ts";
import { projectFolder, toHubAppThread } from "./hubAppViews.ts";
import { matchName, nameWords } from "./nameMatching.ts";

export interface HubAppDeps {
  readonly integrations: AgentControlExternalIntegrationServiceShape;
  readonly tasks: Pick<AgentControlExternalTaskServiceShape, "submitTask">;
  readonly validator: Pick<AgentControlActionValidatorShape, "validateExternalSubmission">;
  readonly projectPlans: Pick<AgentControlProjectPlansShape, "prepareCreate" | "prepareUpdate">;
  readonly proposals: Pick<
    AgentControlProposalServiceShape,
    "submit" | "findByRequest" | "getProposal" | "findCompletedRequest"
  >;
  readonly proposalEvents: Pick<AgentControlProposalEventsShape, "subscribe">;
  readonly projections: ProjectionSnapshotQueryShape;
  /** Wakes a wait when a thread stops working. */
  readonly domainEvents: Pick<OrchestrationEngineShape, "subscribeDomainEvents">;
  readonly getProviders: Effect.Effect<ReadonlyArray<ServerProvider>>;
  readonly getSettings: Effect.Effect<ServerSettings, ServerSettingsError>;
  /** For commands; without it this node runs none. */
  readonly terminals?: TerminalManagerShape | undefined;
  readonly diffs?: Pick<CheckpointDiffQueryShape, "getFullThreadDiff"> | undefined;
}

export interface HubAppRequestContext {
  readonly deps: HubAppDeps;
  /** The app on this node, its access already within the node's ceilings. */
  readonly integration: AgentControlExternalIntegration;
  /** Unix milliseconds. Every wait ends by then, so its answer still reaches the Hub. */
  readonly answerBy: number;
}

export const allowsProject = (
  integration: Pick<AgentControlExternalIntegration, "projectScope">,
  projectId: string,
): boolean =>
  integration.projectScope.kind === "all" ||
  integration.projectScope.projectIds.some((allowed) => allowed === projectId);

/** The wait a person asked for, cut so that it ends in time. */
export const boundedWaitMs = (context: HubAppRequestContext, wantedMs: number) =>
  Effect.map(Clock.currentTimeMillis, (now) =>
    Math.max(0, Math.min(wantedMs, context.answerBy - now)),
  );

/** Every project the app may use, chats without a project included. */
/** A temporary chat is between the person and its agent: no app sees that there is one. */
export const allowsThread = (
  integration: Parameters<typeof allowsProject>[0],
  thread: Pick<OrchestrationThreadShell, "projectId" | "temporary">,
): boolean => thread.temporary === undefined && allowsProject(integration, thread.projectId);

export const visibleProjects = ({ deps, integration }: HubAppRequestContext) =>
  Effect.map(readProjectShells(deps.projections), (projects) =>
    projects.filter((project) => allowsProject(integration, project.id)),
  );

/** The ones work can start in: a chat's own folder is no place for a thread. */
export const isOpenProject = (project: OrchestrationProjectShell): boolean =>
  !isChatProject(project) && project.archivedAt == null;

export const projectCandidate = (project: OrchestrationProjectShell) => ({
  value: project,
  id: project.id as string,
  names: [project.title, projectFolder(project) ?? project.title],
});

const projectLabels = (
  projects: ReadonlyArray<OrchestrationProjectShell>,
): ReadonlyArray<string> => {
  const labels = projects.map((project) => {
    const folder = projectFolder(project);
    return folder === null || nameWords(folder).join() === nameWords(project.title).join()
      ? project.title
      : `${project.title} (folder ${folder})`;
  });
  return labels.map((label, index) =>
    labels.indexOf(label) === labels.lastIndexOf(label)
      ? label
      : `${label}, id ${projects[index]!.id}`,
  );
};

/** The project a person means by `spoken`: its id, title or folder name. */
export const resolveProject = (context: HubAppRequestContext, spoken: string) =>
  Effect.gen(function* () {
    const projects = (yield* visibleProjects(context)).filter(isOpenProject);
    const match = matchName(spoken, projects.map(projectCandidate));
    if (match.kind === "match") return match.value;
    if (match.kind === "ambiguous") {
      return yield* failCall(
        "ambiguous",
        `Several projects on this device fit "${spoken}": ${listChoices(projectLabels(match.choices))}. Name one of them, or give its id.`,
      );
    }
    const choices = match.close.length > 0 ? match.close : projects;
    return yield* failCall(
      "not-found",
      choices.length === 0
        ? "This app has no project to use on this device. Add one in Ryco there, or change the app's projects on the Hub, under Apps."
        : `There is no project "${spoken}" on this device. ${match.close.length > 0 ? "Close to it" : "It has"}: ${listChoices(projectLabels(choices))}.`,
    );
  });

export const THREAD_NOT_FOUND = "There is no such thread on this device.";

/** One thread the app may see, archived ones included, or null. */
export const findThread = ({ deps, integration }: HubAppRequestContext, threadId: ThreadId) =>
  Effect.map(
    readScopedShellSnapshot(deps.projections, { threadIds: [threadId] }),
    ({ threads }) => threads.find((thread) => allowsThread(integration, thread)) ?? null,
  );

export const requireThread = (context: HubAppRequestContext, threadId: ThreadId) =>
  Effect.gen(function* () {
    return (
      (yield* findThread(context, threadId)) ?? (yield* failCall("not-found", THREAD_NOT_FOUND))
    );
  });

export const viewThread = (
  { deps }: Pick<HubAppRequestContext, "deps">,
  thread: OrchestrationThreadShell,
) =>
  Effect.gen(function* () {
    const project = yield* deps.projections.getProjectShellById(thread.projectId);
    return toHubAppThread(thread, {
      project: Option.getOrUndefined(project),
      providers: yield* deps.getProviders,
    });
  });
