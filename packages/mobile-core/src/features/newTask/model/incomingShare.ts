/** What other apps share into Ryco becomes the prompt of a new task and its attachments. */

/** Shared text and links, each once, in the order they came. */
export function joinSharedTexts(texts: ReadonlyArray<string>): string {
  return [...new Set(texts.map((text) => text.trim()).filter((text) => text !== ""))].join("\n\n");
}

/** The prompt with the shared text after whatever the user already wrote. */
export function mergeIncomingShareText(prompt: string, shared: string): string {
  if (!shared) return prompt;
  return prompt.trim().length > 0 ? `${prompt.trimEnd()}\n\n${shared}` : shared;
}
