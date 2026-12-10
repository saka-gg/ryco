import { afterEach, describe, expect, it } from "vitest";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { piEncodedCwd, resolvePiSessionStore } from "../provider/pi/piSessionStore.ts";
import { nativeContext } from "./forkReconciliation.ts";
import { forkPiNative } from "./piNativeFork.ts";
import { piFileName, piFixture, piId } from "./sourceHistory.fixtures.ts";
import { parseHistory } from "./sourceHistory.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});
const temporary = async () => {
  const dir = await realpath(await mkdtemp(path.join(tmpdir(), "ryco-pi-fork-")));
  roots.push(dir);
  return dir;
};

describe("Pi session store", () => {
  it("resolves Pi's precedence: session variable, absolute setting, then the agent folder", async () => {
    const home = await temporary();
    const agent = path.join(home, ".pi", "agent");
    expect(await resolvePiSessionStore({ HOME: home })).toEqual({
      root: path.join(agent, "sessions"),
      custom: false,
    });
    await mkdir(agent, { recursive: true });
    await writeFile(path.join(agent, "settings.json"), JSON.stringify({ sessionDir: "relative" }));
    expect((await resolvePiSessionStore({ HOME: home })).custom).toBe(false);
    await writeFile(path.join(agent, "settings.json"), JSON.stringify({ sessionDir: "~/pi-all" }));
    expect(await resolvePiSessionStore({ HOME: home })).toEqual({
      root: path.join(home, "pi-all"),
      custom: true,
    });
    expect(
      await resolvePiSessionStore({ HOME: home, PI_CODING_AGENT_SESSION_DIR: "/elsewhere" }),
    ).toEqual({ root: path.resolve("/elsewhere"), custom: true });
    await expect(
      resolvePiSessionStore({ HOME: home, PI_CODING_AGENT_SESSION_DIR: "relative" }),
    ).rejects.toThrow(/absolute/);
    expect(
      await resolvePiSessionStore({ HOME: home, PI_CODING_AGENT_DIR: path.join(home, "other") }),
    ).toEqual({ root: path.join(home, "other", "sessions"), custom: false });
    await writeFile(path.join(agent, "settings.json"), "{ not json");
    await expect(resolvePiSessionStore({ HOME: home })).rejects.toThrow();
  });

  it("encodes a folder the way Pi names its per-folder session directory", () => {
    expect(piEncodedCwd("/Users/me/work/repo")).toBe("--Users-me-work-repo--");
    expect(piEncodedCwd("C:\\Users\\me\\repo")).toBe("--C--Users-me-repo--");
  });
});

describe("Pi native fork", () => {
  it("writes a complete copy flat into a custom store, with the source's entries", async () => {
    const root = await temporary();
    const cwd = await temporary();
    const sourceFile = path.join(root, piFileName());
    // A version 2 session: Pi migrates `hookMessage` to `custom` when it forks.
    const contents = piFixture()
      .replace('"version":3', '"version":2')
      .replace('"role":"system"', '"role":"hookMessage"');
    await writeFile(sourceFile, contents);
    const copy = await forkPiNative({
      root,
      store: { custom: true },
      sourceFile,
      contents,
      cwd,
    });
    expect(path.dirname(copy.file)).toBe(root);
    expect((await readdir(root)).toSorted()).toEqual(
      [path.basename(copy.file), piFileName()].toSorted(),
    );
    const written = await readFile(copy.file, "utf8");
    const history = parseHistory("pi", written);
    expect(history).toMatchObject({
      id: copy.sessionId,
      cwd,
      forkedFromId: piId,
      parentFile: sourceFile,
    });
    expect(written.split("\n")[0]).toBe(
      JSON.stringify({
        type: "session",
        version: 3,
        id: copy.sessionId,
        timestamp: JSON.parse(written.split("\n")[0]!).timestamp,
        cwd,
        parentSession: sourceFile,
      }),
    );
    expect(written).toContain('"role":"custom"');
    expect(nativeContext("pi", written)).toBe(nativeContext("pi", contents));
    expect(nativeContext("pi", written)).not.toBe(nativeContext("pi", piFixture()));
    expect(await readFile(sourceFile, "utf8")).toBe(contents);
  });

  it("refuses a linked per-folder session directory", async () => {
    const root = await temporary();
    const elsewhere = await temporary();
    const cwd = await temporary();
    await symlink(elsewhere, path.join(root, piEncodedCwd(cwd)));
    await expect(
      forkPiNative({
        root,
        store: { custom: false },
        sourceFile: path.join(root, piFileName()),
        contents: piFixture(),
        cwd,
      }),
    ).rejects.toThrow(/linked/);
    expect(await readdir(elsewhere)).toEqual([]);
  });
});
