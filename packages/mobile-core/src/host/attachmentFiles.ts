import * as Schema from "effect/Schema";

import type { AttachmentFilesService } from "../features/composer/attachmentFiles.ts";
import type { HostServices } from "./services.ts";
import { HOST_SIGNALS } from "./signals.ts";

declare const btoa: (binary: string) => string;

/** In pieces: one call with every byte as an argument overflows the stack. */
function base64Of(bytes: Uint8Array): string {
  const PIECE = 0x80_00;
  let binary = "";
  for (let start = 0; start < bytes.length; start += PIECE) {
    binary += String.fromCharCode(...bytes.subarray(start, start + PIECE));
  }
  return btoa(binary);
}

/** `AttachmentFilesService` from the host's `attachments` service and its progress signal. */
export function createHostAttachmentFiles(
  host: HostServices["attachments"],
  newId: () => string,
): {
  readonly files: AttachmentFilesService;
  readonly reportProgress: (payload: unknown) => void;
} {
  const listeners = new Map<string, (progress: number) => void>();
  return {
    reportProgress: (payload) => {
      const { uploadId, progress } = Schema.decodeUnknownSync(HOST_SIGNALS["upload-progress"])(
        payload,
      );
      // Unknown: the upload ended or was cancelled meanwhile.
      listeners.get(uploadId)?.(progress);
    },
    files: {
      readDataUrl: async (reference) => {
        const { mimeType, base64 } = await host.read({ reference });
        return `data:${mimeType};base64,${base64}`;
      },
      save: async (name, bytes) => (await host.save({ name, base64: base64Of(bytes) })).reference,
      upload: async ({ signal, onProgress, ...request }) => {
        if (signal?.aborted) throw new Error("The upload was cancelled.");
        const uploadId = newId();
        const cancel = () => {
          listeners.delete(uploadId);
          void host.cancelUpload({ uploadId }).catch(() => {
            // It ended by itself.
          });
        };
        if (onProgress) listeners.set(uploadId, onProgress);
        signal?.addEventListener("abort", cancel);
        try {
          return await host.upload({ uploadId, ...request });
        } finally {
          signal?.removeEventListener("abort", cancel);
          listeners.delete(uploadId);
        }
      },
      keepOnly: async (references) => void (await host.keepOnly({ references })),
    },
  };
}
