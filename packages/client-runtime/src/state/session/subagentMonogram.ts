import { splitSubagentLabelScope } from "./subagentIdentity.ts";

/** Task verbs say what an agent does, not which agent it is. */
const MONOGRAM_SKIPPED_VERBS: ReadonlySet<string> = new Set([
  "add",
  "analyze",
  "audit",
  "build",
  "check",
  "compare",
  "create",
  "debug",
  "design",
  "document",
  "draft",
  "explore",
  "find",
  "fix",
  "implement",
  "inspect",
  "investigate",
  "look",
  "map",
  "plan",
  "read",
  "refactor",
  "research",
  "review",
  "run",
  "scan",
  "search",
  "summarize",
  "test",
  "trace",
  "update",
  "validate",
  "verify",
  "write",
]);

const MONOGRAM_SKIPPED_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "and",
  "for",
  "in",
  "of",
  "on",
  "the",
  "to",
  "with",
]);

/**
 * Initials for an agent's monogram avatar, from its row label: "Trace Ryco
 * worktree flow" → "RW", "verify:implementor" → "IM", "Explore 2" → "E2". A
 * leading task verb and filler words are skipped while two words remain, so
 * agents launched for related tasks still read apart.
 */
export function subagentMonogramInitials(label: string): string {
  const words = splitSubagentLabelScope(label)
    .name.replace(/([\p{Ll}\d])(\p{Lu})/gu, "$1 $2")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 0);
  const meaningful = words.filter((word) => !MONOGRAM_SKIPPED_WORDS.has(word.toLowerCase()));
  const candidates = meaningful.length > 0 ? meaningful : words;
  const named =
    candidates.length > 2 && MONOGRAM_SKIPPED_VERBS.has(candidates[0]!.toLowerCase())
      ? candidates.slice(1)
      : candidates;
  if (named.length === 0) {
    return "?";
  }
  // One word alone gives its first two letters: "Links" and "Layout" both start with L.
  const initials =
    named.length === 1
      ? Array.from(named[0]!).slice(0, 2)
      : named.slice(0, 2).map((word) => Array.from(word)[0]!);
  return initials.join("").toLocaleUpperCase();
}
