/**
 * The `thread-attachments` export artifact ("Continue on another computer",
 * docs/thread-forks.md#continue-on-another-computer): a gzipped tar of the files of a thread's
 * attachments, named as this node stores them (`attachmentRelativePath`), for the target to store
 * under ids of its own. Only attachments of the thread itself (a message's or a queued
 * follow-up's) are packed; any other id refuses the export, so the archive never reads beyond the
 * thread the caller named. A file missing here is left out and listed as skipped.
 *
 * @module exportThreadAttachments
 */
import * as fsp from "node:fs/promises";
import nodePath from "node:path";

import type { ChatAttachment } from "@ryco/contracts";
import type { ProjectExportSkippedArtifact } from "@ryco/contracts/project-copy";
import { Effect } from "effect";

import { attachmentRelativePath, isPersistableChatAttachment } from "../attachmentStore.ts";
import { type BuiltArtifact, projectCopyError, projectCopyIo } from "./exportGit.ts";

/** The `skipped` reason of an attachment whose file is not on this node. */
export const THREAD_ATTACHMENT_MISSING_REASON_PREFIX = "missing attachment: ";

/** What of a thread names its attachments. */
export interface ThreadAttachmentHolders {
  readonly messages: ReadonlyArray<{
    readonly attachments?: ReadonlyArray<ChatAttachment> | undefined;
  }>;
  readonly followUpQueue?:
    | { readonly entries: ReadonlyArray<{ readonly attachments: ReadonlyArray<ChatAttachment> }> }
    | undefined;
}

/** Every stored attachment of the thread, by id: its messages' and its queued follow-ups'. */
export function threadAttachmentsById(
  thread: ThreadAttachmentHolders,
): ReadonlyMap<string, ChatAttachment> {
  const byId = new Map<string, ChatAttachment>();
  const add = (attachments: ReadonlyArray<ChatAttachment> | undefined) => {
    for (const attachment of attachments ?? []) {
      if (isPersistableChatAttachment(attachment)) byId.set(attachment.id, attachment);
    }
  };
  for (const message of thread.messages) add(message.attachments);
  for (const entry of thread.followUpQueue?.entries ?? []) add(entry.attachments);
  return byId;
}

export const buildThreadAttachmentsArchive = (input: {
  readonly attachmentsDir: string;
  readonly thread: ThreadAttachmentHolders;
  readonly attachmentIds: ReadonlyArray<string>;
  readonly file: string;
}) =>
  Effect.gen(function* () {
    const byId = threadAttachmentsById(input.thread);
    const entries: string[] = [];
    const skipped: ProjectExportSkippedArtifact[] = [];
    for (const attachmentId of new Set(input.attachmentIds)) {
      const attachment = byId.get(attachmentId);
      const relative = attachment === undefined ? null : attachmentRelativePath(attachment);
      if (relative === null || relative.includes("/") || relative.includes("\\")) {
        return yield* projectCopyError(
          "invalid",
          `Not an attachment of this thread: ${attachmentId.slice(0, 128)}`,
        );
      }
      const stat = yield* Effect.promise(() =>
        fsp.lstat(nodePath.join(input.attachmentsDir, relative)).catch(() => null),
      );
      if (stat === null || !stat.isFile()) {
        skipped.push({
          kind: "thread-attachments",
          reason: `${THREAD_ATTACHMENT_MISSING_REASON_PREFIX}${attachmentId}`,
        });
        continue;
      }
      entries.push(relative);
    }
    if (entries.length === 0) return { built: false, skipped } satisfies BuiltArtifact;
    yield* projectCopyIo("Packing the attachments", async () => {
      const tar = await import("tar");
      await tar.create(
        {
          gzip: true,
          file: input.file,
          cwd: input.attachmentsDir,
          portable: true,
          noDirRecurse: true,
          follow: false,
          strict: true,
        },
        entries,
      );
    });
    return { built: true, skipped } satisfies BuiltArtifact;
  });
