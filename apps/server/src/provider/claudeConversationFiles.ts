/**
 * Removes what Claude Code keeps of one session, for a temporary chat that is deleted
 * (docs/temporary-chats.md).
 *
 * Everything is named after the session's id in the instance's config root: the transcript and its
 * subagents (`projects/<project key>/<id>.jsonl`, `projects/<project key>/<id>/`), the copies of
 * edited files (`file-history/<id>/`), and small state (`session-env/<id>/`, `tasks/<id>/`,
 * `todos/<id>*.json`, `debug/<id>.txt`). Nothing else is touched: a session id is a UUID, only
 * entries of these folders with exactly that name are removed, and links are never followed.
 *
 * @module claudeConversationFiles
 */
import { lstat, readdir, rm } from "node:fs/promises";
import path from "node:path";

const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const isAbsent = (cause: unknown): boolean =>
  typeof cause === "object" &&
  cause !== null &&
  "code" in cause &&
  (cause.code === "ENOENT" || cause.code === "ENOTDIR");

async function entriesOf(directory: string): Promise<ReadonlyArray<string>> {
  try {
    return await readdir(directory);
  } catch (cause) {
    if (isAbsent(cause)) return [];
    throw cause;
  }
}

/** Whether anything was there. Rejects when something of the session could not be removed. */
export async function deleteClaudeConversation(input: {
  /** The instance's Claude config root (`CLAUDE_CONFIG_DIR`, else `~/.claude`). */
  readonly root: string;
  readonly sessionId: string;
}): Promise<boolean> {
  const { root, sessionId } = input;
  if (!SESSION_ID.test(sessionId)) return false;
  const targets: string[] = [];
  const projects = path.join(root, "projects");
  for (const project of await entriesOf(projects)) {
    targets.push(
      path.join(projects, project, `${sessionId}.jsonl`),
      path.join(projects, project, sessionId),
    );
  }
  for (const folder of ["file-history", "session-env", "tasks"]) {
    targets.push(path.join(root, folder, sessionId));
  }
  targets.push(path.join(root, "debug", `${sessionId}.txt`));
  const todos = path.join(root, "todos");
  for (const name of await entriesOf(todos)) {
    if (name.startsWith(sessionId) && name.endsWith(".json")) targets.push(path.join(todos, name));
  }
  let found = false;
  for (const target of targets) {
    try {
      await lstat(target);
    } catch (cause) {
      if (isAbsent(cause)) continue;
      throw cause;
    }
    found = true;
    // `rm` removes a link itself, never what it points to.
    await rm(target, { recursive: true, force: true });
  }
  return found;
}
