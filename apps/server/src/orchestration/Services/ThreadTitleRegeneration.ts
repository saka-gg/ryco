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
}

export class ThreadTitleRegeneration extends Context.Service<
  ThreadTitleRegeneration,
  ThreadTitleRegenerationShape
>()("ryco/orchestration/Services/ThreadTitleRegeneration") {}
