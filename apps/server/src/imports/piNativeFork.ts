/**
 * Pi's own fork (`SessionManager.forkFrom` in `@earendil-works/pi-coding-agent` 1.9), ported to
 * Node so the import needs no Pi process: a new session file in the target folder's session
 * directory, named `<ISO time with : and . as ->_<new id>.jsonl`, holding a new header
 * (`parentSession` = the source file, `cwd` = the target folder) and every other entry of the
 * source as Pi serializes it after loading (a version 2 `hookMessage` role becomes `custom`).
 *
 * The copy is written under a temporary name in the same directory and hard-linked into place, so
 * the final name never holds a partial file and an existing file is never replaced.
 *
 * @module piNativeFork
 */
import { randomBytes, randomUUID } from "node:crypto";
import { link, lstat, mkdir, open, realpath, unlink } from "node:fs/promises";
import path from "node:path";

import { type PiSessionStore, piSessionDirectory } from "../provider/pi/piSessionStore.ts";
import { record } from "./sourceHistory.ts";

/** A version 7 UUID, the kind Pi gives new sessions. */
function uuidv7(): string {
  const bytes = randomBytes(16);
  let millis = Date.now();
  for (let index = 5; index >= 0; index--) {
    bytes[index] = millis % 256;
    millis = Math.floor(millis / 256);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x70;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = bytes.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/**
 * Every entry of a Pi session except headers, as Pi writes them into a fork. The import compares
 * this between a source and its copy: Pi keeps entry ids and parents, so they must be identical.
 */
export function piForkEntries(contents: string): string[] {
  const entries: string[] = [];
  for (const line of contents.split("\n")) {
    if (!line.trim()) continue;
    const entry = record(JSON.parse(line));
    if (entry.type === "session") continue;
    const message = record(entry.message);
    if (entry.type === "message" && message.role === "hookMessage")
      entries.push(JSON.stringify({ ...entry, message: { ...message, role: "custom" } }));
    else entries.push(JSON.stringify(entry));
  }
  return entries;
}

export async function forkPiNative(input: {
  /** The store's real path. */
  readonly root: string;
  readonly store: Pick<PiSessionStore, "custom">;
  /** The source session file (canonical, inside `root`) and the contents the import read. */
  readonly sourceFile: string;
  readonly contents: string;
  /** The canonical target folder. */
  readonly cwd: string;
}): Promise<{ readonly sessionId: string; readonly file: string }> {
  const directory = piSessionDirectory(input.store, input.root, input.cwd);
  if (path.dirname(directory) !== input.root && directory !== input.root)
    throw new Error("The Pi session directory is outside its store.");
  await mkdir(directory, { recursive: true });
  if ((await lstat(directory)).isSymbolicLink() || (await realpath(directory)) !== directory)
    throw new Error("Refusing a linked Pi session directory.");
  const sessionId = uuidv7();
  const timestamp = new Date().toISOString();
  const file = path.join(directory, `${timestamp.replace(/[:.]/g, "-")}_${sessionId}.jsonl`);
  const header = {
    type: "session",
    version: 3,
    id: sessionId,
    timestamp,
    cwd: input.cwd,
    parentSession: input.sourceFile,
  };
  const body = [JSON.stringify(header), ...piForkEntries(input.contents)].join("\n") + "\n";
  const temporary = path.join(directory, `.ryco-pi-fork-${randomUUID()}.tmp`);
  const handle = await open(temporary, "wx", 0o600);
  try {
    try {
      await handle.writeFile(body, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await link(temporary, file);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
  return { sessionId, file };
}
