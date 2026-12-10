import { threadTagKey } from "@ryco/shared/threadTags";

// Settings-only, so it stays out of the lists' sharing-mode rule in `sharingPrivacy.ts`.

/** Marks or unmarks `tag` private; keeps the list's spelling and drops case-insensitive duplicates. */
export function setPrivateThreadTag(
  current: ReadonlyArray<string>,
  tag: string,
  isPrivate: boolean,
): ReadonlyArray<string> {
  const key = threadTagKey(tag);
  const rest = current.filter((candidate) => threadTagKey(candidate) !== key);
  if (!isPrivate) return rest.length === current.length ? current : rest;
  return rest.length === current.length ? [...current, tag.trim()] : current;
}
