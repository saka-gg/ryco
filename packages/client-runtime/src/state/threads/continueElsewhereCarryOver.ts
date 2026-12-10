/**
 * What a moved thread takes along that lives beside it on the nodes, not in it
 * (docs/thread-forks.md#continue-on-another-computer, #48622): the pull requests its workspace
 * links and the watches on them, and the Tasks that point at it. Moved once the target made the
 * thread, by the client (the nodes never talk):
 *
 * - each pull request is linked to the moved thread's new workspace on the target;
 * - each watch starts again on the target with the same news and Auto-fix CI choices; the
 *   source's ends with the original's archive, or here when the original could not be marked;
 * - each Task of the source that links the thread, or started it, links the moved thread
 *   instead (a link to a chat on another machine).
 *
 * Every step is best effort and idempotent (a retry finds its work done); what could not move is
 * returned as warnings, never thrown, so the move itself stands.
 *
 * @module continueElsewhereCarryOver
 */
import type {
  EnvironmentId,
  LinkWorktreePullRequestInput,
  LocalTask,
  LocalTaskLink,
  LocalTaskListInput,
  LocalTaskListResult,
  LocalTaskUpdateInput,
  SourceControlSetPullRequestWatchInput,
  ThreadForkResult,
  ThreadId,
} from "@ryco/contracts";
import { LOCAL_TASK_MAX_LINKS } from "@ryco/contracts/local-tasks";

import { pullRequestWatchInput } from "./pullRequestWatch.ts";

/** A pull request the source workspace links. */
export interface ContinueElsewherePullRequest {
  readonly number: number;
  readonly url: string | null;
}

/** An active watch of the source thread, with the choices it was started with. */
export interface ContinueElsewhereWatch {
  readonly number: number;
  readonly url: string;
  readonly news: boolean;
  readonly autoFix: boolean;
}

export interface ContinueElsewhereCarryOverInput {
  readonly result: Pick<ThreadForkResult, "threadId" | "checkout">;
  readonly source: { readonly threadId: ThreadId };
  readonly target: { readonly environmentId: EnvironmentId; readonly label: string };
  readonly pullRequests: ReadonlyArray<ContinueElsewherePullRequest>;
  readonly watches: ReadonlyArray<ContinueElsewhereWatch>;
  /** The original was marked (archived), which ended its watches already. */
  readonly sourceMarked: boolean;
  readonly ports: {
    /** On the target. Absent: the node can't link pull requests from here. */
    readonly linkPullRequest?:
      | ((input: LinkWorktreePullRequestInput) => Promise<unknown>)
      | undefined;
    /** On the target. */
    readonly setTargetWatch?:
      | ((input: SourceControlSetPullRequestWatchInput) => Promise<unknown>)
      | undefined;
    /** On the source: stops a watch the original kept (it could not be marked). */
    readonly setSourceWatch?:
      | ((input: SourceControlSetPullRequestWatchInput) => Promise<unknown>)
      | undefined;
    /** The source's Tasks. */
    readonly listTasks?: ((input: LocalTaskListInput) => Promise<LocalTaskListResult>) | undefined;
    readonly updateTask?: ((input: LocalTaskUpdateInput) => Promise<unknown>) | undefined;
  };
}

/** Task pages read at most (100 each): a node with more Tasks keeps the rest's links. */
const MAX_TASK_PAGES = 20;

/**
 * The links of a Task once the thread moved: a link to the original becomes one to the moved
 * thread, in place; a Task that started the original gains one. Null when the Task has nothing to
 * do with the thread or already links the moved one; `"full"` when it has no room for the link.
 */
