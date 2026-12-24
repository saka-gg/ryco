import {
  recordWsConnectionAttempt,
  recordWsConnectionOpened,
  resetWsConnectionStateForTests,
} from "@ryco/client-runtime/rpc";
import { EnvironmentId, ThreadId } from "@ryco/contracts/base-schemas";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { eventually } from "../../../test/support/eventually.ts";
import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import type { AttachmentFilesService } from "./attachmentFiles.ts";
import { createUploads } from "./uploads.ts";

const environmentId = EnvironmentId.make("environment-1");
const ref = { environmentId, threadId: ThreadId.make("thread-1") };
const FILE = {
  type: "file" as const,
  id: "file-1",
  name: "log.txt",
  mimeType: "text/plain",
  sizeBytes: 4,
  readUri: "picked/log.txt",
};

afterEach(resetWsConnectionStateForTests);

function setup(answer: { readonly status: number; readonly body: string }) {
  const createFileUpload = vi.fn(async () => ({
    uploadToken: "token-1",
    expiresAt: "2999-01-01T00:00:00.000Z",
  }));
  const upload = vi.fn(async (input: Parameters<AttachmentFilesService["upload"]>[0]) => {
    input.onProgress?.(0.5);
    return answer;
  });
  const about = { connectionLabel: "node", environmentId };
  recordWsConnectionAttempt("ws://node.test", about);
  recordWsConnectionOpened(about);
  const generation = {};
  const quiet = { subscribe: () => () => undefined };
  const registry = {
    catalog: {
      get: () => ({ httpBaseUrl: "http://node.test/" }),
      getRuntime: () => ({ authState: "authenticated", descriptor: null }),
      readBearerToken: async () => "bearer-1",
      runtimeStore: quiet,
      registryStore: quiet,
    },
    driver: {
      supervisor: {
        ...quiet,
        read: () => ({
          knownEnvironment: { source: "manual" },
          client: { chatAttachments: { createFileUpload } },
          shellSnapshotReadiness: { ...quiet, read: () => generation },
        }),
      },
    },
  } as unknown as PhoneConnectionRegistry;
  const uploads = createUploads({
    registry,
    files: {
      save: async (name) => name,
      upload,
      readDataUrl: async () => "",
      keepOnly: async () => undefined,
    },
  });
  return { uploads, upload, createFileUpload };
}

describe("a picked file", () => {
  it("is sent by the host to where the core says, and never read by the core", async () => {
    const { uploads, upload } = setup({ status: 200, body: "{}" });
    uploads.add(ref, FILE);
    await eventually(() =>
      expect(uploads.engine.get("file-1")?.status).toMatchObject({
        kind: "uploaded",
        uploadToken: "token-1",
      }),
    );
    const [request] = upload.mock.calls[0]!;
    expect(request.reference).toBe("picked/log.txt");
    expect(request.url.startsWith("http://node.test/")).toBe(true);
    expect(request.headers).toMatchObject({ Authorization: "Bearer bearer-1" });
  });

  it("fails with the machine's refusal and uploads again on retry", async () => {
    const { uploads, upload } = setup({ status: 507, body: "" });
    uploads.add(ref, FILE);
    await eventually(() => expect(uploads.engine.get("file-1")?.status.kind).toBe("failed"));
    const before = upload.mock.calls.length;
    upload.mockResolvedValue({ status: 200, body: "{}" });
    uploads.engine.retry("file-1");
    await eventually(() => expect(uploads.engine.get("file-1")?.status.kind).toBe("uploaded"));
    expect(upload.mock.calls.length).toBeGreaterThan(before);
  });

  it("keeps the token of an upload an earlier run finished", () => {
    const { uploads, upload } = setup({ status: 200, body: "{}" });
    uploads.add(ref, {
      ...FILE,
      uploadToken: "token-0",
      expiresAt: "2999-01-01T00:00:00.000Z",
    });
    expect(uploads.engine.get("file-1")?.status).toMatchObject({ uploadToken: "token-0" });
    expect(upload).not.toHaveBeenCalled();
  });
});
