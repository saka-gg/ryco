import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId } from "./baseSchemas.ts";

/**
 * Temporary chats: threads their node deletes by itself, with everything Ryco kept of them
 * (docs/temporary-chats.md). A thread is created temporary (`temporary` on `thread.create`) or
 * never is; the person can change the rule and keep the thread (`thread.temporary.set`). When it
 * is deleted is decided by the node alone (`temporaryThreadDue` in `@ryco/shared/temporaryThread`).
 */

/** The longest a temporary chat may wait without activity: 30 days. */
export const TEMPORARY_THREAD_MINUTES_MAX = 30 * 24 * 60;

/**
 * What deletes the chat: each on its own, and whichever comes first. With none, only the person
 * does.
 */
export const TemporaryThreadRule = Schema.Struct({
  /** After this many minutes without a message or work; null: never for that. */
  afterMinutes: Schema.NullOr(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: TEMPORARY_THREAD_MINUTES_MAX })),
  ),
  /** Once no app shows it any more. */
  onClose: Schema.Boolean,
  /** Once it is settled. */
  onSettle: Schema.Boolean,
});
export type TemporaryThreadRule = typeof TemporaryThreadRule.Type;

export const MANUAL_TEMPORARY_THREAD_RULE: TemporaryThreadRule = {
  afterMinutes: null,
  onClose: false,
  onSettle: false,
};

/** What a new temporary chat starts with until the person chooses: gone after an hour's silence. */
export const DEFAULT_TEMPORARY_THREAD_RULE: TemporaryThreadRule = {
  afterMinutes: 60,
  onClose: false,
  onSettle: false,
};

export const ThreadTemporary = Schema.Struct({
  rule: TemporaryThreadRule,
  /** When the rule was last set: time without activity never counts from before it. */
  since: IsoDateTime,
  /** Set by the node while no app shows the chat: when it deletes it for that. */
  closesAt: Schema.optionalKey(IsoDateTime),
  /** Started by a temporary chat's agent: deleted, or kept, together with that chat. */
  parentThreadId: Schema.optionalKey(ThreadId),
});
export type ThreadTemporary = typeof ThreadTemporary.Type;

/**
 * As stored and sent (shells, events). Lenient, so a later rule never fails a whole thread or
 * snapshot: a value that does not decode still reads as temporary, deleted by hand only.
 */
export const StoredThreadTemporary = ThreadTemporary.pipe(
  Schema.catchDecoding(() =>
    Effect.succeed(
      Option.some<ThreadTemporary>({
        rule: MANUAL_TEMPORARY_THREAD_RULE,
        since: "1970-01-01T00:00:00.000Z",
      }),
    ),
  ),
);
export type StoredThreadTemporary = typeof StoredThreadTemporary.Type;

/** Null first: the lenient form would read null, which says that the chat is kept, as temporary. */
export const StoredThreadTemporaryChange = Schema.Union([Schema.Null, StoredThreadTemporary]);

/**
 * Drivers whose own copy of a conversation the node deletes with the chat (each one's adapter has
 * `deleteConversation`). Any other provider keeps the files it wrote.
 */
export const DRIVERS_DELETING_CONVERSATIONS: ReadonlySet<string> = new Set([
  "codex",
  "claudeAgent",
  "opencode",
  "copilot",
]);

/** Why the node deleted a temporary chat. `parent`: the chat it belongs to went. */
export const TemporaryThreadDeletionReason = Schema.Literals([
  "inactive",
  "closed",
  "settled",
  "parent",
]);
export type TemporaryThreadDeletionReason = typeof TemporaryThreadDeletionReason.Type;
