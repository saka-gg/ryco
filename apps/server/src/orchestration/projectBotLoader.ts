/**
 * The boot side of the project bot rules (`projectBot.ts`): a cached `import()` of them with the
 * boot-side helpers they use, and the cheap check that tells the decider whether a command's
 * events can end a bot at all. Until a project gets a bot, the rules never load.
 *
 * @module projectBotLoader
 */
import {
  PROJECT_BOT_MAX_CONCURRENT_DEFAULT,
  type OrchestrationEvent,
  type OrchestrationReadModel,
} from "@ryco/contracts";
import { isChatProject } from "@ryco/shared/projectKind";
import { Effect } from "effect";

import { isThreadLive, isThreadTrashed } from "./commandInvariants.ts";
import type { ProjectBotRules } from "./projectBot.ts";

/** Whether an event takes its thread out of its project: archived, in Trash, deleted or moved. */
const takesThreadOut = ({ type }: Pick<OrchestrationEvent, "type">): boolean =>
  type === "thread.archived" ||
  type === "thread.trashed" ||
  type === "thread.deleted" ||
  type === "thread.project-moved";

/** Whether `events` can end a bot (`ProjectBotRules.endedBy`): no other command waits for them. */
export const projectBotConcernedBy = (
  readModel: OrchestrationReadModel,
  events: ReadonlyArray<Pick<OrchestrationEvent, "type">>,
): boolean => events.some(takesThreadOut) && readModel.projects.some((project) => project.bot);

let loaded: Promise<ProjectBotRules> | undefined;

/** The rules, loaded once per process on first use. */
export const loadProjectBotRules: Effect.Effect<ProjectBotRules> = Effect.promise(
  () =>
    (loaded ??= import("./projectBot.ts").then((module) =>
      module.makeProjectBotRules({
        isChatProject,
        isThreadLive,
        isThreadTrashed,
        takesThreadOut,
        defaultMaxConcurrent: PROJECT_BOT_MAX_CONCURRENT_DEFAULT,
      }),
    )),
);
