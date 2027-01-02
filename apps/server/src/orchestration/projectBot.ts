/**
 * What the `project.bot.*` and `thread.bot-membership.set` commands change, and what ends a bot by
 * itself (`@ryco/contracts/project-bot`). Loaded through `projectBotLoader.ts` on the first such
 * command, or the first command that takes a thread out of a project on a node that has a bot, so
 * nodes without a bot never load it.
 *
 * Imports no value from the boot graph: the loader hands over the helpers it needs.
 *
 * The rules keep two things true: a project's bot is a live, unarchived thread of that project, and
 * a thread is with a bot only while its project has one.
 *
 * @module projectBot
 */
import type {
  OrchestrationCommand,
  OrchestrationEvent,
  OrchestrationProject,
  OrchestrationReadModel,
  OrchestrationThread,
  ProjectBot,
  ThreadBotMembership,
  ThreadId,
} from "@ryco/contracts";
import type { isChatProject } from "@ryco/shared/projectKind";

import type { isThreadLive, isThreadTrashed } from "./commandInvariants.ts";

/** What the boot side hands over (`projectBotLoader.ts`). */
export interface ProjectBotHost {
  readonly isChatProject: typeof isChatProject;
  readonly isThreadLive: typeof isThreadLive;
  readonly isThreadTrashed: typeof isThreadTrashed;
  readonly takesThreadOut: (event: Pick<OrchestrationEvent, "type">) => boolean;
  readonly defaultMaxConcurrent: number;
}

/** One change, as the event that records it. */
export type ProjectBotDraft = {
  [Type in "project.meta-updated" | "thread.bot-membership-updated"]: Pick<
    Extract<OrchestrationEvent, { type: Type }>,
    "type" | "payload"
  >;
}["project.meta-updated" | "thread.bot-membership-updated"];

/** The changes of a command, or why it is refused, in words for the person. */
export type ProjectBotDecision = ReadonlyArray<ProjectBotDraft> | string;

type Threads = Pick<OrchestrationReadModel, "threads">;

export function makeProjectBotRules(host: ProjectBotHost) {
  /** Why neither a bot nor one of its threads may be this one. */
  const unusable = (thread: OrchestrationThread): string | null => {
    if (!host.isThreadLive(thread)) return "This chat was deleted.";
    if (thread.archivedAt !== null) return "Take this chat out of the archive first.";
    return thread.temporary === undefined
      ? null
      : "Keep this chat first. A temporary one deletes itself.";
  };

  /** Not activity: the project's `updatedAt` stays. */
  const botChanged = (project: OrchestrationProject, bot: ProjectBot | null): ProjectBotDraft => ({
    type: "project.meta-updated",
    payload: { projectId: project.id, bot, updatedAt: project.updatedAt },
  });
  const membershipChanged = (
    threadId: ThreadId,
    withBot: ThreadBotMembership | null,
  ): ProjectBotDraft => ({
    type: "thread.bot-membership-updated",
    payload: { threadId, withBot },
  });

  /** The bot goes, and its threads are the person's own again, archived and trashed ones too. */
  const remove = (
    { threads }: Threads,
    project: OrchestrationProject,
  ): ReadonlyArray<ProjectBotDraft> =>
    project.bot
      ? [
          botChanged(project, null),
          ...threads
            .filter(
              (thread) =>
                thread.projectId === project.id &&
                thread.withBot !== undefined &&
                (host.isThreadLive(thread) || host.isThreadTrashed(thread)),
            )
            .map((thread) => membershipChanged(thread.id, null)),
        ]
      : [];

  return {
    remove,

    /** Makes `thread` the project's bot, or changes the bot it is; absent settings stay. */
    set: (
      project: OrchestrationProject,
      thread: OrchestrationThread,
      settings: Pick<
        Extract<OrchestrationCommand, { type: "project.bot.set" }>,
        "paused" | "maxConcurrent"
      >,
      at: string,
    ): ProjectBotDecision => {
      if (host.isChatProject(project)) return "Only a project can have a bot.";
      if (thread.projectId !== project.id) return "This chat belongs to another project.";
      const current = project.bot;
      if (current && current.threadId !== thread.id) {
        return "This project already has a bot. Remove it first.";
      }
      const blocker = unusable(thread);
      if (blocker !== null) return blocker;
      const next: ProjectBot = {
        threadId: thread.id,
        createdAt: current?.createdAt ?? at,
        paused: settings.paused ?? current?.paused ?? false,
        maxConcurrent:
          settings.maxConcurrent ?? current?.maxConcurrent ?? host.defaultMaxConcurrent,
      };
      return current?.paused === next.paused && current.maxConcurrent === next.maxConcurrent
        ? []
        : [botChanged(project, next)];
    },

    /** The person gives `thread` to its project's bot, or takes it back. */
    setMember: (
      project: OrchestrationProject,
      thread: OrchestrationThread,
      member: boolean,
      at: string,
    ): ProjectBotDecision => {
      if (member === (thread.withBot !== undefined)) return [];
      if (!member) return [membershipChanged(thread.id, null)];
      if (!project.bot) return "This project has no bot.";
      if (project.bot.threadId === thread.id) return "This chat is the project's bot.";
      return (
        unusable(thread) ?? [
          membershipChanged(thread.id, { since: at, addedBy: "user", requestId: null }),
        ]
      );
    },

    /**
     * What `events` end by themselves: the bot of a project its thread leaves (archived, in Trash,
     * deleted or moved away), and the membership of a thread that moves to another project.
     */
    endedBy: (
      readModel: OrchestrationReadModel,
      events: ReadonlyArray<Pick<OrchestrationEvent, "type" | "aggregateId">>,
    ): ReadonlyArray<ProjectBotDraft> =>
      events.filter(host.takesThreadOut).flatMap(({ type, aggregateId }) => {
        const project = readModel.projects.find((entry) => entry.bot?.threadId === aggregateId);
        if (project !== undefined) return remove(readModel, project);
        const thread =
          type === "thread.project-moved"
            ? readModel.threads.find((entry) => entry.id === aggregateId)
            : undefined;
        return thread?.withBot === undefined ? [] : [membershipChanged(thread.id, null)];
      }),
  };
}
export type ProjectBotRules = ReturnType<typeof makeProjectBotRules>;
