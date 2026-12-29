import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// The phone's attachment files, with expo-file-system faked by an in-memory
// file tree. What it proves: an attachment is read over the transport of its
// own machine (never a URL), once for every caller asking at the same time,
// into a file named after it; a released read stops; a machine's purge drops
// its files and only its; and the previous run's files go before the first write.

const hoisted = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  directories: new Set<string>(),
}));

vi.mock("expo-file-system", () => {
  const { files, directories } = hoisted;
  const uriOf = (parts: ReadonlyArray<string | { uri: string }>) =>
    parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
  class Directory {
    readonly uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = uriOf(parts);
    }
    get exists() {
      return (
        directories.has(this.uri) || [...files.keys()].some((uri) => uri.startsWith(`${this.uri}/`))
      );
    }
    create() {
      directories.add(this.uri);
    }
    delete() {
      for (const uri of directories) if (uri.startsWith(this.uri)) directories.delete(uri);
      for (const uri of files.keys()) if (uri.startsWith(`${this.uri}/`)) files.delete(uri);
    }
  }
  class File {
    readonly uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = uriOf(parts);
    }
    get exists() {
      return files.has(this.uri);
    }
    write(content: Uint8Array) {
      files.set(this.uri, content);
    }
    delete() {
      files.delete(this.uri);
    }
  }
  return { Directory, File, Paths: { cache: { uri: "file:///cache" } } };
});

import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";

import {
  acquireAttachmentFile,
  ATTACHMENT_ROW_READS_AT_ONCE,
  AttachmentTooLargeError,
  attachmentFileSegment,
  clearAttachmentFilesFromEarlierRuns,
  holdAttachmentFile,
  peekStoredAttachmentFile,
  purgeAttachmentFiles,
  readStoredAttachmentFile,
  attachmentFileKey,
  resetAttachmentFilesForTests,
  type AttachmentFileReference,
} from "./attachmentFiles";

const reference = (environmentId: string, attachmentId = "att-1"): AttachmentFileReference => ({
  environmentId: environmentId as EnvironmentId,
  threadId: "thread-1" as ThreadId,
  messageId: "message-1" as MessageId,
  attachmentId,
  name: "shot.png",
  sizeBytes: 3,
});

/** A machine's attachment transport, answering one 3-byte chunk. */
function transport() {
  const readChunk = vi.fn(async (input: { offset: number }) => ({
    offset: input.offset,
    totalBytes: 3,
    dataBase64: btoa("abc"),
  }));
  return { readChunk };
}

beforeEach(() => {
  hoisted.files.clear();
  hoisted.directories.clear();
  resetAttachmentFilesForTests();
});

