/**
 * ThreadTitleRegeneration - names a thread again from its conversation, on demand
 * (`threads.regenerateTitle`). One instance per process, so a regeneration already running for a
 * thread is seen by every connection.
 *
 * @module ThreadTitleRegeneration
 */
import type {
  ThreadId,
  ThreadTitleRegenerateResult,
  ThreadTitleRegenerationError,
} from "@ryco/contracts";
import { Context } from "effect";
import type { Effect } from "effect";

import type { WorkGroupTitleThread } from "../threadTitleGeneration.ts";

export interface ThreadTitleRegenerationShape {
  /**
   * Generates a title from the thread's first and latest user messages, with the text
   * generation model and the `threadTitleMaxWords` setting first-turn titles use, and writes it
   * unless the thread was renamed meanwhile. Fails `busy` while a regeneration of the same
   * thread runs.
   */
  readonly regenerate: (
    threadId: ThreadId,
  ) => Effect.Effect<ThreadTitleRegenerateResult, ThreadTitleRegenerationError>;
  /**
   * Names the work group `threadId` works in, once: after its first other threads (`others`)
   * started or were written to. The thread the group starts from keeps the title. Does nothing
   * when it has one, or when the group starts on another node, which names it. Never fails: a
   * group without a title shows the title of the thread it starts from.
   */
  readonly nameWorkGroup: (input: {
    readonly threadId: ThreadId;
    readonly others: ReadonlyArray<WorkGroupTitleThread>;
  }) => Effect.Effect<void>;
}

export class ThreadTitleRegeneration extends Context.Service<
  ThreadTitleRegeneration,
  ThreadTitleRegenerationShape
>()("ryco/orchestration/Services/ThreadTitleRegeneration") {}
