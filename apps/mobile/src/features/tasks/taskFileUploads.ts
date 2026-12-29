import type { EnvironmentId, LocalTaskFile } from "@ryco/contracts";
import {
  createTaskFileUploads,
  type PendingTaskFile,
  type PickedTaskFile,
} from "@ryco/mobile-core/features/tasks/fileUploads";
import { englishTaskTexts } from "@ryco/mobile-core/features/tasks/texts";
import { Alert } from "react-native";
import { useStore } from "zustand";
import { useShallow } from "zustand/react/shallow";

import { readComposerFileBytes, type PickComposerAttachmentsResult } from "../../lib/composerFiles";
import { uuidv4 } from "../../lib/uuid";
import { mobileChatFileUploadTransport } from "../../platform/attachmentUpload";
import { taskRuntime } from "./tasksRuntime";

/** Files on their way to a task (`createTaskFileUploads`), read as the composer's picker gives them. */
export const taskFileUploads = createTaskFileUploads({
  runtime: taskRuntime,
  newId: uuidv4,
  texts: englishTaskTexts,
  reportFailure: (title, message) => Alert.alert(title, message),
});

export const { dismissPendingTaskFile } = taskFileUploads;

const NO_FILES: ReadonlyArray<PendingTaskFile> = [];

export function usePendingTaskFiles(taskId: string): ReadonlyArray<PendingTaskFile> {
  return useStore(
    taskFileUploads.pendingFiles,
    useShallow((state) => state.byTask[taskId] ?? NO_FILES),
  );
}

function base64Bytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(",");
  const binary = atob(comma === -1 ? dataUrl : dataUrl.slice(comma + 1));
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

const transferOf =
  (readBytes: () => Uint8Array | Promise<Uint8Array>): PickedTaskFile["transfer"] =>
  async (input) =>
    mobileChatFileUploadTransport.transferBytes({ ...input, bytes: await readBytes() });

/**
 * Adds what the composer's picker returned to the task. `streamingMaxBytes`
 * is the machine's upload limit when it takes streamed uploads, else null.
 */
export function addPickedTaskFiles(input: {
  readonly environmentId: EnvironmentId;
  readonly taskId: string;
  readonly picked: Pick<PickComposerAttachmentsResult, "images" | "files">;
  readonly stored: ReadonlyArray<LocalTaskFile>;
  readonly streamingMaxBytes: number | null;
}): void {
  taskFileUploads.addPickedTaskFiles({
    ...input,
    picked: [
      ...input.picked.images.map((image) => ({
        name: image.name,
        type: image.mimeType,
        size: image.sizeBytes,
        readDataUrl: () => image.dataUrl,
        transfer: transferOf(() => base64Bytes(image.dataUrl)),
      })),
      ...input.picked.files.map((file) => ({
        name: file.name,
        type: file.mimeType,
        size: file.sizeBytes,
        readDataUrl: null,
        transfer: transferOf(() => readComposerFileBytes(file.readUri)),
      })),
    ],
  });
}
