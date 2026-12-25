import {
  buildChatAttachmentUploadUrl,
  createChatFileUploadEngine,
  isFileUploadTokenUsable,
  resolveFileUploadMaxBytes,
  watchDirectChatFileUploadReadiness,
  type ChatFileUploadTransport,
} from "@ryco/client-runtime/state/composer";
import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";

import type { PhoneConnectionRegistry } from "../../connection/environmentActions.ts";
import type { AttachmentFilesService } from "./attachmentFiles.ts";
import {
  isDraftComposerFileAttachment,
  type DraftComposerAttachment,
} from "./model/draftAttachments.ts";

/** What the node says about the file it took (`{ name, mimeType, sizeBytes }`). */
function confirmedUpload(body: string): { name?: string; mimeType?: string; sizeBytes?: number } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body || "{}");
  } catch {
    return {};
  }
  const { name, mimeType, sizeBytes } = (parsed ?? {}) as Record<string, unknown>;
  return {
    ...(typeof name === "string" ? { name } : {}),
    ...(typeof mimeType === "string" ? { mimeType } : {}),
    ...(typeof sizeBytes === "number" ? { sizeBytes } : {}),
  };
}

/**
 * The shared upload queue over files the host holds. The engine decides when a file uploads,
 * waits, retries or needs attaching again; the host only sends the bytes it is told to.
 */
export function createUploads({
  registry: { catalog, driver },
  files,
}: {
  readonly registry: PhoneConnectionRegistry;
  readonly files: AttachmentFilesService;
}) {
  /** Sends one picked file, named by its reference, to the machine that handed out the token. */
  const transferBytes: ChatFileUploadTransport<string>["transferBytes"] = async ({
    environmentId,
    uploadToken,
    bytes: reference,
    ...transfer
  }) => {
    const record = catalog.get(environmentId);
    if (!record) throw new Error("The environment is not connected.");
    const bearerToken = await catalog.readBearerToken(environmentId);
    const response = await files.upload({
      reference,
      url: buildChatAttachmentUploadUrl({ httpBaseUrl: record.httpBaseUrl, uploadToken }),
      headers: {
        "Content-Type": "application/octet-stream",
        ...(bearerToken ? { Authorization: `Bearer ${bearerToken}` } : {}),
      },
      ...transfer,
    });
    if (response.status < 200 || response.status >= 300) {
      throw new Error(`The upload was rejected (${response.status}).`);
    }
    return confirmedUpload(response.body);
  };
  const engine = createChatFileUploadEngine<string>(
    {
      createFileUploadUrl: async ({ environmentId, signal, ...input }) => {
        const client = driver.supervisor.read(environmentId)?.client;
        if (!client) throw new Error("The environment is not connected.");
        if (signal?.aborted) throw new Error("The upload was cancelled.");
        return client.chatAttachments.createFileUpload(input);
      },
      transferBytes,
    },
    {
      watchReadiness: (environmentId, onChange) =>
        watchDirectChatFileUploadReadiness({
          environmentId,
          onChange,
          readConnection: () => driver.supervisor.read(environmentId),
          canUpload: () =>
            catalog.get(environmentId) !== null &&
            catalog.getRuntime(environmentId).authState === "authenticated",
          subscribe: (listener) => {
            const stops = [
              driver.supervisor.subscribe(listener),
              catalog.runtimeStore.subscribe(listener),
              catalog.registryStore.subscribe(listener),
            ];
            return () => {
              for (const stop of stops) stop();
            };
          },
        }),
    },
  );

  return {
    engine,
    transferBytes,
    /** The largest file the machine takes, or null while it takes images only. */
    maxBytes: (environmentId: EnvironmentId): number | null =>
      catalog.get(environmentId)
        ? resolveFileUploadMaxBytes(catalog.getRuntime(environmentId).descriptor?.capabilities)
        : null,
    /** The attachments left the composer: their records, and an upload still running, end. */
    release: (attachments: ReadonlyArray<DraftComposerAttachment>): void => {
      for (const attachment of attachments) engine.release(attachment.id);
    },
    /** Uploads a draft's file, or takes up the upload a stored draft remembers. */
    add: (
      { environmentId, threadId }: ScopedThreadRef,
      attachment: DraftComposerAttachment,
    ): void => {
      if (!isDraftComposerFileAttachment(attachment)) return;
      const { id, name, mimeType, sizeBytes, readUri, uploadToken, expiresAt } = attachment;
      const request = { attachmentId: id, threadId, environmentId, name, mimeType, sizeBytes };
      const uploaded = uploadToken !== undefined && expiresAt !== undefined;
      if (uploaded && (!readUri || isFileUploadTokenUsable(expiresAt, Date.now()))) {
        engine.seedUploaded({ ...request, uploadToken, expiresAt });
      } else if (readUri) {
        engine.enqueue({ ...request, readBytes: () => readUri });
      }
    },
  };
}

export type Uploads = ReturnType<typeof createUploads>;
