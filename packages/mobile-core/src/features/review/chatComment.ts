import type { DiffExcerpt } from "./model/diffDocument.ts";

/** More of them would bury the comment; the agent has the file. */
const MAX_QUOTED_LINES = 40;
const MAX_QUOTED_CHARS = 8_000;

/** A fence that nothing in the lines closes. */
function fenceFor(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/gu) ?? []).map((run) => run.length));
  return "`".repeat(Math.max(3, longest + 1));
}

/** A comment on lines as it stands in a message: where they are, what they say, what was said. */
export function chatComment(input: {
  readonly path: string;
  readonly label: string;
  readonly quote: DiffExcerpt;
  readonly body: string;
}): string {
  const all = input.quote.text.split("\n").map((line, at) => `${input.quote.kinds[at]}${line}`);
  const lines = all.slice(0, MAX_QUOTED_LINES);
  const text = lines.join("\n");
  const shown = text.slice(0, MAX_QUOTED_CHARS);
  const quoted = lines.length < all.length || shown.length < text.length ? `${shown}\n…` : shown;
  const fence = fenceFor(quoted);
  const pathFence = input.path.includes("`") ? "``" : "`";
  return [
    `${pathFence}${input.path}${pathFence} · ${input.label}`,
    `${fence}diff\n${quoted}\n${fence}`,
    input.body.trim(),
  ].join("\n\n");
}

/** Behind what is written already, as a paragraph of its own. */
export const appended = (current: string, text: string): string =>
  current.trim() === "" ? text : `${current.trimEnd()}\n\n${text}`;
