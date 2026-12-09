import { describe, expect, it, vi } from "vite-plus/test";
import {
  PROJECT_READ_FILE_CHUNK_BYTES,
  PROJECT_READ_FILE_CHUNKED_MAX_BYTES,
  type ProjectReadFileChunkInput,
  type ProjectReadFileChunkResult,
} from "@ryco/contracts";

import {
  clearWorkspaceFileReadCache,
  readWorkspaceFileBytes,
  readWorkspaceFileBytesFromTransport,
  WORKSPACE_FILE_CHUNKS_IN_FLIGHT,
  type WorkspaceFileChunkTransport,
} from "./workspaceFileRead.ts";

const reference = { cwd: "/repo", relativePath: "docs/sample.pdf" };
const FILE = "%PDF-1.7 abcdefgh";
const FINGERPRINT = "stat:one";

/** Serves `file` in `sliceBytes` pieces, as the node would. */
function chunkServer(
  file: string,
  sliceBytes: number,
  overrides?: Partial<ProjectReadFileChunkResult>,
) {
  return vi.fn(async (input: ProjectReadFileChunkInput): Promise<ProjectReadFileChunkResult> => ({
    relativePath: input.relativePath,
    offset: input.offset,
    totalBytes: file.length,
    dataBase64: btoa(file.slice(input.offset, input.offset + sliceBytes)),
    mimeType: "application/pdf",
    fingerprint: FINGERPRINT,
    ...(input.offset > 0 ? overrides : {}),
  }));
}

describe("readWorkspaceFileBytes", () => {
  it("assembles sequential chunks, pins the first fingerprint and reports progress", async () => {
    const readChunk = chunkServer(FILE, 6);
    const progress: Array<[number, number]> = [];
    const result = await readWorkspaceFileBytes({
      reference,
      readChunk,
      onProgress: ({ loadedBytes, totalBytes }) => progress.push([loadedBytes, totalBytes]),
    });

    expect(new TextDecoder().decode(result.bytes)).toBe(FILE);
    expect(result.mimeType).toBe("application/pdf");
    expect(result.fingerprint).toBe(FINGERPRINT);
    expect(readChunk.mock.calls.map(([input]) => input)).toEqual([
      { ...reference, offset: 0 },
      { ...reference, offset: 6, expectedFingerprint: FINGERPRINT },
      { ...reference, offset: 12, expectedFingerprint: FINGERPRINT },
    ]);
    expect(progress).toEqual([
      [6, FILE.length],
      [12, FILE.length],
      [FILE.length, FILE.length],
    ]);
  });

  it("fails when a later chunk disagrees with the first", async () => {
    for (const overrides of [
      { offset: 7 },
      { totalBytes: FILE.length + 1 },
      { fingerprint: "stat:two" },
      { mimeType: "image/png" },
    ]) {
      await expect(
        readWorkspaceFileBytes({ reference, readChunk: chunkServer(FILE, 6, overrides) }),
      ).rejects.toThrow("File changed while it was being read. Try again.");
    }
  });

  it("refuses an oversized file, an oversized chunk and an empty chunk", async () => {
    const oversizedFile = vi.fn(async (input: ProjectReadFileChunkInput) => ({
      relativePath: input.relativePath,
      offset: 0,
      totalBytes: PROJECT_READ_FILE_CHUNKED_MAX_BYTES + 1,
      dataBase64: btoa("%PDF-"),
      mimeType: "application/pdf",
      fingerprint: FINGERPRINT,
    }));
    await expect(readWorkspaceFileBytes({ reference, readChunk: oversizedFile })).rejects.toThrow(
      "Invalid file size.",
    );
    expect(oversizedFile).toHaveBeenCalledTimes(1);

    const big = "a".repeat(PROJECT_READ_FILE_CHUNK_BYTES + 3);
    await expect(
      readWorkspaceFileBytes({ reference, readChunk: chunkServer(big, big.length) }),
    ).rejects.toThrow("Invalid file chunk.");
    await expect(
      readWorkspaceFileBytes({ reference, readChunk: chunkServer(FILE, 6, { dataBase64: "" }) }),
    ).rejects.toThrow("Invalid file chunk.");
  });

  it("stops requesting chunks once aborted", async () => {
    const controller = new AbortController();
    const serve = chunkServer(FILE, 6);
    const readChunk = vi.fn(async (input: ProjectReadFileChunkInput) => {
      const result = await serve(input);
      controller.abort();
      return result;
    });
    await expect(
      readWorkspaceFileBytes({ reference, readChunk, signal: controller.signal }),
    ).rejects.toThrow("File load cancelled.");
    expect(readChunk).toHaveBeenCalledTimes(1);
  });
});

/**
 * Byte equality reported as the first differing offset. `toEqual` walks a
 * typed array element by element and took about 6 s per 4 MiB comparison.
 */
function expectSameBytes(actual: Uint8Array, expected: Uint8Array): void {
  expect(actual.byteLength).toBe(expected.byteLength);
  const firstDifference = actual.findIndex((byte, index) => byte !== expected[index]);
  expect(firstDifference).toBe(-1);
}

