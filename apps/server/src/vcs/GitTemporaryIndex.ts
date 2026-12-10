/**
 * GitTemporaryIndex - seeding a throwaway index (`GIT_INDEX_FILE`) from a checkout's real one.
 *
 * Checkpoint capture and the cross-node project export both record the working tree with
 * `add -A` into a temporary index, never touching the checkout's own index. Seeding that index
 * with a copy of the real one lets `add -A` reuse its stat data instead of rehashing every
 * tracked file.
 *
 * @module GitTemporaryIndex
 */
import { Cause, Effect, Option } from "effect";
import type { FileSystem, Path } from "effect";

import { SCRATCH_INDEX_CONFIG_ARGS } from "./GitDurableWrites.ts";
import { readCheckoutGitDir } from "./gitCheckoutHead.ts";

/** `ls-files -v` of the seeded index; a larger listing falls back to `read-tree HEAD`. */
const TEMPORARY_INDEX_LISTING_MAX_BYTES = 64 * 1024 * 1024;

/** One git command, as the checkpoint store's VCS driver and the git driver both run them. */
export interface TemporaryIndexGitCommand {
  readonly operation: string;
  readonly cwd: string;
  readonly args: ReadonlyArray<string>;
  readonly stdin?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly allowNonZeroExit?: boolean;
  readonly maxOutputBytes?: number;
  readonly truncateOutputAtMaxBytes?: boolean;
}

/**
 * Variables that point git at another repository or index than the checkout's `.git` names:
 * with any of them set, only git can say where the index is.
 */
const GIT_LOCATION_ENV = ["GIT_DIR", "GIT_INDEX_FILE", "GIT_WORK_TREE", "GIT_COMMON_DIR"] as const;

/** Index entry flags (on disk): assume-unchanged ("valid") and "extended flags follow". */
const INDEX_ENTRY_ASSUME_VALID = 0x8000;
const INDEX_ENTRY_EXTENDED = 0x4000;
const INDEX_ENTRY_NAME_LENGTH = 0x0fff;
/** Extensions whose index cannot stand on its own: split index, sparse index. */
const SELF_INSUFFICIENT_INDEX_EXTENSIONS = new Set(["link", "sdir"]);

/**
 * True when `bytes` is a complete index (versions 2 to 4, SHA-1 or SHA-256) none of whose entries
 * carries flags a seeded `add -A` must know about: assume-unchanged, skip-worktree or
 * intent-to-add (the last two live in the extended flags). False when some entry does, or when
 * the bytes do not read as such an index; the caller then asks git (`ls-files -v`), as before.
 * Saves that git process for the common checkout, whose entries carry no such flags.
 */
export function indexEntriesArePlain(bytes: Uint8Array): boolean {
  if (bytes.length < 12) return false;
  if (bytes[0] !== 0x44 || bytes[1] !== 0x49 || bytes[2] !== 0x52 || bytes[3] !== 0x43) {
    return false; // "DIRC"
  }
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4);
  if (version < 2 || version > 4) return false;
  const entryCount = view.getUint32(8);
  // The hash width is not in the header: a walk with the wrong one cannot land on the trailer.
  return [20, 32].some((hashLength) =>
    walkPlainIndex(bytes, view, version, entryCount, hashLength),
  );
}

function walkPlainIndex(
  bytes: Uint8Array,
  view: DataView,
  version: number,
  entryCount: number,
  hashLength: number,
): boolean {
  const end = bytes.length - hashLength;
  // ctime, mtime, dev, ino, mode, uid, gid, size, the object id, then the flags.
  const flagsOffset = 40 + hashLength;
  let at = 12;
  for (let entry = 0; entry < entryCount; entry++) {
    if (at + flagsOffset + 2 > end) return false;
    const flags = view.getUint16(at + flagsOffset);
    if ((flags & (INDEX_ENTRY_ASSUME_VALID | INDEX_ENTRY_EXTENDED)) !== 0) return false;
    let name = at + flagsOffset + 2;
    if (version === 4) {
      // The prefix length shared with the previous name, as a varint, then the rest of the name.
      while (name < end && (bytes[name]! & 0x80) !== 0) name++;
      name++;
      const terminator = bytes.indexOf(0, name);
      if (terminator < 0 || terminator >= end) return false;
      at = terminator + 1;
      continue;
    }
    const nameLength = flags & INDEX_ENTRY_NAME_LENGTH;
    const terminator =
      nameLength === INDEX_ENTRY_NAME_LENGTH ? bytes.indexOf(0, name) : name + nameLength;
    if (terminator < 0 || terminator >= end || bytes[terminator] !== 0) return false;
    // Entries are NUL-padded to a multiple of eight bytes, with at least one NUL.
    at += (flagsOffset + 2 + (terminator - name) + 8) & ~7;
  }
  while (at < end) {
    if (at + 8 > end) return false;
    const signature = String.fromCharCode(...bytes.subarray(at, at + 4));
    if (SELF_INSUFFICIENT_INDEX_EXTENSIONS.has(signature)) return false;
    at += 8 + view.getUint32(at + 4);
  }
  return at === end;
}

export type TemporaryIndexGit<E> = (input: TemporaryIndexGitCommand) => Effect.Effect<
  {
    readonly exitCode: number;
    readonly stdout: string;
    readonly stdoutTruncated: boolean;
  },
  E
