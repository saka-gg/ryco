import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { indexEntriesArePlain } from "./GitTemporaryIndex.ts";

// Indexes written by the real git, in each layout the scan must read or refuse.

const repos: Array<string> = [];

afterEach(() => {
  for (const repo of repos.splice(0)) rmSync(repo, { recursive: true, force: true });
});

function repo(initArgs: ReadonlyArray<string> = []) {
  const dir = mkdtempSync(path.join(tmpdir(), "git-temporary-index-"));
  repos.push(dir);
  const git = (...args: ReadonlyArray<string>) =>
    execFileSync("git", ["-c", "core.hooksPath=/dev/null", ...args], {
      cwd: dir,
      env: { ...process.env, GIT_INDEX_FILE: undefined, GIT_DIR: undefined },
      stdio: ["ignore", "pipe", "ignore"],
    }).toString();
  git("init", "-q", ...initArgs);
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  for (const name of ["a.txt", "dir/b.txt", "dir/nested/c.txt", "z.txt"]) {
    const file = path.join(dir, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, `${name}\n`);
  }
  git("add", ".");
  git("commit", "-q", "-m", "init");
  const index = () => readFileSync(path.join(dir, ".git", "index"));
  return { dir, git, index };
}

describe("indexEntriesArePlain", () => {
  it("reads plain indexes of every version, with extensions and SHA-256", () => {
    const plain = repo();
    expect(indexEntriesArePlain(plain.index())).toBe(true);
    // Untracked cache and cache tree extensions after the entries.
    plain.git("-c", "core.untrackedCache=true", "status", "--porcelain");
    expect(indexEntriesArePlain(plain.index())).toBe(true);
    for (const version of ["3", "4", "2"]) {
      plain.git("update-index", "--index-version", version);
      expect(indexEntriesArePlain(plain.index())).toBe(true);
    }
    expect(indexEntriesArePlain(repo(["--object-format=sha256"]).index())).toBe(true);
  });

  it("refuses entries a seeded capture must treat specially", () => {
    const assumed = repo();
    assumed.git("update-index", "--assume-unchanged", "dir/b.txt");
    expect(indexEntriesArePlain(assumed.index())).toBe(false);

    const skipped = repo();
    skipped.git("update-index", "--skip-worktree", "z.txt");
    expect(indexEntriesArePlain(skipped.index())).toBe(false);

    const intended = repo();
    writeFileSync(path.join(intended.dir, "new.txt"), "");
    intended.git("add", "-N", "new.txt");
    expect(indexEntriesArePlain(intended.index())).toBe(false);

    const assumedV4 = repo();
    assumedV4.git("update-index", "--index-version", "4");
    assumedV4.git("update-index", "--assume-unchanged", "dir/nested/c.txt");
    expect(indexEntriesArePlain(assumedV4.index())).toBe(false);
  });

  it("refuses a split index and anything that is not a whole index", () => {
    const split = repo();
    split.git("update-index", "--split-index");
    expect(indexEntriesArePlain(split.index())).toBe(false);

    const whole = repo().index();
    expect(indexEntriesArePlain(whole)).toBe(true);
    expect(indexEntriesArePlain(whole.subarray(0, whole.length - 1))).toBe(false);
    expect(indexEntriesArePlain(whole.subarray(0, 40))).toBe(false);
    expect(indexEntriesArePlain(Buffer.concat([whole, Buffer.alloc(1)]))).toBe(false);
    expect(indexEntriesArePlain(new Uint8Array(0))).toBe(false);
    const otherMagic = Buffer.from(whole);
    otherMagic[0] = 0x58;
    expect(indexEntriesArePlain(otherMagic)).toBe(false);
  });
});
