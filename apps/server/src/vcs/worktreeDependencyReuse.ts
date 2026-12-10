/**
 * Dependency reuse for new worktrees: a new checkout starts with the source checkout's installed
 * `node_modules` trees, cloned copy-on-write, so the project's setup script (`bun install`) finds
 * them in place and has nothing to do, and an agent without one does not start with no
 * dependencies at all.
 *
 * On APFS one `clonefile(2)` call clones a whole directory tree: the clone shares the source's
 * disk blocks and diverges only where a file is written later, so the source can never change
 * through it (hard links in the source, such as pnpm's store links, become separate clones). Node
 * cannot clone a directory and per-file clones (`cp -c`) take ten times longer than the one call
 * (24 s against 2 s on Ryco's own 174k-entry tree), so the call runs through JavaScript for
 * Automation, which ships with macOS. Ported from Synara's `worktreeDependencyClone.ts` (#2403).
 *
 * Conservative, and best effort: anything it cannot prove leaves the checkout as it was, and the
 * setup script installs as before.
 * - macOS only. Elsewhere, or across volumes, nothing is cloned.
 * - Every lockfile the new checkout tracks must be byte-identical to the source's, the same
 *   lockfiles must sit beside them (an untracked `package-lock.json` next to `bun.lock` means
 *   another package manager installed the tree), each package's `packageManager` field must
 *   match, and the source tree must have been installed after its lockfile last changed.
 * - Trees are cloned into a private staging folder beside the checkout and audited there: a
 *   symbolic link that is absolute or climbs out of the checkout would point at the source, so
 *   its tree stays out. Path-keyed tool caches are dropped, and each tree moves in with one
 *   atomic rename, only to a Git-ignored path where nothing exists yet. An existing folder is
 *   never replaced.
 * - Bounded by {@link DEPENDENCY_REUSE_TIMEOUT}; interrupting it (the worktree is being removed)
 *   stops it before or between the renames.
 *
 * Loaded through `import()` when a worktree is created, never at boot.
 *
 * @module vcs/worktreeDependencyReuse
 */
import { execFile } from "node:child_process";
import { constants as fsConstants, promises as fsPromises } from "node:fs";
import { availableParallelism } from "node:os";
import nodePath from "node:path";

import { Data, Duration, Effect, Option } from "effect";

import { isPathInside } from "../pathContainment.ts";

export const DEPENDENCY_LOCKFILE_NAMES = [
  "bun.lock",
  "bun.lockb",
  "package-lock.json",
  "npm-shrinkwrap.json",
  "pnpm-lock.yaml",
  "yarn.lock",
] as const;
const LOCKFILE_NAMES: ReadonlySet<string> = new Set(DEPENDENCY_LOCKFILE_NAMES);
/**
 * Package managers that install from a global store by cloning or linking files in parallel:
 * measured on Ryco's own tree, a warm `bun install` (2-3 s idle, 4-5 s under load) is as fast as
 * the one serialized directory clone (2 s idle, 8 s under load) before its link audit, so
 * `auto` leaves them to their install. npm and Yarn copy every file out of their caches.
 */
const STORE_INSTALLER_LOCKFILE_NAMES: ReadonlySet<string> = new Set([
  "bun.lock",
  "bun.lockb",
  "pnpm-lock.yaml",
]);

/** `git ls-files` pathspecs for every manifest and lockfile planning reads. */
export const DEPENDENCY_REUSE_PATHSPECS: ReadonlyArray<string> = [
  ":(glob)**/package.json",
  ...DEPENDENCY_LOCKFILE_NAMES.map((name) => `:(glob)**/${name}`),
];

const DEPENDENCY_DIRECTORY = "node_modules";
/** Tool caches that key entries by absolute path; rebuilt on demand, so a clone drops them. */
const DROPPED_CACHE_DIRECTORIES = [".cache", ".vite", ".vite-temp"];
/**
 * What a package manager touches at the top of a tree on every install: `.bin` (Bun re-links it
 * even when nothing changed), npm's hidden lockfile, pnpm's and Yarn's state. With the tree's
 * own folder they date the last install.
 */