>;

/**
 * The checkout's real index, absolute: read from its `.git` when `cwd` is a working tree root,
 * else from git (`--git-path` resolves the per-worktree index of a linked worktree). Null when
 * git cannot say.
 */
const locateCheckoutIndex = <E>(input: {
  readonly git: TemporaryIndexGit<E>;
  readonly path: Path.Path;
  readonly operation: string;
  readonly cwd: string;
}): Effect.Effect<string | null, E> =>
  Effect.gen(function* () {
    if (GIT_LOCATION_ENV.every((name) => process.env[name] === undefined)) {
      const gitDir = yield* readCheckoutGitDir(input.cwd);
      if (gitDir !== null) return input.path.join(gitDir, "index");
    }
    const located = yield* input.git({
      operation: input.operation,
      cwd: input.cwd,
      args: ["rev-parse", "--path-format=absolute", "--git-path", "index"],
      allowNonZeroExit: true,
    });
    const indexPath = located.stdout.trim();
    return located.exitCode !== 0 || indexPath.length === 0 || !input.path.isAbsolute(indexPath)
      ? null
      : indexPath;
  });

/**
 * Seeds the temporary index at `tempIndexPath` with a copy of the checkout's real index, so
 * `add -A` reuses its stat data instead of rehashing every tracked file (the fresh `read-tree
 * HEAD` index has none). The resulting tree is the same as `read-tree HEAD` + `add -A`:
 * assume-unchanged entries are re-armed on the copy so `add -A` stats them. False when the copy
 * cannot give that tree and the caller must seed from HEAD instead: no index yet, a split index,
 * or skip-worktree entries (`add -A` keeps their index version where `read-tree HEAD` yields the
 * HEAD version). Never fails.
 *
 * `env` must point `GIT_INDEX_FILE` at `tempIndexPath`; the real index is located without it.
 * Commands on the copy never split it and never run the user's hooks (`SCRATCH_INDEX_CONFIG_ARGS`).
 */
export const seedIndexFromCheckout = <E>(input: {
  readonly git: TemporaryIndexGit<E>;
  readonly fs: FileSystem.FileSystem;
  readonly path: Path.Path;
  readonly operation: string;
  readonly cwd: string;
  readonly tempIndexPath: string;
  readonly env: NodeJS.ProcessEnv;
}): Effect.Effect<boolean> =>
  Effect.gen(function* () {
    const { fs, path } = input;
    const indexPath = yield* locateCheckoutIndex(input);
    if (indexPath === null) {
      return false;
    }
    // A split index keeps its shared half next to the real index.
    const gitDirEntries = yield* fs.readDirectory(path.dirname(indexPath));
    if (gitDirEntries.some((entry) => entry.startsWith("sharedindex."))) {
      return false;
    }
    const indexInfo = yield* fs.stat(indexPath);
    if (Option.isNone(indexInfo.mtime)) {
      return false;
    }
    yield* fs.copyFile(indexPath, input.tempIndexPath);
    // Git trusts an entry's stat data only when the file is older than the
    // index itself ("racy git"). A fresh copy would look newer than the
    // original and hide a same-size edit made in the index's own timestamp,
    // so the copy keeps the original's mtime (millisecond-truncated, which
    // only makes more entries count as racy).
    yield* fs.utimes(input.tempIndexPath, indexInfo.mtime.value, indexInfo.mtime.value);
    if (
      Number(indexInfo.size) <= TEMPORARY_INDEX_LISTING_MAX_BYTES &&
      indexEntriesArePlain(yield* fs.readFile(input.tempIndexPath))
    ) {
      return true;
    }

    const listed = yield* input.git({
      operation: input.operation,
      cwd: input.cwd,
      args: [...SCRATCH_INDEX_CONFIG_ARGS, "ls-files", "-v", "-z"],
      env: input.env,
      maxOutputBytes: TEMPORARY_INDEX_LISTING_MAX_BYTES,
      truncateOutputAtMaxBytes: true,
    });
    if (listed.stdoutTruncated) {
      return false;
    }
    const assumeUnchanged: Array<string> = [];
    for (const record of listed.stdout.split("\0")) {
      if (record.length < 3) continue;
      const tag = record[0]!;
      if (tag === "S" || tag === "s") {
        return false;
      }
      // `-v` lowercases the tag of assume-unchanged entries.
      if (tag !== tag.toUpperCase()) {
        assumeUnchanged.push(record.slice(2));
      }
    }
    if (assumeUnchanged.length > 0) {
      yield* input.git({
        operation: input.operation,
        cwd: input.cwd,
        args: [
          ...SCRATCH_INDEX_CONFIG_ARGS,
          "update-index",
          "--no-assume-unchanged",
          "-z",
          "--stdin",
        ],
        stdin: `${assumeUnchanged.join("\0")}\0`,
        env: input.env,
      });
    }
    return true;
  }).pipe(
    Effect.catchCause((cause) =>
      Effect.logDebug("could not seed a temporary index from the checkout index", {
        operation: input.operation,
        cwd: input.cwd,
        cause: Cause.pretty(cause),
      }).pipe(Effect.as(false)),
    ),
  );
