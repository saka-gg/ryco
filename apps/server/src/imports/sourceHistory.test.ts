import { afterEach, describe, expect, it } from "vitest";
import { mkdtemp, mkdir, writeFile, symlink, rm, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  discoverFiles,
  parseHistory,
  readSource,
  sourceCwd,
  IMPORT_LIMITS,
} from "./sourceHistory.ts";
import {
  id,
  codexFixture,
  claudeFixture,
  piBranchedFixture,
  piFileName,
  piFixture,
  piId,
} from "./sourceHistory.fixtures.ts";
const roots: string[] = [];
const root = async () => {
  const value = await realpath(await mkdtemp(path.join(tmpdir(), "ryco-import-")));
  roots.push(value);
  return value;
};
afterEach(async () => {
  await Promise.all(roots.splice(0).map((dir) => rm(dir, { recursive: true, force: true })));
});
describe("source history projection", () => {
  it("projects final Codex display text only, preserving source order and timestamps", () => {
    const history = parseHistory("codex", codexFixture());
    expect(history.messages.map((m) => m.text)).toEqual([
      "Please explain this fixture.",
      "A safe answer.",
    ]);
    expect(history.cwd).toBe("C:\\old\\project");
    expect(history.messages[1]?.createdAt).toBe("2026-01-01T00:01:00.000Z");
  });
  it("follows Claude's selected parent chain through non-display and compaction records", () => {
    expect(parseHistory("claudeAgent", claudeFixture()).messages.map((m) => m.text)).toEqual([
      "Question",
      "Visible answer",
    ]);
  });
  it("fails truncated history, missing parents, cycles and unfinished turns explicitly", () => {
    expect(() => parseHistory("codex", codexFixture() + '\n{"type":')).toThrow(/malformed/);
    expect(() =>
      parseHistory(
        "claudeAgent",
        claudeFixture().replace('"parentUuid":"compact"', '"parentUuid":"missing"'),
      ),
    ).toThrow(/incomplete/);
    expect(() =>
      parseHistory(
        "claudeAgent",
        claudeFixture().replace('"parentUuid":"compact"', '"parentUuid":"answer"'),
      ),
    ).toThrow(/cyclic/);
    expect(() =>
      parseHistory("claudeAgent", claudeFixture().replaceAll('"end_turn"', '"tool_use"')),
    ).toThrow(/completed/);
  });
  it("recognizes cross-platform absolute paths without accepting relative or control-character paths", () => {
    expect(sourceCwd("C:\\moved\\repo")).toBe("C:\\moved\\repo");
    expect(sourceCwd("\\\\server\\share\\repo")).toBe("\\\\server\\share\\repo");
    expect(sourceCwd("../../etc")).toBe("");
    expect(sourceCwd("/repo\0secret")).toBe("");
  });
  it("bounds non-display records without materializing every line", () => {
    expect(() => parseHistory("codex", "{}\n".repeat(IMPORT_LIMITS.records + 1))).toThrow(
      /record limit/,
    );
  });
  it("rejects oversized records and redacts recognizable credentials in display text", () => {
    expect(() =>
      parseHistory("codex", codexFixture() + "\n" + "x".repeat(IMPORT_LIMITS.lineBytes + 1)),
    ).toThrow(/size limit/);
    expect(
      JSON.stringify(
        parseHistory(
          "codex",
          codexFixture().replace("A safe answer.", "sk-abcdefghijklmnopqrstuvwxyz123456"),
        ),
      ),
    ).not.toContain("sk-abcdefghijklmnopqrstuvwxyz");
  });
});
describe("read-only bounded filesystem discovery", () => {
  it("includes archives only when requested, skips subagents and symlinks", async () => {
    const dir = await root();
    await mkdir(path.join(dir, "sessions"));
    await mkdir(path.join(dir, "archived_sessions"));
    await writeFile(path.join(dir, "sessions", `rollout-${id}.jsonl`), codexFixture());
    await writeFile(path.join(dir, "archived_sessions", `rollout-${id}.jsonl`), codexFixture());
    await symlink(path.join(dir, "sessions"), path.join(dir, "sessions", "escape"));
    expect((await discoverFiles("codex", dir, false)).files).toHaveLength(1);
    expect((await discoverFiles("codex", dir, true)).files).toHaveLength(2);
    await mkdir(path.join(dir, "projects", "encoded", id, "subagents"), { recursive: true });
    await writeFile(path.join(dir, "projects", "encoded", `${id}.jsonl`), claudeFixture());
    await writeFile(
      path.join(dir, "projects", "encoded", id, "subagents", `${id}.jsonl`),
      claudeFixture(),
    );
    expect((await discoverFiles("claudeAgent", dir, false)).files).toHaveLength(1);
  });
  it("rejects malformed UTF-8 and links outside the source root", async () => {
    const dir = await root();
    const file = path.join(dir, "bad.jsonl");
    await writeFile(file, Buffer.from([0xc3, 0x28]));
    await expect(readSource(dir, file)).rejects.toThrow(/UTF-8/);
    const other = await root();
    const outside = path.join(other, "source");
    await writeFile(outside, "{}");
    await symlink(outside, path.join(dir, "link"));
    await expect(readSource(dir, path.join(dir, "link"))).rejects.toThrow(/regular files/);
  });
});

