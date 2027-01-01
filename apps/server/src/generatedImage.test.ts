import * as fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  EventId,
  PROVIDER_SEND_TURN_MAX_IMAGE_BYTES,
  ProviderDriverKind,
  type ProviderEvent,
  ThreadId,
} from "@ryco/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { resolveAttachmentPath } from "./attachmentStore.ts";
import {
  generatedImageAttachment,
  generatedImageName,
  persistGeneratedImage,
} from "./generatedImage.ts";
import {
  storeCodexGeneratedImage,
  withoutGeneratedImageBytes,
} from "./provider/Layers/codexGeneratedImage.ts";

/** A 1x1 PNG. */
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const roots: string[] = [];
afterEach(async () => {
  for (const root of roots.splice(0)) await fs.rm(root, { recursive: true, force: true });
});
async function makeAttachmentsDir() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "ryco-generated-image-"));
  roots.push(root);
  return path.join(root, "attachments");
}

const generation = (item: Record<string, unknown>, method = "item/completed"): ProviderEvent => ({
  id: EventId.make("evt-image"),
  kind: "notification",
  provider: ProviderDriverKind.make("codex"),
  threadId: ThreadId.make("thread-1"),
  createdAt: "2026-12-31T00:00:00.000Z",
  method,
  payload: { turnId: "turn-1", item: { type: "imageGeneration", id: "ig_1", ...item } },
});

describe("generatedImageName", () => {
  it.each([
    ["A red fox.", "image/png", "A red fox.png"],
    [undefined, "image/png", "Image.png"],
    [" ../../etc/pass\nwd?* ", "image/webp", "etc pass wd.webp"],
    ["///", "image/jpeg", "Image.jpg"],
  ])("names %j", (prompt, mimeType, name) => {
    expect(generatedImageName(prompt, mimeType)).toBe(name);
  });

  it("ends a long prompt at a word, and cuts a single long one", () => {
    const long = generatedImageName(
      "A watercolor painting of a lighthouse on a cliff at dusk with gulls",
      "image/png",
    );
    expect(long).toBe("A watercolor painting of a lighthouse on a cliff at dusk.png");
    expect(generatedImageName("x".repeat(500), "image/png")).toBe(`${"x".repeat(60)}.png`);
  });
});

describe("persistGeneratedImage", () => {
  const input = { threadId: "thread-1", itemId: "ig_1", prompt: "A red fox" };

  it("stores an image once, with its size and name", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const first = await persistGeneratedImage({ ...input, attachmentsDir, base64: PNG });
    expect(first).toEqual({
      attachmentId: expect.stringMatching(/^thread-1-/),
      name: "A red fox.png",
      mimeType: "image/png",
      sizeBytes: Buffer.from(PNG, "base64").byteLength,
      width: 1,
      height: 1,
    });
    expect(await persistGeneratedImage({ ...input, attachmentsDir, base64: PNG })).toEqual(first);
    const attachment = generatedImageAttachment("thread-1", first!)!;
    expect(attachment).toMatchObject({ type: "image", id: first!.attachmentId, width: 1 });
    const stored = resolveAttachmentPath({ attachmentsDir, attachment })!;
    expect((await fs.readFile(stored)).toString("base64")).toBe(PNG);
    // Another thread cannot show it.
    expect(generatedImageAttachment("thread-2", first!)).toBeUndefined();
  });

  it("stores nothing that is not an inline raster image within the limit", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const svg = Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'/>").toString("base64");
    const big = Buffer.concat([
      Buffer.from(PNG, "base64"),
      Buffer.alloc(PROVIDER_SEND_TURN_MAX_IMAGE_BYTES),
    ]).toString("base64");
    for (const base64 of ["", "not base64!", svg, big]) {
      expect(await persistGeneratedImage({ ...input, attachmentsDir, base64 })).toBeNull();
    }
  });
});

describe("Codex image generation items", () => {
  it("takes the bytes out of the event and leaves other events alone", () => {
    const event = generation({ result: PNG, revisedPrompt: "A red fox" });
    const stripped = withoutGeneratedImageBytes(event);
    expect(JSON.stringify(stripped)).not.toContain(PNG);
    expect(stripped.payload).toEqual({
      turnId: "turn-1",
      item: { type: "imageGeneration", id: "ig_1", result: "", revisedPrompt: "A red fox" },
    });
    expect(withoutGeneratedImageBytes(stripped)).toBe(stripped);
    const other = { ...event, payload: { item: { type: "commandExecution", result: PNG } } };
    expect(withoutGeneratedImageBytes(other)).toBe(other);
  });

  it("stores a completed item's image only, and goes on without a bad one", async () => {
    const attachmentsDir = await makeAttachmentsDir();
    const store = (event: ProviderEvent, directory = attachmentsDir) =>
      Effect.runPromise(storeCodexGeneratedImage(event, directory));
    expect(await store(generation({ result: PNG }))).toMatchObject({ name: "Image.png" });
    expect(await store(generation({ result: PNG }, "item/started"))).toBeUndefined();
    expect(await store(generation({ result: "" }))).toBeUndefined();
    expect(await store(generation({ result: "AAAA" }))).toBeUndefined();
    // A directory that cannot exist: storing fails, the event does not.
    expect(await store(generation({ result: PNG }), "/dev/null/attachments")).toBeUndefined();
  });
});
