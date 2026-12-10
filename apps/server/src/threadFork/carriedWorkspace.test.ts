import { execFileSync } from "node:child_process";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  realpath,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import { Effect, Exit } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  type CarriedWorkspaceGit,
  carriedWorkspaceClaimId,
  CarriedWorkspaceRefusal,
  prepareCarriedWorkspace,
} from "./carriedWorkspace.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: "Test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "Test",
  GIT_COMMITTER_EMAIL: "test@example.com",
  GIT_CONFIG_NOSYSTEM: "1",
  GIT_CONFIG_GLOBAL: "/dev/null",
};

function git(cwd: string, args: ReadonlyArray<string>, env: NodeJS.ProcessEnv = {}): string {
  return execFileSync("git", args, { cwd, env: { ...GIT_ENV, ...env }, encoding: "utf8" }).trim();
}

/** The runner the node hands over, over a plain child process. */
const runner: CarriedWorkspaceGit = (command) =>
  Effect.sync(() => {
    try {
      const stdout = execFileSync("git", command.args, {
        cwd: command.cwd,
        env: { ...GIT_ENV, ...command.env },
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
      });
      return { exitCode: 0, stdout, stderr: "" };
    } catch (error) {
      const failed = error as { status?: number; stdout?: string; stderr?: string };
      return {
        exitCode: failed.status ?? 1,
        stdout: String(failed.stdout ?? ""),
        stderr: String(failed.stderr ?? ""),
      };
    }
  });

const PINS = {
  base: "refs/ryco/fork-pins/test/base",
  checkpoint: "refs/ryco/fork-pins/test/checkpoint",
  staged: "refs/ryco/fork-pins/test/staged",
};

/**
 * One origin and two clones: `source` with an unpushed commit and every kind of uncommitted
 * change, and `target`, cloned before the source's last push (so it lacks the commit the
 * unpushed one builds on until it fetches).
 */
async function twoMachines() {
  const root = await realpath(await mkdtemp(path.join(tmpdir(), "ryco-carried-workspace-")));
  roots.push(root);
  const origin = path.join(root, "origin.git");
  const source = path.join(root, "source");
  const target = path.join(root, "target");
  git(root, ["init", "--bare", "--initial-branch=main", origin]);
  git(root, ["clone", origin, source]);
  await writeFile(path.join(source, "README.md"), "hello\n");
  await writeFile(path.join(source, "gone.txt"), "deleted later\n");
  await writeFile(path.join(source, "script.sh"), "echo hi\n");
  git(source, ["add", "-A"]);
  git(source, ["commit", "-m", "first"]);
  git(source, ["push", "origin", "HEAD:main"]);
  git(root, ["clone", origin, target]);
  // Pushed after the target cloned: the target's origin has it, its clone does not yet.
  await writeFile(path.join(source, "pushed.txt"), "pushed\n");
  git(source, ["add", "-A"]);
  git(source, ["commit", "-m", "pushed"]);
  git(source, ["push", "origin", "HEAD:main"]);
  // Unpushed.
  await writeFile(path.join(source, "local.txt"), "local only\n");
  git(source, ["add", "-A"]);
  git(source, ["commit", "-m", "unpushed"]);
  const commit = git(source, ["rev-parse", "HEAD"]);
  // Staged, unstaged, untracked, deleted and an executable bit.
  await writeFile(path.join(source, "staged.txt"), "staged\n");
  git(source, ["add", "staged.txt"]);
  // Staged, then changed again: staged and unstaged at once.
  await writeFile(path.join(source, "local.txt"), "local, staged\n");
  git(source, ["add", "local.txt"]);
  await writeFile(path.join(source, "local.txt"), "local, staged, then edited\n");
  await writeFile(path.join(source, "README.md"), "hello, changed\n");
  await writeFile(path.join(source, "untracked.bin"), Buffer.from([0, 1, 2, 255, 0, 42]));
  await unlink(path.join(source, "gone.txt"));
  await chmod(path.join(source, "script.sh"), 0o755);

  // The export's staged patch: the checkout's own index against HEAD.
  const staged = path.join(root, "staged.patch");
  git(source, ["diff", "--cached", "--binary", "--full-index", `--output=${staged}`, "HEAD"]);
  const sourceStatus = git(source, ["status", "--porcelain"]);

  const bundle = path.join(root, "commits.bundle");
  git(source, ["bundle", "create", bundle, "HEAD", "--not", "--remotes=origin"]);
  // The export's patch: a temporary index seeded from the checkout's, `add -A`, diff to HEAD.
  const index = path.join(root, "patch-index");
  await writeFile(index, await readFile(path.join(source, ".git", "index")));
  git(source, ["add", "-A"], { GIT_INDEX_FILE: index });
  const patch = path.join(root, "changes.patch");
  git(source, ["diff", "--cached", "--binary", "--full-index", `--output=${patch}`, "HEAD"], {
    GIT_INDEX_FILE: index,
  });
  return { root, origin, source, target, commit, bundle, patch, staged, sourceStatus };
}