describe("attachment files", () => {
  it("reads over the machine's own transport once for every caller, into a named file", async () => {
    const machineA = transport();
    const machineB = transport();
    const first = acquireAttachmentFile({
      reference: reference("env-a"),
      currentTransport: () => machineA,
    });
    const second = acquireAttachmentFile({
      reference: reference("env-a"),
      currentTransport: () => machineB,
    });
    const uri = await first.promise;
    expect(await second.promise).toBe(uri);
    expect(machineA.readChunk).toHaveBeenCalledTimes(1);
    expect(machineB.readChunk).not.toHaveBeenCalled();
    expect(uri).toBe("file:///cache/attachment-files/env-a/thread-1/message-1/att-1/shot.png");
    expect(new TextDecoder().decode(hoisted.files.get(uri))).toBe("abc");
    // Kept for this run: the next caller reads nothing.
    expect(readStoredAttachmentFile(attachmentFileKey(reference("env-a")))).toBe(uri);
  });

  it("fails without a connection and stops a read nobody wants anymore", async () => {
    const offline = acquireAttachmentFile({
      reference: reference("env-a"),
      currentTransport: () => undefined,
    });
    await expect(offline.promise).rejects.toThrow("Attachment connection unavailable.");

    let release!: () => void;
    const slow = {
      readChunk: vi.fn(
        () =>
          new Promise<{ offset: number; totalBytes: number; dataBase64: string }>((resolve) => {
            release = () => resolve({ offset: 0, totalBytes: 3, dataBase64: btoa("abc") });
          }),
      ),
    };
    const lease = acquireAttachmentFile({
      reference: reference("env-a", "att-2"),
      currentTransport: () => slow,
    });
    lease.release();
    release();
    await expect(lease.promise).rejects.toThrow();
    expect(readStoredAttachmentFile(attachmentFileKey(reference("env-a", "att-2")))).toBe(
      undefined,
    );
  });

  it("keeps a file a row holds when the budget evicts, and evicts the next oldest instead", async () => {
    const machine = transport();
    const read = (attachmentId: string) =>
      acquireAttachmentFile({
        reference: reference("env-a", attachmentId),
        currentTransport: () => machine,
      }).promise;
    const heldUri = await read("held");
    const heldKey = attachmentFileKey(reference("env-a", "held"));
    const release = holdAttachmentFile(heldKey);
    const firstUri = await read("att-0");
    for (let index = 1; index < 160; index += 1) await read(`att-${index}`);
    expect(peekStoredAttachmentFile(heldKey)).toBe(heldUri);
    expect(hoisted.files.has(heldUri)).toBe(true);
    expect(
      peekStoredAttachmentFile(attachmentFileKey(reference("env-a", "att-0"))),
    ).toBeUndefined();
    expect(hoisted.files.has(firstUri)).toBe(false);
    expect(() => release()).not.toThrow();
  });

  it("lets held files run over the budget and trims one once released", async () => {
    const machine = transport();
    const keys: string[] = [];
    const uris: string[] = [];
    const releases: Array<() => void> = [];
    for (let index = 0; index <= 160; index += 1) {
      const next = reference("env-a", `att-${index}`);
      const key = attachmentFileKey(next);
      keys.push(key);
      releases.push(holdAttachmentFile(key));
      uris.push(
        await acquireAttachmentFile({ reference: next, currentTransport: () => machine }).promise,
      );
    }
    for (const key of keys) expect(peekStoredAttachmentFile(key)).toBeDefined();
    releases[0]?.();
    expect(peekStoredAttachmentFile(keys[0] ?? "")).toBeUndefined();
    expect(hoisted.files.has(uris[0] ?? "")).toBe(false);
    expect(peekStoredAttachmentFile(keys[1] ?? "")).toBeDefined();
    // A second release changes nothing.
    releases[0]?.();
    expect(peekStoredAttachmentFile(keys[1] ?? "")).toBeDefined();
    expect(peekStoredAttachmentFile(keys[160] ?? "")).toBeDefined();
  });

  it("purges one machine's files with its device data", async () => {
    const machine = transport();
    const a = await acquireAttachmentFile({
      reference: reference("env-a"),
      currentTransport: () => machine,
    }).promise;
    const b = await acquireAttachmentFile({
      reference: reference("env-b"),
      currentTransport: () => machine,
    }).promise;
    // The device-data purge (Clear device cache, forget, sign-out) runs this.
    purgeAttachmentFiles("env-a" as EnvironmentId);
    expect(hoisted.files.has(a)).toBe(false);
    expect(hoisted.files.has(b)).toBe(true);
  });

  it("clears the previous run's files at launch, once", () => {
    hoisted.files.set("file:///cache/attachment-files/env-old/x/old.png", new Uint8Array([1]));
    clearAttachmentFilesFromEarlierRuns();
    expect(hoisted.files.size).toBe(0);
    hoisted.files.set("file:///cache/attachment-files/env-a/y/new.png", new Uint8Array([1]));
    clearAttachmentFilesFromEarlierRuns();
    expect(hoisted.files.size).toBe(1);
  });

  it("clears the previous run's files before the first write", async () => {
    hoisted.files.set("file:///cache/attachment-files/env-old/x/old.png", new Uint8Array([1]));
    const machine = transport();
    await acquireAttachmentFile({ reference: reference("env-a"), currentTransport: () => machine })
      .promise;
    expect(hoisted.files.has("file:///cache/attachment-files/env-old/x/old.png")).toBe(false);
  });

  it("gives an attachment id two messages share a file per message", async () => {
    const source = reference("env-a");
    const fork = {
      ...source,
      threadId: "thread-2" as ThreadId,
      messageId: "message-2" as MessageId,
    };
    const machine = transport();
    const sourceUri = await acquireAttachmentFile({
      reference: source,
      currentTransport: () => machine,
    }).promise;
    const forkUri = await acquireAttachmentFile({
      reference: fork,
      currentTransport: () => machine,
    }).promise;
    expect(forkUri).not.toBe(sourceUri);
    expect(hoisted.files.has(sourceUri)).toBe(true);
    expect(hoisted.files.has(forkUri)).toBe(true);
  });

  it("keeps file names inside their folder", () => {
    expect(attachmentFileSegment("../../etc/passwd", "x")).toBe("__.._etc_passwd");
    expect(attachmentFileSegment("", "fallback")).toBe("fallback");
    expect(attachmentFileSegment("report 2026.pdf", "x")).toBe("report 2026.pdf");
  });

  it("keeps a thread's preview apart from the original the gallery opens", async () => {
    const original = transport();
    // A machine that makes previews: a 2-byte preview of the 3-byte original.
    const previews = {
      readChunk: vi.fn(async (input: { offset: number; preview?: number | undefined }) =>
        input.preview === undefined
          ? { offset: input.offset, totalBytes: 3, dataBase64: btoa("abc") }
          : { offset: input.offset, totalBytes: 2, dataBase64: btoa("pv"), preview: true },
      ),
    };
    const thumbnail = { ...reference("env-a"), preview: 512 as const };
    const previewUri = await acquireAttachmentFile({
      reference: thumbnail,
      currentTransport: () => previews,
    }).promise;
    expect(previewUri).toBe(
      "file:///cache/attachment-files/env-a/thread-1/message-1/att-1/preview-512/shot.png",
    );
    expect(new TextDecoder().decode(hoisted.files.get(previewUri))).toBe("pv");
    expect(previews.readChunk).toHaveBeenCalledWith(expect.objectContaining({ preview: 512 }));
    expect(readStoredAttachmentFile(attachmentFileKey(reference("env-a")))).toBeUndefined();

    const originalUri = await acquireAttachmentFile({
      reference: reference("env-a"),
      currentTransport: () => original,
    }).promise;
    expect(originalUri).toBe(
      "file:///cache/attachment-files/env-a/thread-1/message-1/att-1/shot.png",
    );
    expect(original.readChunk).toHaveBeenCalledWith(
      expect.not.objectContaining({ preview: expect.anything() }),
    );

    // A machine that makes no previews answers with the original; it shows as it is.
    const older = transport();
    const fallback = await acquireAttachmentFile({
      reference: { ...reference("env-b"), preview: 1024 },
      currentTransport: () => older,
    }).promise;
    expect(new TextDecoder().decode(hoisted.files.get(fallback))).toBe("abc");
  });

  it("keeps an original a preview read got once, so opening the image reads nothing again", async () => {
    // A small image (or a GIF): the machine answers the preview read with the original.
    const machine = {
      readChunk: vi.fn(async (input: { offset: number; preview?: number | undefined }) => ({
        offset: input.offset,
        totalBytes: 3,
        dataBase64: btoa("abc"),
        ...(input.preview === undefined ? {} : { preview: false }),
      })),
    };
    const shown = { ...reference("env-a"), preview: 512 as const };
    const shownUri = await acquireAttachmentFile({
      reference: shown,
      currentTransport: () => machine,
    }).promise;
    expect(shownUri).toBe("file:///cache/attachment-files/env-a/thread-1/message-1/att-1/shot.png");
    expect(peekStoredAttachmentFile(attachmentFileKey(shown))).toBe(shownUri);

    // The gallery opens the original: nothing is read again.
    const opened = await acquireAttachmentFile({
      reference: reference("env-a"),
      currentTransport: () => machine,
    }).promise;
    expect(opened).toBe(shownUri);
    expect(machine.readChunk).toHaveBeenCalledTimes(1);
    expect(hoisted.files.size).toBe(1);

    // A row holding it by its preview key holds the original's file.
    const release = holdAttachmentFile(attachmentFileKey(shown));
    release();
  });

  it("keeps the original's file when two preview sizes both get it, in any order or at once", async () => {
    // The chat asks for 1024 px, the artifacts sheet for 512 px; a small image has no preview.
    const chat = { ...reference("env-a"), preview: 1024 as const };
    const artifacts = { ...reference("env-a"), preview: 512 as const };
    const orders = [
      { first: chat, second: artifacts, atOnce: false },
      { first: artifacts, second: chat, atOnce: false },
      { first: chat, second: artifacts, atOnce: true },
    ];
    for (const { first, second, atOnce } of orders) {
      hoisted.files.clear();
      resetAttachmentFilesForTests();
      const machine = transport();
      const read = (next: AttachmentFileReference) =>
        acquireAttachmentFile({ reference: next, currentTransport: () => machine }).promise;
      const uris = atOnce
        ? await Promise.all([read(first), read(second), read(reference("env-a"))])
        : [await read(first), await read(second), await read(reference("env-a"))];
      expect(new Set(uris).size).toBe(1);
      expect([...hoisted.files.keys()]).toEqual([uris[0]]);
      for (const key of [first, second, reference("env-a")].map(attachmentFileKey)) {
        expect(peekStoredAttachmentFile(key)).toBe(uris[0]);
        expect(readStoredAttachmentFile(key)).toBe(uris[0]);
      }
      // A row holding it by one size keeps it for all of them; its bytes count once.
      const release = holdAttachmentFile(attachmentFileKey(second));
      for (let index = 1; index <= 160; index += 1) await read(reference("env-a", `att-${index}`));
      expect(hoisted.files.has(uris[0] ?? "")).toBe(true);
      expect(hoisted.files.size).toBe(160);
      release();
    }
  });

  it("never evicts the file a read just handed out, also when rows hold the whole budget", async () => {
    const machine = transport();
    const read = (attachmentId: string) =>
      acquireAttachmentFile({
        reference: reference("env-a", attachmentId),
        currentTransport: () => machine,
      }).promise;
    for (let index = 0; index < 160; index += 1) {
      await read(`att-${index}`);
      holdAttachmentFile(attachmentFileKey(reference("env-a", `att-${index}`)));
    }
    const uri = await read("one-more");
    expect(hoisted.files.has(uri)).toBe(true);
    // The next one takes its place.
    await read("another");
    expect(hoisted.files.has(uri)).toBe(false);
  });

  it("loads a large photo's preview by itself, and waits for a tap when only its original would come", async () => {
    // A 30 MB photo: the auto-load limit (12 MB) is on what the machine sends, not the original.
    const large = { ...reference("env-a"), sizeBytes: 30 * 1024 * 1024, preview: 1024 as const };
    const previews = {
      readChunk: vi.fn(async (input: { offset: number; preview?: number | undefined }) => ({
        offset: input.offset,
        totalBytes: 2,
        dataBase64: btoa("pv"),
        ...(input.preview === undefined ? {} : { preview: true }),
      })),
    };
    const shown = await acquireAttachmentFile({
      reference: large,
      currentTransport: () => previews,
      maxBytes: 12 * 1024 * 1024,
    }).promise;
    expect(new TextDecoder().decode(hoisted.files.get(shown))).toBe("pv");

    // A machine that makes no previews would send the 30 MB original: nothing is read past the
    // first chunk and nothing is kept.
    const older = {
      readChunk: vi.fn(async (input: { offset: number }) => ({
        offset: input.offset,
        totalBytes: 30 * 1024 * 1024,
        dataBase64: btoa("abc"),
      })),
    };
    await expect(
      acquireAttachmentFile({
        reference: { ...large, environmentId: "env-b" as EnvironmentId },
        currentTransport: () => older,
        maxBytes: 12 * 1024 * 1024,
      }).promise,
    ).rejects.toBeInstanceOf(AttachmentTooLargeError);
    expect(older.readChunk).toHaveBeenCalledTimes(1);
    expect(
      peekStoredAttachmentFile(
        attachmentFileKey({ ...large, environmentId: "env-b" as EnvironmentId }),
      ),
    ).toBeUndefined();
  });

  it("reads a few row images at a time, first asked first, and never holds back a reader's own", async () => {
    // A machine whose chunk reads wait until the test answers them.
    const answers: Array<() => void> = [];
    const machine = {
      readChunk: vi.fn(
        (input: { offset: number; attachmentId: string }) =>
          new Promise<{ offset: number; totalBytes: number; dataBase64: string }>((resolve) =>
            answers.push(() =>
              resolve({ offset: input.offset, totalBytes: 3, dataBase64: btoa("abc") }),
            ),
          ),
      ),
    };
    const started = () => machine.readChunk.mock.calls.map(([input]) => input.attachmentId);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 0));
    const row = (attachmentId: string) =>
      acquireAttachmentFile({
        reference: reference("env-a", attachmentId),
        currentTransport: () => machine,
        rowRead: true,
      });

    // A thread of six images mounts: three read, three wait (before: all six at once).
    const rows = ["a", "b", "c", "d", "e", "f"].map(row);
    await settle();
    expect(ATTACHMENT_ROW_READS_AT_ONCE).toBe(3);
    expect(started()).toEqual(["a", "b", "c"]);

    // A waiting row scrolled away never reads.
    rows[3]!.release();
    // The reader opens one that waits: it goes at once.
    const opened = acquireAttachmentFile({
      reference: reference("env-a", "f"),
      currentTransport: () => machine,
    });
    await settle();
    expect(started()).toEqual(["a", "b", "c", "f"]);

    // One finishes: the next waiting row takes its slot.
    answers.shift()!();
    await rows[0]!.promise;
    await settle();
    expect(started()).toEqual(["a", "b", "c", "f", "e"]);
    for (const answer of answers.splice(0)) answer();
    await Promise.all([rows[1]!.promise, rows[2]!.promise, rows[4]!.promise, opened.promise]);
    expect(machine.readChunk).toHaveBeenCalledTimes(5);
  });
});
