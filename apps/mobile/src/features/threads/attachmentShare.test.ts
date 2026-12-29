import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

// Sharing an attachment, with the file system and both platforms' share sheets faked. What it
// proves: each platform's sheet gets a field it carries (React Native's Android sheet ignores
// `url`), naming a file that exists with the attachment's name and bytes; a dismissed sheet is
// quiet; and a failed read and a sheet that would not open are each told to the reader.

const hoisted = vi.hoisted(() => {
  const files = new Map<string, Uint8Array>();
  const received: Array<{ sheet: string; name: string; text: string }> = [];
  /** What the receiving app gets: the bytes at the file it was handed. */
  const receive = (sheet: string, uri: string | undefined) => {
    const bytes = uri === undefined ? undefined : files.get(uri);
    if (uri === undefined || bytes === undefined) throw new Error(`no file at ${uri}`);
    received.push({
      sheet,
      name: uri.slice(uri.lastIndexOf("/") + 1),
      text: new TextDecoder().decode(bytes),
    });
  };
  return {
    files,
    received,
    platform: { OS: "ios" },
    alert: vi.fn(),
    connected: true,
    reactNativeShare: vi.fn(async (content: { url?: string }) => {
      receive("react-native", content.url);
      return { action: "sharedAction" };
    }),
    expoShare: vi.fn(async (uri: string) => {
      if (!uri.startsWith("file://")) throw new Error("Only local file URLs are supported");
      receive("expo-sharing", uri);
    }),
  };
});

vi.mock("react-native", () => ({
  Alert: { alert: hoisted.alert },
  Platform: hoisted.platform,
  Share: { share: hoisted.reactNativeShare },
}));
vi.mock("expo-sharing", () => ({ shareAsync: hoisted.expoShare }));
vi.mock("expo-file-system", () => {
  const { files } = hoisted;
  class Entry {
    readonly uri: string;
    constructor(...parts: Array<string | { uri: string }>) {
      this.uri = parts.map((part) => (typeof part === "string" ? part : part.uri)).join("/");
    }
  }
  class Directory extends Entry {
    get exists() {
      return [...files.keys()].some((uri) => uri.startsWith(`${this.uri}/`));
    }
    create() {}
    delete() {
      for (const uri of files.keys()) if (uri.startsWith(`${this.uri}/`)) files.delete(uri);
    }
  }
  class File extends Entry {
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
vi.mock("../../connection/environmentApi", () => {
  // One transport for the whole connection: a read stops when it changes.
  const api = {
    attachments: {
      readChunk: async (input: { offset: number }) => ({
        offset: input.offset,
        totalBytes: 3,
        dataBase64: btoa("abc"),
      }),
    },
  };
  return { readEnvironmentApi: () => (hoisted.connected ? api : undefined) };
});

import type { EnvironmentId, MessageId, ThreadId } from "@ryco/contracts";

import { resetAttachmentFilesForTests } from "./attachmentFiles";
import { shareAttachment, shareGalleryImage } from "./attachmentShare";

const reference = {
  environmentId: "env-a" as EnvironmentId,
  threadId: "thread-1" as ThreadId,
  messageId: "message-1" as MessageId,
  attachmentId: "att-1",
  name: "report.pdf",
  sizeBytes: 3,
};
const image = (uri?: string) => ({
  id: "att-1",
  name: "shot.png",
  reference: { ...reference, name: "shot.png" },
  uri,
  aspectRatio: null,
});

beforeEach(() => {
  hoisted.files.clear();
  hoisted.received.length = 0;
  hoisted.connected = true;
  hoisted.alert.mockClear();
  hoisted.reactNativeShare.mockClear();
  hoisted.expoShare.mockClear();
  resetAttachmentFilesForTests();
});

describe.each([
  { os: "ios", sheet: "react-native", open: hoisted.reactNativeShare },
  { os: "android", sheet: "expo-sharing", open: hoisted.expoShare },
])("sharing on $os", ({ os, sheet, open }) => {
  beforeEach(() => {
    hoisted.platform.OS = os;
  });

  it("hands over the attachment's own file", async () => {
    await shareAttachment(reference);
    await shareGalleryImage({ ...image(), reference: { ...image().reference, attachmentId: "b" } });
    expect(hoisted.received).toEqual([
      { sheet, name: "report.pdf", text: "abc" },
      { sheet, name: "shot.png", text: "abc" },
    ]);
    expect(hoisted.alert).not.toHaveBeenCalled();
  });

  it("hands over the local copy of an image still being sent without a read", async () => {
    hoisted.connected = false;
    hoisted.files.set("file:///picked/shot.png", new TextEncoder().encode("local"));
    await shareGalleryImage(image("file:///picked/shot.png"));
    expect(hoisted.received).toEqual([{ sheet, name: "shot.png", text: "local" }]);
  });

  it("says when the file cannot be read, and opens no sheet", async () => {
    hoisted.connected = false;
    await shareAttachment(reference);
    expect(open).not.toHaveBeenCalled();
    expect(hoisted.alert.mock.calls).toEqual([
      ["Could not share the file", "Ryco could not load it from the machine."],
    ]);
  });

  it("says when the sheet cannot open", async () => {
    open.mockRejectedValueOnce(new Error("no sheet"));
    await shareGalleryImage(image());
    expect(hoisted.alert.mock.calls).toEqual([
      ["Could not share the image", "The share sheet could not be opened."],
    ]);
  });
});

it("says nothing about a dismissed sheet", async () => {
  hoisted.platform.OS = "ios";
  hoisted.reactNativeShare.mockResolvedValueOnce({ action: "dismissedAction" });
  await shareAttachment(reference);
  expect(hoisted.alert).not.toHaveBeenCalled();
});

it("gives Android a file for an image that is only a data URI", async () => {
  hoisted.platform.OS = "android";
  await shareGalleryImage(image(`data:image/png;base64,${btoa("first")}`));
  await shareGalleryImage(image(`data:image/png;base64,${btoa("next")}`));
  expect(hoisted.received).toEqual([
    { sheet: "expo-sharing", name: "shot.png", text: "first" },
    { sheet: "expo-sharing", name: "shot.png", text: "next" },
  ]);
  // The last copy stays for the app that took it, until the next share.
  expect(hoisted.files.size).toBe(1);
});