it("refuses conflicting native identities/provenance and never traverses linked archive roots", async () => {
  const otherId = "22222222-2222-4222-8222-222222222222";
  expect(() =>
    parseHistory(
      "codex",
      codexFixture() + "\n" + JSON.stringify({ type: "session_meta", payload: { id: otherId } }),
    ),
  ).toThrow(/identity/);
  expect(() =>
    parseHistory(
      "codex",
      codexFixture().replace('"payload":{', '"payload":{"forked_from_id":"invalid",'),
    ),
  ).toThrow(/provenance/);
  expect(() =>
    parseHistory("claudeAgent", claudeFixture() + "\n" + JSON.stringify({ sessionId: otherId })),
  ).toThrow(/identity/);
  expect(() =>
    parseHistory(
      "claudeAgent",
      claudeFixture() + "\n" + JSON.stringify({ forkedFrom: { sessionId: "invalid" } }),
    ),
  ).toThrow(/provenance/);
  const dir = await root(),
    unrelated = await root();
  await mkdir(path.join(unrelated, "sessions"));
  await writeFile(path.join(unrelated, "sessions", `rollout-${id}.jsonl`), codexFixture());
  await symlink(path.join(unrelated, "sessions"), path.join(dir, "sessions"));
  expect((await discoverFiles("codex", dir, true)).files).toEqual([]);
});

describe("Pi sessions", () => {
  it("projects user text and each turn's final assistant text from the active branch", () => {
    const history = parseHistory("pi", piFixture());
    expect(history.id).toBe(piId);
    expect(history.cwd).toBe("/old/project");
    expect(history.messages.map((m) => [m.role, m.text])).toEqual([
      ["user", "Please explain this Pi fixture."],
      ["assistant", "A safe Pi answer."],
    ]);
    expect(history.messages.map((m) => m.id)).toEqual(["user0001", "asst0002"]);
    expect(history.messages[1]?.createdAt).toBe("2026-01-01T00:01:00.000Z");
    expect(history.title).toBe("Please explain this Pi fixture.");
    expect(history.lastMessageId).toBe("label001");
    expect(history.forkedFromId).toBeNull();
    expect(JSON.stringify(history)).not.toMatch(/private|tool secret|Let me look/);
  });
  it("follows the branch the last entry is on and takes its latest session name", () => {
    const history = parseHistory("pi", piBranchedFixture());
    expect(history.messages.map((m) => m.text)).toEqual([
      "First question",
      "First answer",
      "Second question",
      "Second answer",
    ]);
    expect(history.title).toBe("Branch title");
  });
  it("skips unfinished turns, version 1 sessions and broken trees", () => {
    const user = JSON.stringify({
      type: "message",
      id: "late",
      parentId: "label001",
      message: { role: "user", content: "Still typing" },
    });
    expect(() => parseHistory("pi", piFixture() + "\n" + user)).toThrow(/finish its last turn/);
    expect(() =>
      parseHistory("pi", piFixture().replace('"stopReason":"stop"', '"stopReason":"toolUse"')),
    ).toThrow(/finish its last turn/);
    expect(() =>
      parseHistory(
        "pi",
        piFixture() +
          "\n" +
          JSON.stringify({
            type: "message",
            id: "result",
            parentId: "label001",
            message: { role: "toolResult", content: [] },
          }),
      ),
    ).toThrow(/finish its last turn/);
    expect(() => parseHistory("pi", piFixture().replace('"version":3,', ""))).toThrow(/version/);
    expect(() =>
      parseHistory("pi", piFixture().replace('"parentId":"asst0002"', '"parentId":"gone"')),
    ).toThrow(/incomplete/);
    expect(() =>
      parseHistory("pi", piFixture().replace('"parentId":null', '"parentId":"label001"')),
    ).toThrow(/cyclic/);
    expect(() => parseHistory("pi", piFixture() + '\n{"type":')).toThrow(/malformed/);
  });
  it("names the session a fork came from by its parent's file name", () => {
    const parent = `/store/--work--/${piFileName("01938a4b-0000-7000-8000-000000000000")}`;
    const fork = parseHistory(
      "pi",
      piFixture().replace('"cwd":"/old/project"', `"cwd":"/work","parentSession":"${parent}"`),
    );
    expect(fork.forkedFromId).toBe("01938a4b-0000-7000-8000-000000000000");
    expect(fork.parentFile).toBe(parent);
  });
  it("discovers default per-folder and custom flat layouts without following links", async () => {
    const dir = await root();
    await mkdir(path.join(dir, "--old-project--", "nested"), { recursive: true });
    await writeFile(path.join(dir, "--old-project--", piFileName()), piFixture());
    // Too deep, wrongly named, and linked entries are never read.
    await writeFile(path.join(dir, "--old-project--", "nested", piFileName()), piFixture());
    await writeFile(path.join(dir, "--old-project--", `${piId}.jsonl`), piFixture());
    const flatId = "01938a4b-1c2d-7e3f-8a4b-000000000001";
    await writeFile(path.join(dir, piFileName(flatId)), piFixture().replace(piId, flatId));
    const catalog = await discoverFiles("pi", dir, false);
    expect(catalog.files.map((file) => path.relative(dir, file.file)).toSorted()).toEqual([
      path.join("--old-project--", piFileName()),
      piFileName(flatId),
    ]);
    expect(catalog.blocked).toBe(false);
    await symlink(path.join(dir, "--old-project--"), path.join(dir, "--linked--"));
    expect((await discoverFiles("pi", dir, false)).blocked).toBe(true);
  });
});