const INSTALL_STAMPS = [
  ".bin",
  ".package-lock.json",
  ".modules.yaml",
  ".yarn-state.yml",
  ".yarn-integrity",
];
/** An install that rewrites its lockfile writes it shortly after the tree. */
const INSTALL_STAMP_TOLERANCE_MS = 10_000;

/** The whole reuse, planning included, never takes longer; the setup script waits at most this. */
export const DEPENDENCY_REUSE_TIMEOUT = Duration.seconds(15);
const MAX_TREES = 256;
const MAX_LOCKFILES = 64;
const MAX_LOCKFILE_BYTES = 16 * 1024 * 1024;
const MAX_TOTAL_LOCKFILE_BYTES = 64 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 1024 * 1024;

/** Staging folders beside the checkout; one left by a crash is removed by a later reuse. */
export const DEPENDENCY_STAGING_PREFIX = ".ryco-dependencies-";
const STALE_STAGING_MS = 60 * 60_000;

// `find` over the staged trees is single-threaded; a few over disjoint subtrees halve the scan.
const MAX_LINK_SCAN_PROCESSES = 8;
const MAX_LINK_SCAN_EXPANSION = 4096;
const MAX_LINK_SCAN_ARG_BYTES = 64 * 1024;
const MAX_UNSPLIT_ROOTS_PER_SCAN = 32;
const LINK_READ_CONCURRENCY = 64;
const MAX_TOOL_OUTPUT_BYTES = 256 * 1024 * 1024;

/** A step of the reuse failed; the reuse reports it and leaves the checkout as it is. */
export class DependencyReuseError extends Data.TaggedError("DependencyReuseError")<{
  readonly detail: string;
  readonly cause?: unknown;
}> {}

const toReuseError = (cause: unknown) =>
  cause instanceof DependencyReuseError
    ? cause
    : new DependencyReuseError({
        detail: cause instanceof Error ? cause.message : String(cause),
        cause,
      });

export interface DependencyTreePair {
  readonly source: string;
  readonly target: string;
}

export type DependencyReuseSkipReason =
  | "unsupported-platform"
  | "no-lockfile"
  | "installs-from-store"
  | "too-many-lockfiles"
  | "lockfile-mismatch"
  | "package-manager-mismatch"
  | "stale-install"
  | "nothing-to-reuse"
  | "not-ignored"
  | "clone-failed";

export type DependencyReusePlan =
  | { readonly kind: "reuse"; readonly pairs: ReadonlyArray<DependencyTreePair> }
  | { readonly kind: "skip"; readonly reason: DependencyReuseSkipReason };

export type DependencyReuseResult =
  | { readonly kind: "skipped"; readonly reason: DependencyReuseSkipReason }
  | {
      readonly kind: "reused";
      /** Checkout-relative folders now in place. */
      readonly published: ReadonlyArray<string>;
      /** Trees cloned but kept out: an unsafe link, a failed rename, or a folder already there. */
      readonly withheld: number;
    }
  /** An error or the deadline; whatever was published before stays. */
  | { readonly kind: "failed"; readonly detail: string };

/**
 * The two native operations. Each takes pairs and answers, per pair, whether it worked; neither
 * may follow a symbolic link at the target or replace anything that exists there.
 */
export interface DependencyTreeOperations {
  /** Clone each source tree to its target. */
  readonly clone: (
    pairs: ReadonlyArray<DependencyTreePair>,
    signal: AbortSignal,
  ) => Promise<ReadonlyArray<boolean>>;
  /** Move each staged tree to its target. */
  readonly publish: (
    pairs: ReadonlyArray<DependencyTreePair>,
    signal: AbortSignal,
  ) => Promise<ReadonlyArray<boolean>>;
}

