/**
 * Writes clipboard data that is still being produced (read from the server,
 * formatted by a module loaded on first use, drawn to a canvas). The write
 * starts while the click is still being handled, with a `ClipboardItem` whose
 * entries are promises: Safari allows clipboard writes only then, and keeps
 * that permission while the data resolves.
 *
 * @module pendingClipboard
 */

/** The clipboard entries by MIME type; `types` must name every entry `data` resolves to. */
export async function writePendingClipboard(
  types: readonly string[],
  data: Promise<Readonly<Record<string, Blob>>>,
): Promise<void> {
  // A failure of `data` is reported through the write; never as unhandled.
  data.catch(() => undefined);
  const clipboard = typeof navigator === "undefined" ? undefined : navigator.clipboard;
  if (!clipboard) throw new Error("Clipboard API unavailable.");
  const entry = (type: string) =>
    data.then((entries) => {
      const blob = entries[type];
      if (!blob) throw new Error(`Nothing to copy as ${type}.`);
      return blob;
    });
  const textOnly = types.length === 1 && types[0] === "text/plain";
  if (typeof ClipboardItem !== "undefined" && typeof clipboard.write === "function") {
    const item = new ClipboardItem(Object.fromEntries(types.map((type) => [type, entry(type)])));
    try {
      await clipboard.write([item]);
      return;
    } catch (error) {
      // Plain text has a second way in; a failed read rejects again below, with its own error.
      if (!textOnly) throw error;
    }
  }
  // Without `ClipboardItem` rich formats fall back to their plain text, when they have one.
  if (!types.includes("text/plain")) throw new Error("This browser cannot copy this format.");
  await clipboard.writeText(await (await entry("text/plain")).text());
}

/** Writes text still being read; see {@link writePendingClipboard}. */
export function writePendingClipboardText(text: Promise<string>): Promise<void> {
  return writePendingClipboard(
    ["text/plain"],
    text.then((value) => ({ "text/plain": new Blob([value], { type: "text/plain" }) })),
  );
}
