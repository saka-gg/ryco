/**
 * threadTemporary - how a thread's temporary state changes (`@ryco/contracts/temporary-thread`).
 *
 * Pure rules of the `thread.create`, `thread.temporary.*` and fork deciders; when a temporary chat
 * is deleted is `@ryco/shared/temporaryThread` and `temporaryThreadServices.ts`.
 *
 * @module threadTemporary
 */
import {
  MANUAL_TEMPORARY_THREAD_RULE,
  type OrchestrationReadModel,
  type OrchestrationThread,
  type TemporaryThreadRule,
  type ThreadId,
  type ThreadTemporary,
} from "@ryco/contracts";

import { isThreadLive } from "./commandInvariants.ts";

/** A thread the person starts as temporary. */
export const startedTemporary = (rule: TemporaryThreadRule, at: string): ThreadTemporary => ({
  rule,
  since: at,
});

/** A thread a temporary chat's agent starts goes, or is kept, with that chat. */
export const delegatedTemporary = (
  parent: Pick<OrchestrationThread, "id" | "temporary">,
  at: string,
): ThreadTemporary | undefined =>
  parent.temporary === undefined
    ? undefined
    : { rule: MANUAL_TEMPORARY_THREAD_RULE, since: at, parentThreadId: parent.id };

/** A fork holds what its source said, so it is temporary too: by the same rule, on its own clock. */
export const forkedTemporary = (
  source: Pick<OrchestrationThread, "temporary"> | null,
  at: string,
): ThreadTemporary | undefined =>
  source?.temporary === undefined ? undefined : startedTemporary(source.temporary.rule, at);

/** The live threads that go with this one: those its agent started, and theirs. */
export function temporaryDescendants(
  readModel: Pick<OrchestrationReadModel, "threads">,
  threadId: ThreadId,
): ReadonlyArray<OrchestrationThread> {
  const found: OrchestrationThread[] = [];
  const parents = [threadId];
  const seen = new Set<ThreadId>(parents);
  for (let parent = parents.pop(); parent !== undefined; parent = parents.pop()) {
    for (const thread of readModel.threads) {
      if (thread.temporary?.parentThreadId !== parent || seen.has(thread.id)) continue;
      seen.add(thread.id);
      parents.push(thread.id);
      if (isThreadLive(thread)) found.push(thread);
    }
  }
  return found;
}
