import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";

import type { ChatAttachment } from "@ryco/contracts";
import { Effect } from "effect";
import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  buildThreadAttachmentsArchive,
  type ThreadAttachmentHolders,
} from "./exportThreadAttachments.ts";

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

const IMAGE = "thread-a-1a2b3c4d-5e6f-4a7b-8c9d-0e1f2a3b4c5d";
const LOG = "thread-a-2b3c4d5e-6f7a-4b8c-9d0e-1f2a3b4c5d6e-txt";
const GONE = "thread-a-3c4d5e6f-7a8b-4c9d-8e1f-2a3b4c5d6e7f";

const image = (id: string): ChatAttachment => ({
  type: "image",
  id,
  name: "screen.png",
  mimeType: "image/png",
  sizeBytes: 3,
});

const thread: ThreadAttachmentHolders = {
  messages: [{ attachments: [image(IMAGE), image(GONE)] }],
  followUpQueue: {
    entries: [
      {
        attachments: [
          { type: "file", id: LOG, name: "build.txt", mimeType: "text/plain", sizeBytes: 3 },
        ],
      },
    ],
  },
};

async function store() {
  const root = await mkdtemp(path.join(tmpdir(), "ryco-thread-attachments-"));
  roots.push(root);
  const attachmentsDir = path.join(root, "attachments");
  await mkdir(attachmentsDir);
  await writeFile(path.join(attachmentsDir, `${IMAGE}.png`), "png");
  await writeFile(path.join(attachmentsDir, LOG), "log");
  await writeFile(path.join(attachmentsDir, "other-thread-file.png"), "not ours");
  return { root, attachmentsDir };
}

describe("buildThreadAttachmentsArchive", () => {
  it("packs the thread's own files, and lists the ones missing here as skipped", async () => {
    const { root, attachmentsDir } = await store();
    const file = path.join(root, "out.tar.gz");
    const built = await Effect.runPromise(
      buildThreadAttachmentsArchive({
        attachmentsDir,
        thread,
        attachmentIds: [IMAGE, LOG, GONE],
        file,
      }),
    );
    expect(built).toEqual({
      built: true,
      skipped: [{ kind: "thread-attachments", reason: `missing attachment: ${GONE}` }],
    });
    const unpacked = path.join(root, "unpacked");
    await mkdir(unpacked);
    const tar = await import("tar");
    await tar.extract({ file, cwd: unpacked });
    expect((await readdir(unpacked)).toSorted()).toEqual([`${IMAGE}.png`, LOG].toSorted());
  });

  it("refuses an id that is not an attachment of the thread", async () => {
    const { root, attachmentsDir } = await store();
    const refused = await Effect.runPromise(
      Effect.flip(
        buildThreadAttachmentsArchive({
          attachmentsDir,
          thread,
          attachmentIds: ["other-thread-file"],
          file: path.join(root, "out.tar.gz"),
        }),
      ),
    );
    expect(String(refused.message)).toContain("Not an attachment of this thread");
  });
});