export function movedTaskLinks(
  task: Pick<LocalTask, "links" | "delegations">,
  move: {
    readonly sourceThreadId: ThreadId;
    readonly targetEnvironmentId: EnvironmentId;
    readonly targetThreadId: ThreadId;
    readonly machineLabel: string;
  },
): ReadonlyArray<LocalTaskLink> | "full" | null {
  const label = move.machineLabel.trim().slice(0, 120);
  const moved: LocalTaskLink = {
    kind: "thread",
    threadId: move.targetThreadId,
    environmentId: move.targetEnvironmentId,
    ...(label.length > 0 ? { machineLabel: label } : {}),
  };
  const isMoved = (link: LocalTaskLink) =>
    link.kind === "thread" &&
    link.environmentId === move.targetEnvironmentId &&
    link.threadId === move.targetThreadId;
  const isOriginal = (link: LocalTaskLink) =>
    link.kind === "thread" &&
    link.environmentId === undefined &&
    link.threadId === move.sourceThreadId;
  if (task.links.some(isMoved)) return null;
  const index = task.links.findIndex(isOriginal);
  if (index !== -1) return task.links.map((link, at) => (at === index ? moved : link));
  if (!task.delegations.some((delegation) => delegation.threadId === move.sourceThreadId)) {
    return null;
  }
  return task.links.length >= LOCAL_TASK_MAX_LINKS ? "full" : [...task.links, moved];
}

const reasonOf = (error: unknown): string =>
  error instanceof Error && error.message.trim().length > 0 ? error.message : "it was refused";

export async function carryOverContinueElsewhere(
  input: ContinueElsewhereCarryOverInput,
): Promise<ReadonlyArray<string>> {
  const { ports, result, target } = input;
  const warnings: string[] = [];
  const worktreeId = result.checkout.kind === "new-worktree" ? result.checkout.worktreeId : null;

  // Pull requests: linked to the new workspace (a watched one is linked by its watch below).
  const watched = new Set(input.watches.map((watch) => watch.number));
  for (const pullRequest of input.pullRequests) {
    if (watched.has(pullRequest.number)) continue;
    if (worktreeId === null || ports.linkPullRequest === undefined) {
      warnings.push(`Pull request #${pullRequest.number} stayed linked on this machine only.`);
      continue;
    }
    try {
      await ports.linkPullRequest({
        worktreeId,
        reference: pullRequest.url ?? `#${pullRequest.number}`,
      } as LinkWorktreePullRequestInput);
    } catch (error) {
      warnings.push(
        `Pull request #${pullRequest.number} couldn't be linked on ${target.label} (${reasonOf(error)}).`,
      );
    }
  }

  // Watches: started on the moved thread with the same choices; the original's end.
  for (const watch of input.watches) {
    if (!watch.news && !watch.autoFix) continue;
    if (ports.setTargetWatch === undefined) {
      warnings.push(`Watching #${watch.number} didn't move: ${target.label} can't watch it yet.`);
    } else {
      try {
        await ports.setTargetWatch({
          threadId: result.threadId,
          number: watch.number,
          url: watch.url,
          news: watch.news,
          autoFix: watch.autoFix,
        } as SourceControlSetPullRequestWatchInput);
      } catch (error) {
        warnings.push(
          `Watching #${watch.number} couldn't start on ${target.label} (${reasonOf(error)}).`,
        );
        continue;
      }
    }
    if (!input.sourceMarked && ports.setSourceWatch !== undefined) {
      await ports
        .setSourceWatch(
          pullRequestWatchInput(
            { threadId: input.source.threadId, number: watch.number, url: watch.url },
            "stop",
          ),
        )
        .catch(() => undefined);
    }
  }

  // Tasks of the source that point at the thread now point at the moved one.
  if (ports.listTasks !== undefined && ports.updateTask !== undefined) {
    try {
      let afterId: string | undefined;
      for (let page = 0; page < MAX_TASK_PAGES; page += 1) {
        const listed = await ports.listTasks({
          limit: 100,
          ...(afterId !== undefined ? { afterId } : {}),
        });
        for (const task of listed.tasks) {
          const links = movedTaskLinks(task, {
            sourceThreadId: input.source.threadId,
            targetEnvironmentId: target.environmentId,
            targetThreadId: result.threadId,
            machineLabel: target.label,
          });
          if (links === null) continue;
          if (links === "full") {
            warnings.push(
              `The task "${task.title}" has no room for a link to the moved thread; it still links the original.`,
            );
            continue;
          }
          await ports
            .updateTask({ taskId: task.taskId, expectedRevision: task.revision, links })
            .catch((error: unknown) => {
              warnings.push(
                `The task "${task.title}" still links the original (${reasonOf(error)}).`,
              );
            });
        }
        if (listed.nextCursor === null) break;
        afterId = listed.nextCursor;
      }
    } catch (error) {
      warnings.push(`Linked tasks still point at the original (${reasonOf(error)}).`);
    }
  }
  return warnings;
}
