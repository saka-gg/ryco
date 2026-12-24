import {
  loadReturnedSentMessage,
  type ReturnableSentAttachment,
  type ReturnedSentMessage,
} from "@ryco/client-runtime/state/composer";
import { readAttachmentBytesFromTransport } from "@ryco/client-runtime/rpc";
import type { CheckpointRevertMode } from "@ryco/client-runtime/state/session";
import type { ChatMessage } from "@ryco/client-runtime/state/threads";
import {
  createReturnedSentMessages,
  editFromHereChoice,
  runEditFromHere as runSharedEditFromHere,
  type EditFromHereResult,
} from "@ryco/mobile-core/features/thread/model/checkpointReverts";

import type { DraftComposerAttachment } from "../../lib/composerFiles";
import { newCommandId } from "../../lib/ids";
import { uuidv4 } from "../../lib/uuid";
import { encodeBytesBase64 } from "../../lib/base64";
import { askCheckpointRevertChoice } from "./undoFileChanges";

// "Edit from here" on this app, over the phone core's flow (`checkpointReverts`): its dialog, and
// the sent message's attachments turned back into composer drafts.

/** Asks how far the revert goes; resolves null when cancelled. */
export const chooseCheckpointRevertMode = (
  input: Parameters<typeof editFromHereChoice>[0],
): Promise<CheckpointRevertMode | null> => askCheckpointRevertChoice(editFromHereChoice(input));

/** What one sent message returns to the composer with on mobile. */
export type ReturnedSentMessageDrafts = ReturnedSentMessage<DraftComposerAttachment>;

/** Keeps a returned file in the app cache, where picked files live too, until it uploads. */
async function writeReturnedFile(name: string, bytes: Uint8Array): Promise<string> {
  const { Directory, File, Paths } = await import("expo-file-system");
  const directory = new Directory(Paths.cache, "edit-from-here", uuidv4());
  directory.create({ intermediates: true, idempotent: true });
  const file = new File(directory, name);
  file.write(bytes);
  return file.uri;
}

export function loadSentMessageDrafts(input: {
  readonly message: Pick<ChatMessage, "text" | "attachments">;
  /** What the composer holds now; the returned attachments must fit next to it. */
  readonly composerAttachments: ReadonlyArray<{ readonly sizeBytes: number }>;
  /** The node streams file uploads; without it this app cannot attach files. */
  readonly fileUploadsSupported: boolean;
  readonly readBytes: (attachment: ReturnableSentAttachment) => Promise<Uint8Array>;
  readonly writeFile?: (name: string, bytes: Uint8Array) => Promise<string>;
}): Promise<ReturnedSentMessageDrafts> {
  const writeFile = input.writeFile ?? writeReturnedFile;
  return loadReturnedSentMessage<DraftComposerAttachment>({
    message: input.message,
    composerAttachments: input.composerAttachments,
    refuse: (attachments) =>
      !input.fileUploadsSupported && attachments.some((attachment) => attachment.type === "file")
        ? "This app can't attach this message's files on this machine."
        : null,
    load: async (attachment) => {
      const bytes = await input.readBytes(attachment);
      if (attachment.type === "image") {
        const dataUrl = `data:${attachment.mimeType};base64,${encodeBytesBase64(bytes)}`;
        return {
          type: "image",
          id: uuidv4(),
          name: attachment.name,
          mimeType: attachment.mimeType,
          sizeBytes: bytes.length,
          dataUrl,
          previewUri: dataUrl,
        };
      }
      return {
        type: "file",
        id: uuidv4(),
        name: attachment.name,
        mimeType: attachment.mimeType,
        sizeBytes: bytes.length,
        readUri: await writeFile(attachment.name, bytes),
      };
    },
  });
}

const returnedSentMessages = createReturnedSentMessages<DraftComposerAttachment>();

export const {
  hold: holdReturnedSentMessage,
  take: takeReturnedSentMessages,
  subscribe: subscribeReturnedSentMessages,
} = returnedSentMessages;

/**
 * The whole flow, outside the screen (a component with `try` cannot be
 * compiled): refuse early, ask, load the attachments, send the revert, wait for
 * the node's verdict, and hold the message for the composer.
 */
export async function runEditFromHere({
  message,
  composerAttachments,
  fileUploadsSupported,
  ...input
}: Omit<
  Parameters<typeof runSharedEditFromHere<DraftComposerAttachment>>[0],
  "choose" | "newCommandId" | "prepare" | "returned"
> & {
  readonly message: ChatMessage;
  readonly composerAttachments: ReadonlyArray<{ readonly sizeBytes: number }>;
  readonly fileUploadsSupported: boolean;
}): Promise<EditFromHereResult> {
  return runSharedEditFromHere<DraftComposerAttachment>({
    ...input,
    choose: askCheckpointRevertChoice,
    newCommandId,
    returned: returnedSentMessages,
    prepare: () =>
      loadSentMessageDrafts({
        message,
        composerAttachments,
        fileUploadsSupported,
        readBytes: (attachment) =>
          readAttachmentBytesFromTransport({
            reference: {
              threadId: input.threadId,
              messageId: message.id,
              attachmentId: attachment.id,
            },
            sizeBytes: attachment.sizeBytes,
            currentTransport: () => input.api?.attachments,
          }),
      }),
  });
}
