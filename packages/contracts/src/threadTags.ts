import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { TrimmedNonEmptyString } from "./baseSchemas.ts";

/**
 * Thread tags: short labels a person puts on threads to group them (`thread.tag.set`). Tags are
 * not activity, so setting one never moves a thread in recency-ordered lists. They match
 * case-insensitively; a thread keeps the spelling its first tag had. Normalizing and matching
 * live in `@ryco/shared/threadTags`.
 */

/** Characters a tag may hold, after trimming. */
export const THREAD_TAG_MAX_LENGTH = 32;
/** Tags one thread may carry. */
export const THREAD_TAGS_MAX_PER_THREAD = 16;

/** A tag as a command names it: one trimmed line of text. */
export const ThreadTag = TrimmedNonEmptyString.check(
  Schema.isMaxLength(THREAD_TAG_MAX_LENGTH),
  Schema.makeFilter((value: string) =>
    /\p{Cc}/u.test(value) ? "A thread tag must be a single line of text." : true,
  ),
);
export type ThreadTag = typeof ThreadTag.Type;

/**
 * Tags as stored and sent (shells, events). Lenient, so a later tag rule never fails a whole
 * thread or snapshot: a value that does not decode reads as no tags.
 */
export const StoredThreadTags = Schema.Array(Schema.String).pipe(
  Schema.catchDecoding(() => Effect.succeed(Option.some([] as ReadonlyArray<string>))),
);
export type StoredThreadTags = typeof StoredThreadTags.Type;
