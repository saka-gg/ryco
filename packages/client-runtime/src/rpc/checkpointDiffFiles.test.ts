import type { EnvironmentId, ThreadId } from "@ryco/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { appAtomRegistry } from "./atomRegistry.ts";
import {
  appendCheckpointDiffFileIndexPage,
  CheckpointDiffChangedError,
  createCheckpointDiffFilePatches,
  nextCheckpointDiffFileIndexOffset,
  readCheckpointDiffFileIndex,
} from "./checkpointDiffFiles.ts";
import {
  checkpointDiffCacheKey,
  decodeCheckpointDiffRequest,
  type CheckpointDiffInput,
} from "./checkpointDiffStore.ts";
import * as Option from "effect/Option";

const threadId = "thread-1" as ThreadId;
const input: CheckpointDiffInput = {
  environmentId: "env-a" as EnvironmentId,
  threadId,
  fromTurnCount: 0,
  toTurnCount: 2,
  ignoreWhitespace: false,
  fileIndex: true,
};
const segment = (name: string) =>
  [
    `diff --git a/${name} b/${name}`,
    `--- a/${name}`,
    `+++ b/${name}`,
    "@@ -1 +1 @@",
    "-a",
    "+b",
  ].join("\n");
const commits = { fromCommitOid: "c0", toCommitOid: "c2" };
const served = {
  commits,
  files: [0, 1, 2].map((index) => ({
    index,
    path: `f${index}.ts`,
    status: "modified" as const,
    additions: 1,
    deletions: 1,
    patchChars: 60,
  })),
  fileCount: 3,
  localPatches: null,
};

/** A file patch store whose node answers full-thread diffs with `getFullThreadDiff`. */
const storeOver = (getFullThreadDiff: (request: never) => Promise<unknown>) =>
  createCheckpointDiffFilePatches({
    resolveOrchestrationApi: () => ({ getFullThreadDiff, getTurnDiff: vi.fn() }) as never,
    maxRetainedChars: 100,
  });

describe("readCheckpointDiffFileIndex", () => {
  it("takes a node's file list, and splits an older node's whole diff", () => {
    expect(
      readCheckpointDiffFileIndex({
        threadId,
        fromTurnCount: 0,
        toTurnCount: 2,
        diff: "",
        fileView: { ...commits, files: served.files },
      }),
    ).toEqual(served);
    const whole = readCheckpointDiffFileIndex({
      threadId,
      fromTurnCount: 0,
      toTurnCount: 2,
      diff: `${segment("a.ts")}\n${segment("b.ts")}\n`,
    });
    expect(whole.commits).toBeNull();
    expect(whole.files.map((file) => [file.path, file.additions, file.deletions])).toEqual([
      ["a.ts", 1, 1],
      ["b.ts", 1, 1],
    ]);
    expect(whole.localPatches?.[1]).toBe(segment("b.ts"));
  });
});

describe("createCheckpointDiffFilePatches", () => {
  function setup() {
    const getFullThreadDiff = vi.fn(
      async (request: { fileView?: { kind: string; indices?: ReadonlyArray<number> } }) => ({
        threadId,
        fromTurnCount: 0,
        toTurnCount: 2,
        diff: "",
        fileView: {
          ...commits,
          patches: (request.fileView?.indices ?? []).map((index) => ({
            index,
            patch: segment(`f${index}.ts`),
          })),
        },
      }),
    );
    const store = storeOver(getFullThreadDiff);
    const read = (key: string) => appAtomRegistry.get(store.filePatchAtom(key));
    return { store, read, getFullThreadDiff };
  }

  it("loads files opened in one tick with one request, and never twice", async () => {
    const { store, read, getFullThreadDiff } = setup();
    const first = store.loadFilePatch(input, served, 0);
    const second = store.loadFilePatch(input, served, 2);
    store.loadFilePatch(input, served, 0);
    expect(read(first).isLoading).toBe(true);
    await vi.waitFor(() => expect(read(second).patch).toBe(segment("f2.ts")));
    expect(getFullThreadDiff).toHaveBeenCalledTimes(1);
    expect(getFullThreadDiff.mock.calls[0]?.[0]).toMatchObject({
      fileView: { kind: "files", indices: [0, 2] },
    });
    store.loadFilePatch(input, served, 2);
    expect(getFullThreadDiff).toHaveBeenCalledTimes(1);
    store.clear();
  });

  it("refuses patches of another commit pair and bounds what it keeps", async () => {
    const { store, read } = setup();
    const moved = { ...served, commits: { fromCommitOid: "c0", toCommitOid: "other" } };
    const key = store.loadFilePatch(input, moved, 1);
    await vi.waitFor(() => expect(read(key).error).toContain("changed"));

    // 60-character patches against a 100-character bound: the older one goes.
    const a = store.loadFilePatch(input, served, 0);
    await vi.waitFor(() => expect(read(a).patch).not.toBeNull());
    const b = store.loadFilePatch(input, served, 1);
    await vi.waitFor(() => expect(read(b).patch).not.toBeNull());
    expect(read(a).patch).toBeNull();
    store.clear();
  });

  it("serves an older node's whole diff from the split, with no request", () => {
    const { store, read, getFullThreadDiff } = setup();
    const whole = readCheckpointDiffFileIndex({
      threadId,
      fromTurnCount: 0,
      toTurnCount: 2,
      diff: segment("a.ts"),
    });
    expect(read(store.loadFilePatch(input, whole, 0)).patch).toBe(segment("a.ts"));
    expect(getFullThreadDiff).not.toHaveBeenCalled();
    store.clear();
  });
});

