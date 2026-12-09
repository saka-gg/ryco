import {
  cp,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
  rename,
  rm,
  symlink,
  utimes,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import nodePath from "node:path";

import { type Duration, Effect } from "effect";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  DEPENDENCY_STAGING_PREFIX,
  type DependencyReuseGit,
  type DependencyTreeOperations,
  macOSTreeOperations,
  planDependencyReuse,
  reuseWorktreeDependencies,
} from "./worktreeDependencyReuse.ts";

const dirs: string[] = [];
afterEach(async () => {
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true });
});

const TRACKED = ["package.json", "bun.lock", "apps/web/package.json"];

const write = async (root: string, relative: string, contents: string) => {
  const file = nodePath.join(root, relative);
  await mkdir(nodePath.dirname(file), { recursive: true });
  await writeFile(file, contents);
};
const link = async (root: string, relative: string, target: string) => {
  const file = nodePath.join(root, relative);
  await mkdir(nodePath.dirname(file), { recursive: true });
  await symlink(target, file);
};
const exists = (file: string) =>
  lstat(file).then(
    () => true,
    () => false,
  );

/**
 * A source checkout with a Bun-style install (a store, a cross-tree link from a workspace
 * package's tree, a workspace link back into the checkout, a path-keyed cache) and a fresh
 * checkout of the same commit beside it.
 */
async function fixture() {
  const scratch = await realpath(await mkdtemp(nodePath.join(tmpdir(), "ryco-dependency-reuse-")));
  dirs.push(scratch);
  const parent = nodePath.join(scratch, "checkouts");
  const source = nodePath.join(parent, "source");
  const worktree = nodePath.join(parent, "worktree");
  for (const root of [source, worktree]) {
    await write(root, "package.json", '{"name":"app","packageManager":"bun@1.4.3"}\n');
    await write(root, "bun.lock", "lockfile v1\n");
    await write(root, "apps/web/package.json", '{"name":"@app/web"}\n');
  }
  const store = "node_modules/.bun/vite@1.0.0/node_modules/vite";
  await write(source, `${store}/index.js`, "export const vite = true;\n");
  await link(source, "node_modules/vite", ".bun/vite@1.0.0/node_modules/vite");
  await link(source, "node_modules/.bin/vite", "../.bun/vite@1.0.0/node_modules/vite/index.js");
  await link(source, "node_modules/@app/web", "../../apps/web");
  await write(source, "node_modules/.vite/deps/_metadata.json", `{"root":"${source}"}\n`);
  await link(source, "apps/web/node_modules/vite", `../../../${store}`);
  // Bun's .bin entries in a workspace tree go through that tree's own link into the store.
  await link(source, "apps/web/node_modules/.bin/vite", "../vite/index.js");
  return { scratch, parent, source, worktree };
}

const git = (options: { ignored?: (path: string) => boolean } = {}): DependencyReuseGit => ({
  listTracked: () => Effect.succeed(TRACKED),
  listIgnored: (_root, paths) =>
    Effect.succeed(
      new Set(paths.filter(options.ignored ?? ((path) => path.endsWith("node_modules/")))),
    ),
});

/** Portable stand-ins for clonefile and an exclusive rename. */
const copyOperations: DependencyTreeOperations = {
  clone: (pairs) =>
    Promise.all(
      pairs.map((pair) =>
        cp(pair.source, pair.target, {
          recursive: true,
          verbatimSymlinks: true,
          errorOnExist: true,
          force: false,
        }).then(
          () => true,
          () => false,
        ),
      ),
    ),
  publish: (pairs) =>
    Promise.all(
      pairs.map(async (pair) => {
        if (await exists(pair.target)) return false;
        await rename(pair.source, pair.target);
        return true;
      }),
    ),
};