describe("readWorkspaceFileBytes in flight and cached (D7)", () => {
  /** A 4 MiB image served by a node with one round trip of latency per request. */
  function imageNode(fingerprint = FINGERPRINT, answersUnchanged = true) {
    const total = 4 * 1024 * 1024;
    const file = new Uint8Array(total).map((_, index) => index % 251);
    let inFlight = 0;
    let maxInFlight = 0;
    // Round trips on the longest chain: a request waits on the one whose answer freed its lane.
    let lastAnsweredDepth = 0;
    let roundTrips = 0;
    let base64Chars = 0;
    const readChunk = vi.fn(async (input: ProjectReadFileChunkInput) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      const depth = lastAnsweredDepth + 1;
      roundTrips = Math.max(roundTrips, depth);
      // Latency without a clock: the answer comes after other lanes had their turn.
      for (let tick = 0; tick < 4; tick += 1) await Promise.resolve();
      inFlight -= 1;
      lastAnsweredDepth = depth;
      const unchanged = answersUnchanged && input.knownFingerprint === fingerprint;
      const slice = unchanged
        ? new Uint8Array(0)
        : file.subarray(input.offset, input.offset + PROJECT_READ_FILE_CHUNK_BYTES);
      const dataBase64 = Buffer.from(slice).toString("base64");
      base64Chars += dataBase64.length;
      return {
        relativePath: input.relativePath,
        offset: input.offset,
        totalBytes: total,
        dataBase64,
        mimeType: "image/png",
        fingerprint,
        ...(unchanged ? { unchanged: true as const } : {}),
      };
    });
    return {
      readChunk,
      file,
      stats: () => ({
        requests: readChunk.mock.calls.length,
        maxInFlight,
        roundTrips,
        base64Chars,
      }),
    };
  }

  it("reads the rest a few chunks at a time, then reopens an unchanged file from memory", async () => {
    clearWorkspaceFileReadCache();
    const node = imageNode();
    const read = () =>
      readWorkspaceFileBytes({ reference, readChunk: node.readChunk, cacheScope: "env-a" });
    const first = await read();
    expectSameBytes(first.bytes, node.file);
    const opened = node.stats();
    // 16 chunks: the first alone, then 15 three at a time (6 round trips instead of 16).
    expect(opened.requests).toBe(16);
    expect(opened.maxInFlight).toBe(WORKSPACE_FILE_CHUNKS_IN_FLIGHT);
    expect(opened.roundTrips).toBe(6);

    const again = await read();
    expectSameBytes(again.bytes, node.file);
    expect(again.bytes).not.toBe(first.bytes);
    const reopened = node.stats();
    expect(reopened.requests - opened.requests).toBe(1);
    expect(reopened.base64Chars - opened.base64Chars).toBe(0);
    expect(node.readChunk.mock.calls[16]?.[0]).toEqual({
      ...reference,
      offset: 0,
      knownFingerprint: FINGERPRINT,
    });
  });

  it("uses the cache against an older node too, and reads a changed file again", async () => {
    clearWorkspaceFileReadCache();
    const older = imageNode(FINGERPRINT, false);
    await readWorkspaceFileBytes({ reference, readChunk: older.readChunk, cacheScope: "env-a" });
    // The older node sends the first chunk anyway; its fingerprint says the rest is held.
    await readWorkspaceFileBytes({ reference, readChunk: older.readChunk, cacheScope: "env-a" });
    expect(older.stats().requests).toBe(17);

    const changed = imageNode("stat:changed");
    const result = await readWorkspaceFileBytes({
      reference,
      readChunk: changed.readChunk,
      cacheScope: "env-a",
    });
    expect(result.fingerprint).toBe("stat:changed");
    expect(changed.stats().requests).toBe(16);
    // Another environment never shares the entry.
    const other = imageNode();
    await readWorkspaceFileBytes({ reference, readChunk: other.readChunk, cacheScope: "env-b" });
    expect(other.readChunk.mock.calls[0]?.[0]).toEqual({ ...reference, offset: 0 });
  });
});

describe("readWorkspaceFileBytesFromTransport", () => {
  it("reads over the transport current at the start and fails if it is replaced mid-read", async () => {
    const first: WorkspaceFileChunkTransport = { readFileChunk: chunkServer(FILE, 6) };
    expect(
      new TextDecoder().decode(
        (await readWorkspaceFileBytesFromTransport({ reference, currentTransport: () => first }))
          .bytes,
      ),
    ).toBe(FILE);

    const serveFirst = chunkServer(FILE, 6);
    const second = { readFileChunk: chunkServer(FILE, 6) };
    let current: WorkspaceFileChunkTransport | undefined;
    const swapping: WorkspaceFileChunkTransport = {
      readFileChunk: async (input) => {
        current = second;
        return serveFirst(input);
      },
    };
    current = swapping;
    await expect(
      readWorkspaceFileBytesFromTransport({ reference, currentTransport: () => current }),
    ).rejects.toThrow("File connection changed.");
    expect(second.readFileChunk).not.toHaveBeenCalled();

    current = undefined;
    await expect(
      readWorkspaceFileBytesFromTransport({ reference, currentTransport: () => current }),
    ).rejects.toThrow("File connection unavailable.");
  });
});