const fetchOrigin = (cwd: string, calls: string[]) => () =>
  Effect.sync(() => {
    calls.push(cwd);
    git(cwd, ["fetch", "--no-tags", "--quiet", "origin"]);
  });

describe("prepareCarriedWorkspace", () => {
  it("pins the source's commit and a checkpoint that lays its changes over it", async () => {
    const m = await twoMachines();
    const fetches: string[] = [];
    const prepared = await Effect.runPromise(
      prepareCarriedWorkspace({
        git: runner,
        repositoryRoot: m.target,
        commit: m.commit,
        bundlePath: m.bundle,
        patchPath: m.patch,
        pins: PINS,
        fetchOrigin: fetchOrigin(m.target, fetches),
        sourceLabel: "Laptop",
      }),
    );
    // The bundle builds on a commit the target's clone lacked: it fetched origin once.
    expect(fetches).toEqual([m.target]);
    expect(prepared.baseCommit).toBe(m.commit);
    expect(git(m.target, ["rev-parse", PINS.base])).toBe(m.commit);
    expect(git(m.target, ["rev-parse", PINS.checkpoint])).toBe(prepared.checkpointCommit);
    // The target's own index and checkout are untouched.
    expect(git(m.target, ["status", "--porcelain"])).toBe("");

    // What the fork's worktree step then does: a worktree at the base, the checkpoint laid over.
    const worktree = path.join(m.root, "worktree");
    git(m.target, ["worktree", "add", "--detach", worktree, PINS.base]);
    git(worktree, ["restore", "--source", PINS.checkpoint, "--worktree", "--staged", "--", "."]);
    git(worktree, ["reset", "--quiet", "--", "."]);
    expect(git(worktree, ["rev-parse", "HEAD"])).toBe(m.commit);
    expect(await readFile(path.join(worktree, "README.md"), "utf8")).toBe("hello, changed\n");
    expect(await readFile(path.join(worktree, "staged.txt"), "utf8")).toBe("staged\n");
    expect([...(await readFile(path.join(worktree, "untracked.bin")))]).toEqual([
      0, 1, 2, 255, 0, 42,
    ]);
    await expect(stat(path.join(worktree, "gone.txt"))).rejects.toThrow();
    expect((await stat(path.join(worktree, "script.sh"))).mode & 0o111).not.toBe(0);
    // Nothing is committed on the worktree: the changes are uncommitted, as on the source.
    // A file the source had only staged arrives untracked: the index is not carried.
    const status = git(worktree, ["status", "--porcelain"])
      .split("\n")
      .map((line) => line.trim());
    expect(status).toEqual(
      expect.arrayContaining([
        "M README.md",
        "D gone.txt",
        "M script.sh",
        "?? staged.txt",
        "?? untracked.bin",
      ]),
    );
  });

  it("keeps staged and unstaged changes apart when the staged patch came", async () => {
    const m = await twoMachines();
    const prepared = await Effect.runPromise(
      prepareCarriedWorkspace({
        git: runner,
        repositoryRoot: m.target,
        commit: m.commit,
        bundlePath: m.bundle,
        patchPath: m.patch,
        stagedPatchPath: m.staged,
        pins: PINS,
        fetchOrigin: fetchOrigin(m.target, []),
        sourceLabel: "Laptop",
      }),
    );
    expect(prepared.stagedCommit).not.toBeNull();
    expect(git(m.target, ["rev-parse", PINS.staged])).toBe(prepared.stagedCommit);
    expect(git(m.target, ["status", "--porcelain"])).toBe("");

    // The fork's worktree step: the checkpoint over the base, then the staged index.
    const worktree = path.join(m.root, "worktree");
    git(m.target, ["worktree", "add", "--detach", worktree, PINS.base]);
    git(worktree, ["restore", "--source", PINS.checkpoint, "--worktree", "--staged", "--", "."]);
    git(worktree, ["reset", "--quiet", "--", "."]);
    git(worktree, ["read-tree", PINS.staged]);
    // Exactly as on the source: a file only staged is staged, one staged then edited is both.
    const sorted = (text: string) => text.split("\n").toSorted();
    expect(sorted(git(worktree, ["status", "--porcelain"]))).toEqual(sorted(m.sourceStatus));
    expect(git(worktree, ["status", "--porcelain"])).toContain("A  staged.txt");
    expect(git(worktree, ["status", "--porcelain"])).toContain("MM local.txt");
  });

  it("refuses a staged patch that does not apply, like the changes", async () => {
    const m = await twoMachines();
    const broken = path.join(m.root, "broken-staged.patch");
    await writeFile(
      broken,
      "diff --git a/missing.txt b/missing.txt\n--- a/missing.txt\n+++ b/missing.txt\n@@ -1 +1 @@\n-gone\n+changed\n",
    );
    const refused = await Effect.runPromise(
      Effect.flip(
        prepareCarriedWorkspace({
          git: runner,
          repositoryRoot: m.target,
          commit: m.commit,
          bundlePath: m.bundle,
          patchPath: m.patch,
          stagedPatchPath: broken,
          pins: PINS,
          fetchOrigin: fetchOrigin(m.target, []),
          sourceLabel: "Laptop",
        }),
      ),
    );
    expect(refused).toMatchObject({
      _tag: "CarriedWorkspaceRefusal",
      reason: "changes-unappliable",
    });
    expect(String(refused.message)).toContain("The staged changes");
  });

  it("starts from the target's own commit when nothing was unpushed and nothing changed", async () => {
    const m = await twoMachines();
    const pushed = git(m.source, ["rev-parse", "HEAD~1"]);
    const fetches: string[] = [];
    const prepared = await Effect.runPromise(
      prepareCarriedWorkspace({
        git: runner,
        repositoryRoot: m.target,
        commit: pushed,
        bundlePath: null,
        patchPath: null,
        pins: PINS,
        fetchOrigin: fetchOrigin(m.target, fetches),
        sourceLabel: "Laptop",
      }),
    );
    expect(prepared).toEqual({ baseCommit: pushed, checkpointCommit: null, stagedCommit: null });
    expect(fetches).toEqual([m.target]);
    expect(git(m.target, ["rev-parse", PINS.base])).toBe(pushed);
  });

  it("refuses a commit the target cannot find, and a bundle that ends elsewhere", async () => {
    const m = await twoMachines();
    const refusal = async (input: { commit: string; bundlePath: string | null }) => {
      const exit = await Effect.runPromiseExit(
        prepareCarriedWorkspace({
          git: runner,
          repositoryRoot: m.target,
          ...input,
          patchPath: null,
          pins: PINS,
          fetchOrigin: fetchOrigin(m.target, []),
          sourceLabel: "Laptop",
        }),
      );
      expect(Exit.isFailure(exit)).toBe(true);
      const error = Exit.isFailure(exit) ? exit.cause.reasons[0] : null;
      const failure = error && "error" in error ? error.error : null;
      expect(failure).toBeInstanceOf(CarriedWorkspaceRefusal);
      return (failure as CarriedWorkspaceRefusal).reason;
    };
    // The unpushed commit, without its bundle: not on the target, not on origin.
    expect(await refusal({ commit: m.commit, bundlePath: null })).toBe("base-unavailable");
    const other = git(m.source, ["rev-parse", "HEAD~1"]);
    expect(await refusal({ commit: other, bundlePath: m.bundle })).toBe("bundle-invalid");
  });

  it("refuses changes that do not apply to the commit, and leaves no checkpoint", async () => {
    const m = await twoMachines();
    const pushed = git(m.source, ["rev-parse", "HEAD~1"]);
    const exit = await Effect.runPromiseExit(
      prepareCarriedWorkspace({
        git: runner,
        repositoryRoot: m.target,
        // The patch was made against the unpushed commit; `local.txt` does not exist here.
        commit: git(m.source, ["rev-parse", "HEAD~2"]),
        bundlePath: null,
        patchPath: await (async () => {
          const broken = path.join(m.root, "broken.patch");
          await writeFile(
            broken,
            "diff --git a/local.txt b/local.txt\n--- a/local.txt\n+++ b/local.txt\n@@ -1 +1 @@\n-local only\n+changed\n",
          );
          return broken;
        })(),
        pins: PINS,
        fetchOrigin: fetchOrigin(m.target, []),
        sourceLabel: "Laptop",
      }),
    );
    expect(Exit.isFailure(exit)).toBe(true);
    expect(String(Exit.isFailure(exit) ? exit.cause : "")).toContain("could not be laid over");
    expect(() => git(m.target, ["rev-parse", "--verify", "--quiet", PINS.checkpoint])).toThrow();
    expect(pushed).not.toBe(m.commit);
  });
});

describe("prepareCarriedWorkspace in a project that is one folder of its repository", () => {
  it("lays every change over the commit, also those outside the project's folder", async () => {
    const m = await twoMachines();
    const folder = path.join(m.target, "packages", "app");
    await mkdir(folder, { recursive: true });
    const prepared = await Effect.runPromise(
      prepareCarriedWorkspace({
        git: runner,
        repositoryRoot: folder,
        commit: m.commit,
        bundlePath: m.bundle,
        patchPath: m.patch,
        pins: PINS,
        fetchOrigin: fetchOrigin(m.target, []),
        sourceLabel: "Laptop",
      }),
    );
    // README.md sits at the repository's top, outside the project's folder.
    expect(git(m.target, ["show", `${prepared.checkpointCommit}:README.md`])).toBe(
      "hello, changed",
    );
    expect(git(m.target, ["show", `${prepared.checkpointCommit}:staged.txt`])).toBe("staged");
  });
});

describe("carriedWorkspaceClaimId", () => {
  it("derives a stable v4-shaped UUID from a key hash", () => {
    const id = carriedWorkspaceClaimId("0123456789abcdef0123456789abcdef");
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(carriedWorkspaceClaimId("0123456789abcdef0123456789abcdef")).toBe(id);
  });
});