/** Git, from the driver: its executable, environment and process lanes. */
export interface DependencyReuseGit {
  /** The checkout's tracked paths that match {@link DEPENDENCY_REUSE_PATHSPECS}, `/`-separated. */
  readonly listTracked: (
    worktreeRoot: string,
  ) => Effect.Effect<ReadonlyArray<string>, DependencyReuseError>;
  /** Which of these checkout-relative paths Git ignores there. */
  readonly listIgnored: (
    worktreeRoot: string,
    relativePaths: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlySet<string>, DependencyReuseError>;
}

// --- Files ---------------------------------------------------------------------------------

const lstatOrNull = (filePath: string) => fsPromises.lstat(filePath).catch(() => null);

/** No component of the parent folder is a symbolic link. */
async function hasPhysicalParent(filePath: string): Promise<boolean> {
  const parent = nodePath.dirname(filePath);
  return (await fsPromises.realpath(parent).catch(() => null)) === parent;
}

/** A regular file's bytes, read through a descriptor that refuses links, at most `maxBytes`. */
async function readBoundedFile(filePath: string, maxBytes: number): Promise<Buffer | null> {
  if (!(await hasPhysicalParent(filePath))) return null;
  try {
    const file = await fsPromises.open(
      filePath,
      fsConstants.O_RDONLY | fsConstants.O_NOFOLLOW | fsConstants.O_NONBLOCK,
    );
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.size > maxBytes) return null;
      // One byte more than the size, so a file that grows while read is noticed.
      const data = Buffer.allocUnsafe(stat.size + 1);
      let offset = 0;
      while (offset < data.length) {
        const { bytesRead } = await file.read(data, offset, data.length - offset, offset);
        if (bytesRead === 0) break;
        offset += bytesRead;
      }
      return offset === stat.size ? data.subarray(0, offset) : null;
    } finally {
      await file.close();
    }
  } catch {
    return null;
  }
}

async function readPackageManagerField(packageJsonPath: string): Promise<string | null> {
  const contents = await readBoundedFile(packageJsonPath, MAX_MANIFEST_BYTES);
  if (contents === null) return null;
  try {
    const parsed: unknown = JSON.parse(contents.toString("utf8"));
    const field =
      typeof parsed === "object" && parsed !== null
        ? (parsed as Record<string, unknown>).packageManager
        : undefined;
    return typeof field === "string" ? field : null;
  } catch {
    return null;
  }
}

async function lockfileNamesIn(directory: string): Promise<string> {
  const entries = await fsPromises.readdir(directory).catch(() => [] as string[]);
  return entries
    .filter((name) => LOCKFILE_NAMES.has(name))
    .toSorted()
    .join("\0");
}

/** The newest modification time among a tree and the stamps at its top. */
async function installStampMs(tree: string): Promise<number> {
  const stats = await Promise.all(
    [tree, ...INSTALL_STAMPS.map((name) => nodePath.join(tree, name))].map(lstatOrNull),
  );
  return Math.max(...stats.map((stat) => stat?.mtimeMs ?? 0));
}

const isSafeRelativePath = (entry: string) =>
  entry.length > 0 &&
  !nodePath.posix.isAbsolute(entry) &&
  !entry.split("/").some((part) => part === "" || part === "." || part === "..");

// --- Planning ------------------------------------------------------------------------------

/**
 * Which trees to clone, or why none. `trackedPaths` are the new checkout's tracked manifests and
 * lockfiles (`git ls-files` with {@link DEPENDENCY_REUSE_PATHSPECS}).
 */
