import type { ServerProviderSkill } from "@ryco/contracts";
import type { ComposerInlineToken } from "@ryco/shared/composerInlineTokens";
import { threadIdFromMentionPath } from "@ryco/shared/threadMentions";

/** What the composer's field draws in place of a mention or skill in the text. */
export interface ComposerChip {
  readonly kind: "file" | "chat" | "skill";
  /** In UTF-16 units. */
  readonly start: number;
  readonly end: number;
  readonly label: string;
}

function basename(path: string): string {
  const separator = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return separator >= 0 ? path.slice(separator + 1) : path;
}

export function skillLabelsByName(
  skills: ReadonlyArray<Pick<ServerProviderSkill, "name" | "displayName">>,
): ReadonlyMap<string, string> {
  return new Map(skills.map((skill) => [skill.name, skill.displayName?.trim() || skill.name]));
}

/** A skill's display name, a mentioned chat's title (`@thread:<id>`), or a file's base name. */
export function composerChip(
  { type, value, start, end }: ComposerInlineToken,
  names: {
    readonly skillLabels: ReadonlyMap<string, string>;
    readonly threadTitles: ReadonlyMap<string, string> | undefined;
  },
): ComposerChip {
  if (type === "skill") {
    return { kind: "skill", start, end, label: names.skillLabels.get(value) ?? value };
  }
  const threadId = threadIdFromMentionPath(value);
  return threadId
    ? { kind: "chat", start, end, label: names.threadTitles?.get(threadId) ?? "Thread" }
    : { kind: "file", start, end, label: basename(value) };
}
