/**
 * The attachments of a moved thread ("Continue on another computer",
 * docs/thread-forks.md#continue-on-another-computer), on the target node.
 *
 * The carried conversation names each attachment with its id on the source; the moved thread
 * stores it under an id of its own (`carriedAttachmentCopy`, the same derivation a local fork
 * uses). The bytes arrive as the move's `thread-attachments` archive, which is unpacked into a
 * private folder and published file by file without overwriting (`cloneAttachmentFile`), so a
 * retry that finds a file already in place counts it as done. An attachment the archive lacks
 * (its file was missing on the source too) is published as the source had it.
 *
 * @module carriedAttachments
 */
import * as fsp from "node:fs/promises";
import os from "node:os";
import nodePath from "node:path";

import type { ChatAttachment, ThreadId } from "@ryco/contracts";
import type { CarriedThreadAttachment } from "@ryco/contracts/thread-fork-carried";
import { Data, Effect } from "effect";

import {
  cloneAttachmentFile,
  deleteThreadAttachmentFiles,
  inheritedAttachmentId,
  resolveAttachmentPath,
} from "../attachmentStore.ts";
import { extractFolderArchive } from "../projectCopy/importFolder.ts";

export class CarriedAttachmentsError extends Data.TaggedError("CarriedAttachmentsError")<{
  readonly message: string;
}> {}

/** The moved thread's copy of a carried attachment: only its id changes. Null: no valid id. */
export function carriedAttachmentCopy(
  attachment: CarriedThreadAttachment,
  forkThreadId: ThreadId,
): ChatAttachment | null {
  const id = inheritedAttachmentId({ forkThreadId, sourceAttachmentId: attachment.id });
  return id === null ? null : { ...attachment, id };
}

/** The file an unpacked archive holds for an attachment: named by its source id. */
async function unpackedFileOf(
  directory: string,
  names: ReadonlySet<string>,
  attachmentId: string,
): Promise<string | null> {
  if (names.has(attachmentId)) return nodePath.join(directory, attachmentId);
  for (const name of names) {
    if (name.startsWith(`${attachmentId}.`)) return nodePath.join(directory, name);
  }
  return null;
}

/**
 * Publishes the carried attachments' files under the moved thread's ids. Returns the ids it
 * published (already present ones included), for the caller to remove if the move fails.
 */
export const publishCarriedAttachments = (input: {
  readonly attachmentsDir: string;
  readonly forkThreadId: ThreadId;
  readonly archivePath: string | null;
  readonly attachments: ReadonlyArray<CarriedThreadAttachment>;
}) =>
  Effect.gen(function* () {
    if (input.archivePath === null || input.attachments.length === 0) return [];
    const directory = yield* Effect.tryPromise({
      try: () => fsp.mkdtemp(nodePath.join(os.tmpdir(), "ryco-carried-attachments-")),
      catch: () => new CarriedAttachmentsError({ message: "No room to unpack the attachments." }),
    });
    return yield* Effect.gen(function* () {
      yield* extractFolderArchive({ archivePath: input.archivePath!, directory }).pipe(
        Effect.mapError((error) => new CarriedAttachmentsError({ message: error.message })),
      );
      const names = new Set(
        yield* Effect.promise(() => fsp.readdir(directory).catch(() => [] as string[])),
      );
      const published: string[] = [];
      for (const attachment of input.attachments) {
        const copy = carriedAttachmentCopy(attachment, input.forkThreadId);
        const destination =
          copy === null
            ? null
            : resolveAttachmentPath({ attachmentsDir: input.attachmentsDir, attachment: copy });
        if (copy === null || destination === null || copy.id === undefined) {
          return yield* new CarriedAttachmentsError({
            message: `The attachment '${attachment.name}' has an id this machine can't store.`,
          });
        }
        const source = yield* Effect.promise(() => unpackedFileOf(directory, names, attachment.id));
        if (source === null) continue;
        yield* Effect.tryPromise({
          try: () =>
            cloneAttachmentFile({
              source,
              destination,
              attachmentsDir: input.attachmentsDir,
              sizeBytes: attachment.sizeBytes,
              name: attachment.name,
            }),
          catch: (cause) =>
            new CarriedAttachmentsError({
              message:
                cause instanceof Error
                  ? cause.message
                  : `'${attachment.name}' could not be stored.`,
            }),
        });
        published.push(copy.id);
      }
      return published;
    }).pipe(
      Effect.ensuring(
        Effect.promise(() => fsp.rm(directory, { recursive: true, force: true }).catch(() => {})),
      ),
    );
  });

/** Removes published copies again (a move refused after they were stored). */
export const removeCarriedAttachments = (input: {
  readonly attachmentsDir: string;
  readonly forkThreadId: ThreadId;
  readonly attachmentIds: ReadonlyArray<string>;
}) =>
  input.attachmentIds.length === 0
    ? Effect.void
    : Effect.tryPromise(() =>
        deleteThreadAttachmentFiles({
          attachmentsDir: input.attachmentsDir,
          threadId: input.forkThreadId,
          attachmentIds: input.attachmentIds,
        }),
      ).pipe(Effect.ignoreCause({ log: true }));