/** Every entry under `root` with its kind, size and link text: equal before and after. */
async function snapshot(root: string): Promise<string[]> {
  const entries: string[] = [];
  const walk = async (directory: string) => {
    for (const name of (await readdir(directory)).toSorted()) {
      const entry = nodePath.join(directory, name);
      const stat = await lstat(entry);
      const relative = nodePath.relative(root, entry);
      if (stat.isSymbolicLink()) entries.push(`${relative} -> ${await readlink(entry)}`);
      else if (stat.isDirectory()) {
        entries.push(`${relative}/`);
        await walk(entry);
      } else entries.push(`${relative} ${stat.size} ${stat.mtimeMs}`);
    }
  };
  await walk(root);
  return entries;
}

const stagingLeftovers = async (parent: string) =>
  (await readdir(parent)).filter((name) => name.startsWith(DEPENDENCY_STAGING_PREFIX));

const reuse = (
  paths: { source: string; worktree: string },
  options: {
    git?: DependencyReuseGit;
    mode?: "auto" | "always";
    operations?: DependencyTreeOperations;
    timeout?: Duration.Input;
  } = {},
) =>
  Effect.runPromise(
    reuseWorktreeDependencies({
      sourceRoot: paths.source,
      worktreeRoot: paths.worktree,
      git: options.git ?? git(),
      mode: options.mode,
      operations: options.operations ?? copyOperations,
      ...(options.timeout ? { timeout: options.timeout } : {}),
    }),
  );

