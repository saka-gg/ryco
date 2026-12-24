import { describe, expect, it, vi } from "vite-plus/test";

import { createHostAttachmentFiles } from "./attachmentFiles.ts";

const UPLOAD = { reference: "a/b.txt", url: "http://node.test/upload", headers: { A: "b" } };

function setup() {
  let finish = (_: { status: number; body: string }) => {};
  const host = {
    read: vi.fn(async () => ({ mimeType: "image/png", base64: "AAAA" })),
    save: vi.fn(async (_: { name: string; base64: string }) => ({ reference: "a/saved" })),
    upload: vi.fn(
      (_: { uploadId: string }) =>
        new Promise<{ status: number; body: string }>((resolve) => (finish = resolve)),
    ),
    cancelUpload: vi.fn(async () => ({})),
    keepOnly: vi.fn(async () => ({})),
  };
  return {
    host,
    finish: (answer: { status: number; body: string }) => finish(answer),
    ...createHostAttachmentFiles(host, () => "upload-1"),
  };
}

describe("the host's attachment files", () => {
  it("reads as a data URL and saves bytes of any length", async () => {
    const { host, files } = setup();
    expect(await files.readDataUrl("a/b.png")).toBe("data:image/png;base64,AAAA");
    const bytes = new Uint8Array(100_000).map((_, index) => index % 256);
    expect(await files.save("b.bin", bytes)).toBe("a/saved");
    const { base64 } = host.save.mock.calls[0]![0];
    expect(Uint8Array.from(atob(base64), (char) => char.charCodeAt(0))).toEqual(bytes);
  });

  it("hands an upload's progress to its caller until it ends", async () => {
    const { finish, files, reportProgress } = setup();
    const onProgress = vi.fn();
    const upload = files.upload({ ...UPLOAD, onProgress });
    reportProgress({ uploadId: "upload-1", progress: 0.5 });
    reportProgress({ uploadId: "another", progress: 0.7 });
    finish({ status: 200, body: "{}" });
    expect(await upload).toEqual({ status: 200, body: "{}" });
    reportProgress({ uploadId: "upload-1", progress: 1 });
    expect(onProgress.mock.calls).toEqual([[0.5]]);
  });

  it("cancels by the upload's id, and starts nothing for a signal already aborted", async () => {
    const { host, files } = setup();
    const controller = new AbortController();
    void files.upload({ ...UPLOAD, signal: controller.signal });
    controller.abort();
    expect(host.cancelUpload).toHaveBeenCalledExactlyOnceWith({ uploadId: "upload-1" });
    await expect(files.upload({ ...UPLOAD, signal: controller.signal })).rejects.toThrow(
      "cancelled",
    );
    expect(host.upload).toHaveBeenCalledOnce();
  });
});