export async function planDependencyReuse(input: {
  readonly sourceRoot: string;
  readonly worktreeRoot: string;
  readonly trackedPaths: ReadonlyArray<string>;
  /** `auto`: skip projects whose package manager installs from a global store (Bun, pnpm). */
  readonly mode?: "auto" | "always" | undefined;
  readonly signal?: AbortSignal | undefined;
}): Promise<DependencyReusePlan> {
  const tracked = input.trackedPaths.filter(
    (entry) => isSafeRelativePath(entry) && !entry.split("/").includes(DEPENDENCY_DIRECTORY),
  );
  const lockfiles = tracked.filter((entry) => LOCKFILE_NAMES.has(nodePath.posix.basename(entry)));
  if (lockfiles.length === 0) return { kind: "skip", reason: "no-lockfile" };
  if (
    input.mode === "auto" &&
    lockfiles.every((entry) => STORE_INSTALLER_LOCKFILE_NAMES.has(nodePath.posix.basename(entry)))
  ) {
    return { kind: "skip", reason: "installs-from-store" };
  }
  if (lockfiles.length > MAX_LOCKFILES) return { kind: "skip", reason: "too-many-lockfiles" };

  const [sourceRoot, worktreeRoot] = await Promise.all([
    fsPromises.realpath(input.sourceRoot),
    fsPromises.realpath(input.worktreeRoot),
  ]);
  const source = (relative: string, ...rest: string[]) =>
    nodePath.join(sourceRoot, ...relative.split("/"), ...rest);
  const target = (relative: string, ...rest: string[]) =>
    nodePath.join(worktreeRoot, ...relative.split("/"), ...rest);

  // The same resolved dependencies: every lockfile identical.
  let lockfileBudget = MAX_TOTAL_LOCKFILE_BYTES;
  const lockfileMtimeMs = new Map<string, number>();
  for (const lockfile of lockfiles) {
    input.signal?.throwIfAborted();
    const maxBytes = Math.min(MAX_LOCKFILE_BYTES, lockfileBudget);
    const [sourceBytes, targetBytes, sourceStat] = await Promise.all([
      readBoundedFile(source(lockfile), maxBytes),
      readBoundedFile(target(lockfile), maxBytes),
      lstatOrNull(source(lockfile)),
    ]);
    if (sourceBytes === null || targetBytes === null || !sourceBytes.equals(targetBytes)) {
      return { kind: "skip", reason: "lockfile-mismatch" };
    }
    lockfileBudget -= sourceBytes.length;
    const directory = nodePath.posix.dirname(lockfile);
    lockfileMtimeMs.set(
      directory,
      Math.max(lockfileMtimeMs.get(directory) ?? 0, sourceStat?.mtimeMs ?? Infinity),
    );
  }

  // The same package manager: the same lockfiles beside them, the same `packageManager`.
  const lockfileDirectories = [...lockfileMtimeMs.keys()];
  for (const directory of lockfileDirectories) {
    input.signal?.throwIfAborted();
    const [sourceNames, targetNames, sourceManager, targetManager] = await Promise.all([
      lockfileNamesIn(source(directory)),
      lockfileNamesIn(target(directory)),
      readPackageManagerField(source(directory, "package.json")),
      readPackageManagerField(target(directory, "package.json")),
    ]);
    if (sourceNames !== targetNames || sourceManager !== targetManager) {
      return { kind: "skip", reason: "package-manager-mismatch" };
    }
  }

  // Installed from these lockfiles: a tree older than its lockfile (a pull without an install)
  // would hand the checkout dependencies its lockfile does not describe.
  for (const directory of lockfileDirectories) {
    const tree = source(directory, DEPENDENCY_DIRECTORY);
    if (!(await lstatOrNull(tree))?.isDirectory()) continue;
    const stampMs = await installStampMs(tree);
    if (stampMs + INSTALL_STAMP_TOLERANCE_MS < lockfileMtimeMs.get(directory)!) {
      return { kind: "skip", reason: "stale-install" };
    }
  }

  const coveredByLockfile = (directory: string) =>
    lockfileDirectories.some(
      (lockDirectory) =>
        lockDirectory === "." ||
        directory === lockDirectory ||
        directory.startsWith(`${lockDirectory}/`),
    );
  const packageDirectories = [
    ...new Set(
      tracked
        .filter((entry) => nodePath.posix.basename(entry) === "package.json")
        .map((entry) => nodePath.posix.dirname(entry)),
    ),
  ]
    .filter(coveredByLockfile)
    .toSorted();

  const pairs: DependencyTreePair[] = [];
  for (const directory of packageDirectories) {
    if (pairs.length >= MAX_TREES) break;
    input.signal?.throwIfAborted();
    const pair = {
      source: source(directory, DEPENDENCY_DIRECTORY),
      target: target(directory, DEPENDENCY_DIRECTORY),
    };
    const [sourceEntry, targetEntry, sourceParent, targetParent] = await Promise.all([
      lstatOrNull(pair.source),
      lstatOrNull(pair.target),
      hasPhysicalParent(pair.source),
      hasPhysicalParent(pair.target),
    ]);
    // A linked node_modules would clone the link, and an existing target is someone else's.
    if (sourceParent && targetParent && sourceEntry?.isDirectory() && targetEntry === null) {
      pairs.push(pair);
    }
  }
  return pairs.length > 0 ? { kind: "reuse", pairs } : { kind: "skip", reason: "nothing-to-reuse" };
}

