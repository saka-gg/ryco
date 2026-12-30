import type { ScopedThreadRef } from "@ryco/contracts";
import type { ThreadTemporary } from "@ryco/contracts/temporary-thread";
import { threadTagKey } from "@ryco/shared/threadTags";

/**
 * Sharing mode: while the screen is shared or recorded, threads with a tag the person marked
 * "Hide while sharing", and temporary chats, leave every list, and their titles leave
 * notifications. Each app decides
 * whether it is sharing (a manual toggle everywhere, the OS capture flag where the platform
 * reports one); this module holds the one rule all of them apply. See docs/sharing-mode.md.
 */
export interface SharingPrivacy {
  /** Sharing mode is on: the manual toggle, or a capture the platform reported. */
  readonly active: boolean;
  /** The private tags, compared by `threadTagKey`. */
  readonly privateTagKeys: ReadonlySet<string>;
}

export const SHARING_PRIVACY_OFF: SharingPrivacy = Object.freeze({
  active: false,
  privateTagKeys: new Set<string>(),
});

/** Stands in for a private thread's title wherever one must still be named while sharing. */
export const PRIVATE_THREAD_TITLE = "Private thread";

/** A thread as lists hold it; archived stubs included. */
interface TaggedThread {
  readonly title: string;
  readonly tags?: ReadonlyArray<string> | undefined;
  readonly temporary?: ThreadTemporary | undefined;
}

/** Whether sharing mode is on: the manual toggle or a capture the platform reported. */
export function isSharingModeActive(input: {
  readonly manual: boolean;
  readonly captured: boolean;
}): boolean {
  return input.manual || input.captured;
}

export function createSharingPrivacy(input: {
  readonly active: boolean;
  readonly privateTags: ReadonlyArray<string>;
}): SharingPrivacy {
  if (!input.active || input.privateTags.length === 0) {
    return input.active
      ? { active: true, privateTagKeys: SHARING_PRIVACY_OFF.privateTagKeys }
      : SHARING_PRIVACY_OFF;
  }
  return { active: true, privateTagKeys: new Set(input.privateTags.map(threadTagKey)) };
}

/** Whether a private tag is among `tags`. */
export function hasPrivateThreadTag(
  tags: ReadonlyArray<string> | undefined,
  privateTagKeys: ReadonlySet<string>,
): boolean {
  if (!tags || tags.length === 0 || privateTagKeys.size === 0) return false;
  return tags.some((tag) => privateTagKeys.has(threadTagKey(tag)));
}

/** Whether the thread is hidden now: sharing mode is on, and it is temporary or carries a private tag. */
export function isThreadHiddenWhileSharing(thread: TaggedThread, privacy: SharingPrivacy): boolean {
  return (
    privacy.active &&
    (thread.temporary !== undefined || hasPrivateThreadTag(thread.tags, privacy.privateTagKeys))
  );
}

/**
 * Whether a name kept apart from its thread (a fork's record of its source, an undo notice) is
 * hidden now. Of a thread that is not here (any more) nobody can say whether it is private, so
 * its name is hidden too.
 */
export function isKeptNameHiddenWhileSharing(
  thread: TaggedThread | undefined,
  privacy: SharingPrivacy,
): boolean {
  return privacy.active && (thread === undefined || isThreadHiddenWhileSharing(thread, privacy));
}

/** The threads a list shows now; the same array when none is hidden. */
export function visibleThreadsWhileSharing<T extends TaggedThread>(
  threads: ReadonlyArray<T>,
  privacy: SharingPrivacy,
): ReadonlyArray<T> {
  if (!privacy.active) return threads;
  const visible = threads.filter((thread) => !isThreadHiddenWhileSharing(thread, privacy));
  return visible.length === threads.length ? threads : visible;
}

/** The title to show for a thread now: `PRIVATE_THREAD_TITLE` while it is hidden. */
export function threadTitleWhileSharing(thread: TaggedThread, privacy: SharingPrivacy): string {
  return isThreadHiddenWhileSharing(thread, privacy) ? PRIVATE_THREAD_TITLE : thread.title;
}

/** Reads titles by thread id as they may show now; undefined for a thread that is not listed. */
export function threadTitleReaderWhileSharing(
  threads: Readonly<Record<string, TaggedThread | undefined>> | undefined,
  privacy: SharingPrivacy,
): (threadId: string) => string | undefined {
  return (threadId) => {
    const thread = threads?.[threadId];
    return thread && threadTitleWhileSharing(thread, privacy);
  };
}

/** Undo notices as they may show now: without the name of a thread that is hidden. */
export function undoNoticesWhileSharing<
  Notice extends {
    readonly target: ScopedThreadRef;
    readonly threadTitle?: string | undefined;
  },
>(
  notices: ReadonlyArray<Notice>,
  privacy: SharingPrivacy,
  readThread: (target: ScopedThreadRef) => TaggedThread | undefined,
): ReadonlyArray<Notice> {
  if (!privacy.active) return notices;
  return notices.map((notice) =>
    isKeptNameHiddenWhileSharing(readThread(notice.target), privacy)
      ? { ...notice, threadTitle: undefined }
      : notice,
  );
}
