import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";

import { deleteClaudeConversation } from "./claudeConversationFiles.ts";

const SESSION = "0b9b2b0e-5f0a-4c39-9d5e-2f3f6f0b1a11";
const OTHER = "7c1d9d52-6c0e-4a57-8f0a-91c1f2f3d4e5";

let root: string;
const write = async (...segments: ReadonlyArray<string>) => {
  const file = path.join(root, ...segments);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, "private");
};
const files = async () =>
  (await fs.readdir(root, { recursive: true, withFileTypes: true }))
    .filter((entry) => !entry.isDirectory())
    .map((entry) => path.relative(root, path.join(entry.parentPath, entry.name)))
    .toSorted();

beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-claude-conversation-"));
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

describe("deleteClaudeConversation", () => {
  it("removes everything named after the session and nothing else", async () => {
    await write("projects", "-code-app", `${SESSION}.jsonl`);
    await write("projects", "-code-app", SESSION, "subagents", "agent-1.jsonl");
    await write("file-history", SESSION, "a@v1");
    await write("todos", `${SESSION}-agent-${SESSION}.json`);
    await write("projects", "-code-app", `${OTHER}.jsonl`);
    await write("todos", `${OTHER}-agent-${OTHER}.json`);
    await write("settings.json");
    expect(await deleteClaudeConversation({ root, sessionId: SESSION })).toBe(true);
    expect(await files()).toEqual([
      path.join("projects", "-code-app", `${OTHER}.jsonl`),
      "settings.json",
      path.join("todos", `${OTHER}-agent-${OTHER}.json`),
    ]);
    expect(await deleteClaudeConversation({ root, sessionId: SESSION })).toBe(false);
  });

  it("never follows a link out of the config root", async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-claude-outside-"));
    await fs.writeFile(path.join(outside, "keep.txt"), "mine");
    await fs.mkdir(path.join(root, "projects", "-code-app"), { recursive: true });
    await fs.symlink(outside, path.join(root, "projects", "-code-app", SESSION));
    expect(await deleteClaudeConversation({ root, sessionId: SESSION })).toBe(true);
    expect(await fs.readdir(outside)).toEqual(["keep.txt"]);
    await fs.rm(outside, { recursive: true });
  });

  it.each(["..", "", "*", "projects", `../${SESSION}`])("refuses %j as a session", async (id) => {
    await write("projects", "-code-app", `${SESSION}.jsonl`);
    expect(await deleteClaudeConversation({ root, sessionId: id })).toBe(false);
    expect(await files()).toHaveLength(1);
  });
});
