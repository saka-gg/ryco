import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { EnvironmentId, ThreadId, TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Work groups: threads that work together, listed together. A thread belongs to the group of the
 * thread that started it, on this node (`ThreadLineage`) or on a linked one (`startedBy`), and a
 * thread nobody started joins the threads it exchanges messages with (`peers`).
 *
 * This is what one thread records about its group. Provenance for display only: it never grants
 * access and never counts against delegation limits. Clients put the groups together
 * (`planWorkGroups` in `@ryco/client-runtime`), because its threads may live on several nodes.
 */

/** Characters a group's title may hold, after trimming. */
export const WORK_GROUP_TITLE_MAX_LENGTH = 120;
/** Threads one thread remembers having received messages from, the newest first. */
export const WORK_GROUP_PEERS_MAX = 16;

export const WorkGroupTitle = TrimmedNonEmptyString.check(
  Schema.isMaxLength(WORK_GROUP_TITLE_MAX_LENGTH),
  Schema.makeFilter((value: string) =>
    /\p{Cc}/u.test(value) ? "A group title must be a single line of text." : true,
  ),
);
export type WorkGroupTitle = typeof WorkGroupTitle.Type;

/** A thread of the group; without `environmentId` it is on the node that recorded it. */
export const WorkGroupPeer = Schema.Struct({
  environmentId: Schema.optionalKey(EnvironmentId),
  threadId: ThreadId,
});
export type WorkGroupPeer = typeof WorkGroupPeer.Type;

/** The thread on a linked node that started this one, as the link identified that node. */
export const WorkGroupStartedBy = Schema.Struct({
  environmentId: EnvironmentId,
  threadId: ThreadId,
  /** What the user calls that node, for when a client is not connected to it. */
  nodeLabel: Schema.String.check(Schema.isMaxLength(120)),
});
export type WorkGroupStartedBy = typeof WorkGroupStartedBy.Type;

export const ThreadWorkGroup = Schema.Struct({
  startedBy: Schema.optionalKey(WorkGroupStartedBy),
  /** Threads whose agents sent this one a message. */
  peers: Schema.optionalKey(Schema.Array(WorkGroupPeer)),
  /** The generated title, kept by the thread the group starts from. */
  title: Schema.optionalKey(Schema.String),
  /** The user's own title; it wins over the generated one. */
  customTitle: Schema.optionalKey(Schema.String),
});
export type ThreadWorkGroup = typeof ThreadWorkGroup.Type;

/**
 * A work group as stored and sent (shells, events). Lenient, so a later rule never fails a whole
 * thread or snapshot: a value that does not decode reads as nothing recorded.
 */
export const StoredThreadWorkGroup = ThreadWorkGroup.pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.some({} as ThreadWorkGroup))),
);
export type StoredThreadWorkGroup = typeof StoredThreadWorkGroup.Type;
