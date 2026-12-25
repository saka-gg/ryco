import { createSharingPrivacy, type SharingPrivacy } from "@ryco/client-runtime/state/threads";

/** Holds every tag: which ones are private cannot be read, so each may be. */
class EveryTag extends Set<string> {
  override has(): boolean {
    return true;
  }
}
const EVERY_TAG_PRIVATE: SharingPrivacy = {
  active: true,
  // Not empty, which would say that nothing is private.
  privateTagKeys: new EveryTag(["*"]),
};

/** What sharing mode hides on this phone, also while its preferences cannot be read. */
export function resolveSharingPrivacy(input: {
  /** The mode is on: by its switch, or because the screen is captured. */
  readonly isActive: boolean;
  /** The stored preferences did not load, so nobody knows the private tags. */
  readonly isUnreadable: boolean;
  readonly privateTags: ReadonlyArray<string>;
}): SharingPrivacy {
  // Also with tags chosen since: they join the stored ones.
  if (input.isUnreadable && input.isActive) return EVERY_TAG_PRIVATE;
  return createSharingPrivacy({
    active: input.isActive,
    privateTags: input.isUnreadable ? [] : input.privateTags,
  });
}