describe("paged file lists (#1371)", () => {
  const file = (index: number) => ({
    index,
    path: `src/f${index}.ts`,
    status: "modified" as const,
    additions: 1,
    deletions: 0,
    patchChars: 40,
  });
  const range = (from: number, to: number) =>
    Array.from({ length: to - from }, (_, offset) => file(from + offset));
  const paged: CheckpointDiffInput = { ...input, fileIndexPageSize: 2 };

  it("asks for the first page and keys a paged read apart from a whole one", () => {
    const request = decodeCheckpointDiffRequest(paged);
    expect(Option.getOrThrow(request).input).toMatchObject({
      fileView: { kind: "index", offset: 0, limit: 2 },
    });
    expect(Option.getOrThrow(decodeCheckpointDiffRequest(input)).input).toMatchObject({
      fileView: { kind: "index" },
    });
    expect(Option.getOrThrow(decodeCheckpointDiffRequest(input)).input.fileView).not.toHaveProperty(
      "limit",
    );
    expect(checkpointDiffCacheKey(paged)).not.toBe(checkpointDiffCacheKey(input));
  });

  it("reads a paged list's count, and appends pages in order, once each, until complete", () => {
    const index = readCheckpointDiffFileIndex({
      threadId,
      fromTurnCount: 0,
      toTurnCount: 2,
      diff: "",
      fileView: { ...commits, files: range(0, 2), fileCount: 5 },
    });
    expect(index.fileCount).toBe(5);
    expect(nextCheckpointDiffFileIndexOffset(index.files, index.fileCount)).toBe(2);
    const second = appendCheckpointDiffFileIndexPage(index.files, range(2, 4), 5);
    expect(second.next).toBe(4);
    // A repeated page adds nothing and ends the list rather than asking for it again.
    expect(appendCheckpointDiffFileIndexPage(second.files, range(2, 4), 5).next).toBeNull();
    const last = appendCheckpointDiffFileIndexPage(second.files, range(4, 5), 5);
    expect(last.files.map((entry) => entry.index)).toEqual([0, 1, 2, 3, 4]);
    expect(last.next).toBeNull();
    expect(appendCheckpointDiffFileIndexPage(range(0, 2), [], 5).next).toBeNull();
  });

  function pagingSetup(toCommitOid: string) {
    const getFullThreadDiff = vi.fn(
      async (request: { fileView?: { kind: string; offset?: number; limit?: number } }) => {
        const offset = request.fileView?.offset ?? 0;
        const limit = request.fileView?.limit ?? 5;
        return {
          threadId,
          fromTurnCount: 0,
          toTurnCount: 2,
          diff: "",
          fileView: {
            fromCommitOid: "c0",
            toCommitOid,
            files: range(offset, Math.min(offset + limit, 5)),
            fileCount: 5,
          },
        };
      },
    );
    const store = storeOver(getFullThreadDiff);
    return { store, getFullThreadDiff };
  }

  const firstPage = { commits, files: range(0, 2), fileCount: 5, localPatches: null };

  it("loads the next page of the commit pair the list was read at", async () => {
    const { store, getFullThreadDiff } = pagingSetup("c2");
    const page = await store.loadFileIndexPage(paged, firstPage, 2, 2);
    expect(page.map((entry) => entry.index)).toEqual([2, 3]);
    expect(getFullThreadDiff.mock.calls[0]?.[0]).toMatchObject({
      toTurnCount: 2,
      fileView: { kind: "index", offset: 2, limit: 2 },
    });
  });

  it("refuses a page of a diff that changed since the list was read", async () => {
    // A new turn or a revert moved the checkpoint: the node now reads another commit pair.
    const { store } = pagingSetup("c3");
    await expect(store.loadFileIndexPage(paged, firstPage, 2, 2)).rejects.toBeInstanceOf(
      CheckpointDiffChangedError,
    );
  });
});
