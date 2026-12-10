import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { assert, describe, it } from "@effect/vitest";
import { Effect } from "effect";
import { vi } from "vite-plus/test";

// Counts the module's file reads: the HEAD poll runs every few seconds per folder.
const reads = vi.hoisted(() => ({ count: 0 }));
vi.mock("node:fs/promises", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:fs/promises")>();
  return {
    ...actual,
    readFile: (...args: Parameters<typeof actual.readFile>) => {
      reads.count += 1;
      return actual.readFile(...args);
    },
  };
});

const { parseHeadFile, readCheckoutBranch, readCheckoutHead } =
  await import("./gitCheckoutHead.ts");

const git = (cwd: string, args: ReadonlyArray<string>) =>
  execFileSync("git", [...args], {
    cwd,
    env: {
      ...process.env,
      // No user or system config (signing, hooks, default branch) leaks in.
      GIT_CONFIG_GLOBAL: os.devNull,
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_AUTHOR_NAME: "Ryco",
      GIT_AUTHOR_EMAIL: "ryco@example.com",
      GIT_COMMITTER_NAME: "Ryco",
      GIT_COMMITTER_EMAIL: "ryco@example.com",
    },
    stdio: ["ignore", "pipe", "pipe"],
  }).toString();

describe("parseHeadFile", () => {
  it("reads a branch, a detached HEAD, and refuses what only git can answer", () => {
    assert.deepStrictEqual(parseHeadFile("ref: refs/heads/feature/x\n"), { branch: "feature/x" });
    assert.deepStrictEqual(parseHeadFile(`${"a".repeat(40)}\n`), { branch: null });
    // Reftable repositories keep a placeholder HEAD file.
    assert.strictEqual(parseHeadFile("ref: refs/heads/.invalid\n"), null);
    assert.strictEqual(parseHeadFile("ref: refs/remotes/origin/main\n"), null);
    assert.strictEqual(parseHeadFile("garbage"), null);
  });
});

describe("readCheckoutHead", () => {
  it.effect("reads the main checkout and a linked worktree without spawning git", () => {
    const base = realpathSync(mkdtempSync(path.join(os.tmpdir(), "ryco-checkout-head-")));
    const repo = path.join(base, "repo");
    const worktree = path.join(base, "worktree");
    mkdirSync(repo);
    git(repo, ["init", "--initial-branch=main"]);
    git(repo, ["commit", "--allow-empty", "-m", "initial"]);
    git(repo, ["update-ref", "refs/remotes/origin/main", "HEAD"]);
    git(repo, ["symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main"]);
    git(repo, ["worktree", "add", "-b", "feature/head", worktree]);

    return Effect.gen(function* () {
      const main = yield* readCheckoutHead(repo);
      assert.deepStrictEqual(main, {
        branch: "main",
        commonDir: path.join(repo, ".git"),
        originDefaultBranch: "main",
      });

      const linked = yield* readCheckoutHead(worktree);
      assert.strictEqual(linked?.branch, "feature/head");
      // A linked worktree resolves the shared metadata, and so origin/HEAD.
      assert.strictEqual(linked?.commonDir, path.join(repo, ".git"));
      assert.strictEqual(linked?.originDefaultBranch, "main");

      git(worktree, ["checkout", "--detach"]);
      assert.strictEqual((yield* readCheckoutHead(worktree))?.branch, null);

      // A folder below the root, or no repository at all: callers ask git.
      mkdirSync(path.join(repo, "sub"));
      assert.strictEqual(yield* readCheckoutHead(path.join(repo, "sub")), null);
      assert.strictEqual(yield* readCheckoutHead(base), null);

      // The branch alone, as the HEAD poll reads it: the same answers in two file reads (the
      // full read takes four, five before the HEAD file was read once).
      const readsOf = <A>(read: Effect.Effect<A>) =>
        Effect.gen(function* () {
          const before = reads.count;
          const value = yield* read;
          return { value, reads: reads.count - before };
        });
      assert.deepStrictEqual(yield* readsOf(readCheckoutBranch(repo)), {
        value: { branch: "main" },
        reads: 2,
      });
      assert.deepStrictEqual(yield* readsOf(readCheckoutBranch(worktree)), {
        value: { branch: null },
        reads: 2,
      });
      git(worktree, ["checkout", "feature/head"]);
      assert.deepStrictEqual((yield* readsOf(readCheckoutBranch(worktree))).value, {
        branch: "feature/head",
      });
      assert.strictEqual((yield* readsOf(readCheckoutHead(repo))).reads, 4);
      assert.strictEqual(yield* readCheckoutBranch(path.join(repo, "sub")), null);
      assert.strictEqual(yield* readCheckoutBranch(base), null);
    }).pipe(Effect.ensuring(Effect.sync(() => rmSync(base, { recursive: true, force: true }))));
  });
});