describe("reuseWorktreeDependencies", () => {
  it("moves the source's trees into the checkout, links intact, without touching the source", async () => {
    const paths = await fixture();
    const before = await snapshot(paths.source);

    const result = await reuse(paths);

    expect(result).toEqual({
      kind: "reused",
      published: ["apps/web/node_modules", "node_modules"],
      withheld: 0,
    });
    const { worktree } = paths;
    expect(
      await readFile(nodePath.join(worktree, "apps/web/node_modules/vite/index.js"), "utf8"),
    ).toBe("export const vite = true;\n");
    expect(await readlink(nodePath.join(worktree, "node_modules/@app/web"))).toBe("../../apps/web");
    expect(await readFile(nodePath.join(worktree, "apps/web/node_modules/.bin/vite"), "utf8")).toBe(
      "export const vite = true;\n",
    );
    // The workspace link now resolves to the checkout's own package, not the source's.
    expect(await realpath(nodePath.join(worktree, "node_modules/@app/web"))).toBe(
      nodePath.join(worktree, "apps/web"),
    );
    // Path-keyed caches stay behind.
    expect(await exists(nodePath.join(worktree, "node_modules/.vite"))).toBe(false);
    expect(await snapshot(paths.source)).toEqual(before);
    expect(await stagingLeftovers(paths.parent)).toEqual([]);
  });

  it("leaves a Bun project to its own install in auto mode", async () => {
    const paths = await fixture();
    const clone = vi.fn(copyOperations.clone);

    expect(await reuse(paths, { mode: "auto", operations: { ...copyOperations, clone } })).toEqual({
      kind: "skipped",
      reason: "installs-from-store",
    });
    expect(clone).not.toHaveBeenCalled();
  });

  it("reuses an npm project in auto mode", async () => {
    const paths = await fixture();
    for (const root of [paths.source, paths.worktree]) {
      await rm(nodePath.join(root, "bun.lock"));
      await write(root, "package-lock.json", '{"lockfileVersion":3}\n');
    }

    const result = await reuse(paths, {
      mode: "auto",
      git: {
        ...git(),
        listTracked: () =>
          Effect.succeed(["package.json", "package-lock.json", "apps/web/package.json"]),
      },
    });

    expect(result).toMatchObject({ kind: "reused", withheld: 0 });
  });

  it("clones nothing when a lockfile differs", async () => {
    const paths = await fixture();
    await write(paths.worktree, "bun.lock", "lockfile v2\n");
    const clone = vi.fn(copyOperations.clone);

    expect(await reuse(paths, { operations: { ...copyOperations, clone } })).toEqual({
      kind: "skipped",
      reason: "lockfile-mismatch",
    });
    expect(clone).not.toHaveBeenCalled();
    expect(await exists(nodePath.join(paths.worktree, "node_modules"))).toBe(false);
  });

  it("clones nothing for a project without a lockfile", async () => {
    const paths = await fixture();
    expect(
      await reuse(paths, {
        git: { ...git(), listTracked: () => Effect.succeed(["package.json"]) },
      }),
    ).toEqual({ kind: "skipped", reason: "no-lockfile" });
  });

  it("clones nothing when another package manager's lockfile sits beside the source's", async () => {
    const paths = await fixture();
    // An `npm install` over a Bun project leaves an untracked package-lock.json behind.
    await write(paths.source, "package-lock.json", "{}\n");
    expect(await reuse(paths)).toEqual({ kind: "skipped", reason: "package-manager-mismatch" });
  });

  it("clones nothing when the packageManager field differs", async () => {
    const paths = await fixture();
    await write(paths.worktree, "package.json", '{"name":"app","packageManager":"bun@1.5.0"}\n');
    expect(await reuse(paths)).toEqual({ kind: "skipped", reason: "package-manager-mismatch" });
  });

  it("clones nothing when the source was not reinstalled after its lockfile changed", async () => {
    const paths = await fixture();
    const anHourAgo = new Date(Date.now() - 60 * 60_000);
    for (const tree of ["node_modules", "node_modules/.bin"]) {
      await utimes(nodePath.join(paths.source, tree), anHourAgo, anHourAgo);
    }
    expect(await reuse(paths)).toEqual({ kind: "skipped", reason: "stale-install" });
  });

  it("clones nothing into a folder Git does not ignore", async () => {
    const paths = await fixture();
    expect(await reuse(paths, { git: git({ ignored: () => false }) })).toEqual({
      kind: "skipped",
      reason: "not-ignored",
    });
  });

  it("keeps out a tree with an absolute link and publishes the rest", async () => {
    const paths = await fixture();
    await link(paths.source, "apps/web/node_modules/escape", "/etc");

    const result = await reuse(paths);

    expect(result).toEqual({ kind: "reused", published: ["node_modules"], withheld: 1 });
    expect(await exists(nodePath.join(paths.worktree, "apps/web/node_modules"))).toBe(false);
  });

  it("keeps out a tree with a link that leaves the checkout, and every tree that needs it", async () => {
    const paths = await fixture();
    await link(paths.source, "node_modules/outside", "../../../outside");

    const result = await reuse(paths);

    // apps/web's tree links into the root tree, so it cannot go in without it.
    expect(result).toEqual({ kind: "reused", published: [], withheld: 2 });
    expect(await exists(nodePath.join(paths.worktree, "node_modules"))).toBe(false);
    expect(await exists(nodePath.join(paths.worktree, "apps/web/node_modules"))).toBe(false);
  });

  it("keeps out a tree with a link into a dependency tree that is not reused", async () => {
    const paths = await fixture();
    // No tracked package.json owns tools/node_modules, so it is not cloned: the link would dangle.
    await link(paths.source, "apps/web/node_modules/tool", "../../../tools/node_modules/tool");

    const result = await reuse(paths);

    expect(result).toEqual({ kind: "reused", published: ["node_modules"], withheld: 1 });
  });

  it("never replaces a folder that appears in the checkout meanwhile", async () => {
    const paths = await fixture();
    const publish: DependencyTreeOperations["publish"] = async (pairs, signal) => {
      // An install the agent started wrote the root tree first.
      await write(paths.worktree, "node_modules/.installed-by-agent", "yes\n");
      return copyOperations.publish(pairs, signal);
    };

    const result = await reuse(paths, { operations: { ...copyOperations, publish } });

    expect(result).toEqual({ kind: "reused", published: [], withheld: 2 });
    expect(await readdir(nodePath.join(paths.worktree, "node_modules"))).toEqual([
      ".installed-by-agent",
    ]);
  });

  it("leaves a tree the checkout already has alone", async () => {
    const paths = await fixture();
    await write(paths.worktree, "node_modules/keep.txt", "mine\n");

    const plan = await planDependencyReuse({
      sourceRoot: paths.source,
      worktreeRoot: paths.worktree,
      trackedPaths: TRACKED,
    });

    expect(plan).toEqual({
      kind: "reuse",
      pairs: [
        {
          source: nodePath.join(paths.source, "apps/web/node_modules"),
          target: nodePath.join(paths.worktree, "apps/web/node_modules"),
        },
      ],
    });
  });

  it("gives up at the deadline and leaves nothing behind", async () => {
    const paths = await fixture();
    const clone: DependencyTreeOperations["clone"] = (_pairs, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });

    const result = await reuse(paths, {
      operations: { ...copyOperations, clone },
      timeout: "50 millis",
    });

    expect(result).toEqual({
      kind: "failed",
      detail: "Timed out reusing installed dependencies.",
    });
    expect(await exists(nodePath.join(paths.worktree, "node_modules"))).toBe(false);
    expect(await stagingLeftovers(paths.parent)).toEqual([]);
  });

  it("clears staging folders a crashed reuse left behind", async () => {
    const paths = await fixture();
    const stale = nodePath.join(paths.parent, `${DEPENDENCY_STAGING_PREFIX}crashed`);
    await write(stale, "0/file", "left\n");
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60_000);
    await utimes(stale, twoHoursAgo, twoHoursAgo);

    await reuse(paths);

    await vi.waitFor(async () => expect(await stagingLeftovers(paths.parent)).toEqual([]));
  });

  it.skipIf(process.platform === "darwin")("reuses nothing off macOS", async () => {
    const paths = await fixture();
    expect(
      await Effect.runPromise(
        reuseWorktreeDependencies({
          sourceRoot: paths.source,
          worktreeRoot: paths.worktree,
          git: git(),
        }),
      ),
    ).toEqual({ kind: "skipped", reason: "unsupported-platform" });
  });

  it.skipIf(process.platform !== "darwin")(
    "clones with clonefile: the clone is the checkout's own, links intact",
    async () => {
      const paths = await fixture();

      const result = await reuse(paths, { operations: macOSTreeOperations });

      expect(result).toEqual({
        kind: "reused",
        published: ["apps/web/node_modules", "node_modules"],
        withheld: 0,
      });
      const cloned = nodePath.join(
        paths.worktree,
        "node_modules/.bun/vite@1.0.0/node_modules/vite/index.js",
      );
      await writeFile(cloned, "changed in the worktree\n");
      expect(
        await readFile(
          nodePath.join(paths.source, "node_modules/.bun/vite@1.0.0/node_modules/vite/index.js"),
          "utf8",
        ),
      ).toBe("export const vite = true;\n");
      expect(await readlink(nodePath.join(paths.worktree, "apps/web/node_modules/vite"))).toBe(
        "../../../node_modules/.bun/vite@1.0.0/node_modules/vite",
      );
      expect(await stagingLeftovers(paths.parent)).toEqual([]);
    },
  );

  it.skipIf(process.platform !== "darwin")(
    "never publishes over an existing folder with renamex_np",
    async () => {
      const paths = await fixture();
      const staged = nodePath.join(paths.scratch, "staged");
      await write(staged, "file", "staged\n");
      await write(paths.worktree, "node_modules/keep.txt", "mine\n");

      const moved = await macOSTreeOperations.publish(
        [{ source: staged, target: nodePath.join(paths.worktree, "node_modules") }],
        new AbortController().signal,
      );

      expect(moved).toEqual([false]);
      expect(await readdir(nodePath.join(paths.worktree, "node_modules"))).toEqual(["keep.txt"]);
    },
  );
});