// --- Native operations (macOS) ------------------------------------------------------------

const runTool = (command: string, args: ReadonlyArray<string>, signal: AbortSignal) =>
  new Promise<string>((resolve, reject) => {
    execFile(
      command,
      [...args],
      { signal, maxBuffer: MAX_TOOL_OUTPUT_BYTES, encoding: "utf8" },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });

// One process per batch. clonefile keeps links inside the tree as they are.
const JXA_TREE_OPERATIONS = `
function run(argv) {
  var operation = argv[0];
  ObjC.bindFunction(operation, ["int", ["char *", "char *", "unsigned int"]]);
  // CLONE_NOFOLLOW; RENAME_EXCL | RENAME_NOFOLLOW_ANY.
  var flags = operation === "clonefile" ? 0x0001 : 0x00000014;
  var results = [];
  for (var index = 1; index + 1 < argv.length; index += 2) {
    results.push($[operation](argv[index], argv[index + 1], flags) === 0);
  }
  return JSON.stringify(results);
}
`;

async function runTreeOperation(
  operation: "clonefile" | "renamex_np",
  pairs: ReadonlyArray<DependencyTreePair>,
  signal: AbortSignal,
): Promise<ReadonlyArray<boolean>> {
  if (pairs.length === 0) return [];
  const stdout = await runTool(
    "/usr/bin/osascript",
    [
      "-l",
      "JavaScript",
      "-e",
      JXA_TREE_OPERATIONS,
      operation,
      ...pairs.flatMap((pair) => [pair.source, pair.target]),
    ],
    signal,
  );
  const parsed: unknown = JSON.parse(stdout.trim());
  if (
    !Array.isArray(parsed) ||
    parsed.length !== pairs.length ||
    !parsed.every((entry) => typeof entry === "boolean")
  ) {
    throw new Error(`${operation} returned an unexpected result.`);
  }
  return parsed;
}

/** `clonefile(2)` and `renamex_np(2)` with `RENAME_EXCL`, through JavaScript for Automation. */
export const macOSTreeOperations: DependencyTreeOperations = {
  clone: (pairs, signal) => runTreeOperation("clonefile", pairs, signal),
  publish: (pairs, signal) => runTreeOperation("renamex_np", pairs, signal),
};

// --- Link audit ----------------------------------------------------------------------------

interface StagedTree extends DependencyTreePair {
  readonly stagingPath: string;
}

const readDirectoryOrNull = (directory: string) =>
  fsPromises.readdir(directory, { withFileTypes: true }).catch(() => null);

/**
 * Disjoint subtrees that together cover every staged tree: each tree's children, with child
 * folders expanded one more level (a store such as `.bun` or `.pnpm` holds most of a tree). A
 * folder that cannot be read is kept whole, so `find` reports it.
 */
async function splitLinkScanPaths(roots: ReadonlyArray<string>): Promise<string[]> {
  const paths: string[] = [];
  await Promise.all(
    roots.map(async (root) => {
      const entries = await readDirectoryOrNull(root);
      if (entries === null) {
        paths.push(root);
        return;
      }
      await Promise.all(
        entries.map(async (entry) => {
          const entryPath = nodePath.join(root, entry.name);
          const children = entry.isDirectory() ? await readDirectoryOrNull(entryPath) : null;
          if (children === null || children.length > MAX_LINK_SCAN_EXPANSION) {
            paths.push(entryPath);
            return;
          }
          for (const child of children) paths.push(nodePath.join(entryPath, child.name));
        }),
      );
    }),
  );
  return paths;
}

async function listSymbolicLinks(
  roots: ReadonlyArray<string>,
  signal: AbortSignal,
): Promise<string[]> {
  const paths = await splitLinkScanPaths(roots);
  if (paths.length === 0) return [];
  const processCount = Math.max(
    1,
    Math.min(MAX_LINK_SCAN_PROCESSES, availableParallelism(), paths.length),
  );
  let groups = Array.from({ length: processCount }, (): string[] => []);
  for (const [index, entryPath] of paths.entries()) groups[index % processCount]!.push(entryPath);
  const groupBytes = (group: ReadonlyArray<string>) =>
    group.reduce((bytes, entry) => bytes + Buffer.byteLength(entry) + 1, 0);
  if (groups.some((group) => groupBytes(group) > MAX_LINK_SCAN_ARG_BYTES)) {
    groups = Array.from({ length: Math.ceil(roots.length / MAX_UNSPLIT_ROOTS_PER_SCAN) }, (_, i) =>
      roots.slice(i * MAX_UNSPLIT_ROOTS_PER_SCAN, (i + 1) * MAX_UNSPLIT_ROOTS_PER_SCAN),
    );
  }
  const find = process.platform === "darwin" ? "/usr/bin/find" : "find";
  // Every path is absolute, so `find` never reads one as an option or an expression.
  const outputs = await Promise.all(
    groups.map((group) => runTool(find, ["-P", ...group, "-type", "l", "-print0"], signal)),
  );
  return outputs.flatMap((output) => output.split("\0").filter(Boolean));
}

const inside = (root: string, candidate: string) =>
  isPathInside({ root, candidate, allowRoot: true });

/**
 * Every symbolic link in the staged trees, judged by its text where it will be. What a clone adds
 * over a fresh install is links whose text points at the source checkout: absolute ones, and
 * relative ones that climb out of the checkout. Any other link resolves in the new checkout as
 * the install's identical link would, through the checkout's own files and trees, so a tree is
 * unsafe only for those, for a `..` that may climb out of a linked folder, and for a link into
 * a dependency tree that is not reused (it would dangle). A link into another reused tree makes
 * that tree required: it is published first. A link into the checkout's own files (a workspace
 * package) needs its target there.
 */
async function auditStagedLinks(
  roots: { readonly sourceRoot: string; readonly worktreeRoot: string; readonly staging: string },
  trees: ReadonlyArray<StagedTree>,
  signal: AbortSignal,
): Promise<{
  readonly unsafe: ReadonlySet<string>;
  readonly required: ReadonlyMap<string, ReadonlySet<string>>;
}> {
  const links = await listSymbolicLinks(
    trees.map((tree) => tree.stagingPath),
    signal,
  );
  const byStagingName = new Map(trees.map((tree) => [nodePath.basename(tree.stagingPath), tree]));
  const byTarget = new Map(trees.map((tree) => [tree.target, tree]));
  const unsafe = new Set<string>();
  const required = new Map(trees.map((tree) => [tree.target, new Set<string>()]));

  const judge = async (link: string, tree: StagedTree): Promise<boolean> => {
    const contents = await fsPromises.readlink(link).catch(() => null);
    if (contents === null || nodePath.isAbsolute(contents)) return false;
    // A `..` after a named part climbs out of that part, which may itself be a link.
    const parts = contents.split(nodePath.sep);
    const firstNamed = parts.findIndex((part) => part !== "" && part !== "." && part !== "..");
    if (firstNamed >= 0 && parts.slice(firstNamed).includes("..")) return false;

    const directory = nodePath.dirname(nodePath.relative(tree.stagingPath, link));
    const original = nodePath.resolve(tree.source, directory, contents);
    const relocated = nodePath.resolve(tree.target, directory, contents);
    if (
      !inside(roots.sourceRoot, original) ||
      !inside(roots.worktreeRoot, relocated) ||
      nodePath.relative(roots.sourceRoot, original) !==
        nodePath.relative(roots.worktreeRoot, relocated)
    ) {
      return false;
    }

    const targetParts = nodePath.relative(roots.worktreeRoot, relocated).split(nodePath.sep);
    const dependencyIndex = targetParts.indexOf(DEPENDENCY_DIRECTORY);
    if (dependencyIndex >= 0) {
      const owner = byTarget.get(
        nodePath.join(roots.worktreeRoot, ...targetParts.slice(0, dependencyIndex + 1)),
      );
      if (!owner) return false;
      if (owner !== tree) required.get(tree.target)!.add(owner.target);
      return true;
    }
    return (await lstatOrNull(relocated)) !== null;
  };

  for (let offset = 0; offset < links.length; offset += LINK_READ_CONCURRENCY) {
    signal.throwIfAborted();
    await Promise.all(
      links.slice(offset, offset + LINK_READ_CONCURRENCY).map(async (link) => {
        const stagingName = nodePath.relative(roots.staging, link).split(nodePath.sep, 1)[0]!;
        const tree = byStagingName.get(stagingName);
        if (!tree || unsafe.has(tree.target)) return;
        if (!(await judge(link, tree))) unsafe.add(tree.target);
      }),
    );
  }
  return { unsafe, required };
}

// --- Staging -------------------------------------------------------------------------------

const removeDetached = (directory: string) =>
  Effect.promise(() => fsPromises.rm(directory, { recursive: true, force: true })).pipe(
    Effect.ignoreCause({ log: true }),
    Effect.forkDetach,
    Effect.asVoid,
  );

/** Staging folders a crashed reuse left beside checkouts; a running one is far younger. */
const sweepStaleStaging = (parent: string) =>
  Effect.promise(async () => {
    const entries = await fsPromises.readdir(parent).catch(() => [] as string[]);
    const stale: string[] = [];
    for (const name of entries) {
      if (!name.startsWith(DEPENDENCY_STAGING_PREFIX)) continue;
      const stat = await lstatOrNull(nodePath.join(parent, name));
      if (stat?.isDirectory() && Date.now() - stat.mtimeMs > STALE_STAGING_MS) {
        stale.push(nodePath.join(parent, name));
      }
    }
    return stale;
  }).pipe(Effect.flatMap((stale) => Effect.forEach(stale, removeDetached, { discard: true })));

const relativeTarget = (worktreeRoot: string, target: string) =>
  nodePath.relative(worktreeRoot, target).split(nodePath.sep).join("/");

const ignoredPairs = <P extends DependencyTreePair>(
  git: DependencyReuseGit,
  worktreeRoot: string,
  pairs: ReadonlyArray<P>,
) =>
  Effect.gen(function* () {
    // A trailing slash asks about the folder, so `node_modules/` patterns match.
    const relative = pairs.map((pair) => `${relativeTarget(worktreeRoot, pair.target)}/`);
    const ignored = yield* git.listIgnored(worktreeRoot, relative);
    return pairs.filter((_pair, index) => ignored.has(relative[index]!));
  });

const attempt = <A>(run: (signal: AbortSignal) => Promise<A>) =>
  Effect.tryPromise({ try: run, catch: toReuseError });

/**
 * Clones the source checkout's dependency trees into a new checkout, as planned by
 * {@link planDependencyReuse}. Never fails: an error or the deadline leaves the checkout without
 * the trees not yet published, and reports why.
 */
export const reuseWorktreeDependencies = (input: {
  readonly sourceRoot: string;
  readonly worktreeRoot: string;
  readonly git: DependencyReuseGit;
  /** `auto` leaves Bun and pnpm projects to their own installs; `always` by default. */
  readonly mode?: "auto" | "always" | undefined;
  /** Defaults to {@link macOSTreeOperations} on macOS; elsewhere nothing is reused. */
  readonly operations?: DependencyTreeOperations | undefined;
  readonly timeout?: Duration.Input | undefined;
}): Effect.Effect<DependencyReuseResult> => {
  const operations =
    input.operations ?? (process.platform === "darwin" ? macOSTreeOperations : undefined);
  if (operations === undefined) {
    return Effect.succeed({ kind: "skipped", reason: "unsupported-platform" });
  }
  return Effect.gen(function* () {
    const [sourceRoot, worktreeRoot] = yield* attempt(() =>
      Promise.all([fsPromises.realpath(input.sourceRoot), fsPromises.realpath(input.worktreeRoot)]),
    );
    const trackedPaths = yield* input.git.listTracked(worktreeRoot);
    const plan = yield* attempt((signal) =>
      planDependencyReuse({ sourceRoot, worktreeRoot, trackedPaths, mode: input.mode, signal }),
    );
    if (plan.kind === "skip") return { kind: "skipped", reason: plan.reason } as const;
    const pairs = yield* ignoredPairs(input.git, worktreeRoot, plan.pairs);
    if (pairs.length === 0) return { kind: "skipped", reason: "not-ignored" } as const;

    // Beside the checkout: on its volume for the rename, and never seen by its Git.
    const parent = nodePath.dirname(worktreeRoot);
    yield* sweepStaleStaging(parent);
    return yield* Effect.acquireUseRelease(
      attempt(() => fsPromises.mkdtemp(nodePath.join(parent, DEPENDENCY_STAGING_PREFIX))),
      (staging) =>
        Effect.gen(function* () {
          const staged: StagedTree[] = pairs.map((pair, index) => ({
            source: pair.source,
            target: pair.target,
            stagingPath: nodePath.join(staging, String(index)),
          }));
          const cloned = yield* attempt((signal) =>
            operations.clone(
              staged.map((tree) => ({ source: tree.source, target: tree.stagingPath })),
              signal,
            ),
          );
          const complete: StagedTree[] = [];
          for (const [index, tree] of staged.entries()) {
            const stat = yield* Effect.promise(() => lstatOrNull(tree.stagingPath));
            if (cloned[index] && stat?.isDirectory()) complete.push(tree);
          }
          if (complete.length === 0) return { kind: "skipped", reason: "clone-failed" } as const;

          const { unsafe, required } = yield* attempt((signal) =>
            auditStagedLinks({ sourceRoot, worktreeRoot, staging }, complete, signal),
          );
          const safe = complete.filter((tree) => !unsafe.has(tree.target));
          // Only inside the private copies, never in the source or the checkout.
          yield* attempt(() =>
            Promise.all(
              safe.flatMap((tree) =>
                DROPPED_CACHE_DIRECTORIES.map((cache) =>
                  fsPromises.rm(nodePath.join(tree.stagingPath, cache), {
                    recursive: true,
                    force: true,
                  }),
                ),
              ),
            ),
          );
          // Ignore rules may have changed while the trees were cloned.
          let pending = safe.length > 0 ? yield* ignoredPairs(input.git, worktreeRoot, safe) : [];
          const published = new Set<string>();
          // Required trees first. A failed rename or a cycle keeps the trees that need it out.
          while (pending.length > 0) {
            const ready = pending.filter((tree) =>
              [...required.get(tree.target)!].every((target) => published.has(target)),
            );
            if (ready.length === 0) break;
            const moved = yield* attempt((signal) =>
              operations.publish(
                ready.map((tree) => ({ source: tree.stagingPath, target: tree.target })),
                signal,
              ),
            );
            for (const [index, tree] of ready.entries()) {
              if (moved[index]) published.add(tree.target);
            }
            const attempted = new Set(ready.map((tree) => tree.target));
            pending = pending.filter((tree) => !attempted.has(tree.target));
          }
          return {
            kind: "reused",
            published: [...published]
              .map((target) => relativeTarget(worktreeRoot, target))
              .toSorted(),
            withheld: complete.length - published.size,
          } as const;
        }),
      // Published trees were moved out, so an all-published staging is empty and goes at once.
      // What else is left is cloned trees kept out; deleting one takes seconds (unlike the
      // clone), so nobody waits for it.
      (staging) =>
        Effect.promise(() =>
          fsPromises.rmdir(staging).then(
            () => true,
            () => false,
          ),
        ).pipe(Effect.flatMap((removed) => (removed ? Effect.void : removeDetached(staging)))),
    );
  }).pipe(
    Effect.timeoutOption(input.timeout ?? DEPENDENCY_REUSE_TIMEOUT),
    Effect.map((result): DependencyReuseResult =>
      Option.isSome(result)
        ? result.value
        : { kind: "failed", detail: "Timed out reusing installed dependencies." },
    ),
    Effect.catch((error) =>
      Effect.succeed<DependencyReuseResult>({ kind: "failed", detail: error.detail }),
    ),
  );
};
