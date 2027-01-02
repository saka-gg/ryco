import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Project bots: one thread of a project that hands out its work and keeps track of it. The project
 * names its bot (`bot`), so there is never a second one; a thread only says that it is with its
 * project's bot (`withBot`). Membership changes over a thread's life, so it is not lineage, which
 * is fixed when a thread is created.
 *
 * A thread is with a bot only while its project has one: removing the bot, or its thread leaving
 * the project (archived, in Trash, deleted or moved), gives the project's threads back.
 */

/** Threads of a bot that may work at once; more of them wait. */
export const PROJECT_BOT_MAX_CONCURRENT_DEFAULT = 3;
export const PROJECT_BOT_MAX_CONCURRENT_LIMIT = 6;

export const ProjectBotMaxConcurrent = Schema.Int.check(
  Schema.isBetween({ minimum: 1, maximum: PROJECT_BOT_MAX_CONCURRENT_LIMIT }),
);
export type ProjectBotMaxConcurrent = typeof ProjectBotMaxConcurrent.Type;

export const ProjectBot = Schema.Struct({
  /** The bot's own thread, in the same project. */
  threadId: ThreadId,
  createdAt: IsoDateTime,
  /** A paused bot starts nothing and is not woken. */
  paused: Schema.Boolean,
  /** Unchecked here: a later, higher limit must still read. Commands check it. */
  maxConcurrent: Schema.Int,
});
export type ProjectBot = typeof ProjectBot.Type;

/**
 * As stored and sent (shells, events); null for a project without a bot. Lenient, so a later rule
 * never fails a whole project or snapshot: a value that does not decode reads as no bot.
 */
export const StoredProjectBot = Schema.NullOr(ProjectBot).pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.some(null))),
);
export type StoredProjectBot = typeof StoredProjectBot.Type;

export const ThreadBotMembership = Schema.Struct({
  since: IsoDateTime,
  /** `bot`: it started the thread. `user`: the person gave it one of their own. */
  addedBy: Schema.Literals(["bot", "user"]),
  /** The request it works on: the jobs of one message share it. Null for a thread the user gave. */
  requestId: Schema.NullOr(TrimmedNonEmptyString),
});
export type ThreadBotMembership = typeof ThreadBotMembership.Type;

/** As stored and sent. Lenient: a value that does not decode still reads as with the bot. */
export const StoredThreadBotMembership = ThreadBotMembership.pipe(
  Schema.catchDecoding(() =>
    Effect.succeed(
      Option.some<ThreadBotMembership>({
        since: "1970-01-01T00:00:00.000Z",
        addedBy: "user",
        requestId: null,
      }),
    ),
  ),
);
export type StoredThreadBotMembership = typeof StoredThreadBotMembership.Type;

/** Null first: the lenient form would read null, which says that the thread left, as a member. */
export const StoredThreadBotMembershipChange = Schema.Union([
  Schema.Null,
  StoredThreadBotMembership,
]);
