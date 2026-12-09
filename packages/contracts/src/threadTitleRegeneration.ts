import * as Schema from "effect/Schema";

import { ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * `threads.regenerateTitle`: generate a new title for a thread from its conversation, with the
 * text generation model and the `threadTitleMaxWords` setting of first-turn titles. Only on nodes
 * that advertise `threadTitleRegeneration`.
 */
export const ThreadTitleRegenerateInput = Schema.Struct({
  threadId: ThreadId,
});
export type ThreadTitleRegenerateInput = typeof ThreadTitleRegenerateInput.Type;

export const ThreadTitleRegenerateResult = Schema.Struct({
  /** The thread's title now: the generated one, or the one a rename set meanwhile. */
  title: TrimmedNonEmptyString,
  /**
   * False when the thread was renamed while the title was generated: that rename stands and the
   * generated title was dropped.
   */
  applied: Schema.Boolean,
});
export type ThreadTitleRegenerateResult = typeof ThreadTitleRegenerateResult.Type;

export const ThreadTitleRegenerationErrorReason = Schema.Literals([
  /** A title is already being generated for this thread. */
  "busy",
  /** The thread does not exist or was deleted. */
  "thread-unavailable",
  /** The thread has no message with text to name it from. */
  "no-messages",
  /** No text generation provider can run now (signed out, failing or disabled). */
  "provider-unavailable",
  /** Generating or saving the title failed. */
  "failed",
]);
export type ThreadTitleRegenerationErrorReason = typeof ThreadTitleRegenerationErrorReason.Type;

export class ThreadTitleRegenerationError extends Schema.TaggedError<ThreadTitleRegenerationError>()(
  "ThreadTitleRegenerationError",
  {
    message: Schema.String,
    reason: ThreadTitleRegenerationErrorReason,
  },
) {}
