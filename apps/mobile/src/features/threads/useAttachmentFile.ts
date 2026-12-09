import { useEffect, useState } from "react";

import { readEnvironmentApi } from "../../connection/environmentApi";
import { useWsConnectionStatusForEnvironment } from "../../rpc/wsConnectionState";
import {
  acquireAttachmentFile,
  AttachmentTooLargeError,
  attachmentFileKey,
  holdAttachmentFile,
  peekStoredAttachmentFile,
  type AttachmentFileReference,
} from "./attachmentFiles";

export type AttachmentFile =
  /** Waiting for the reader to ask (too large to load by itself), or no reference yet. */
  | { readonly status: "idle"; readonly load: () => void }
  | { readonly status: "loading" }
  | { readonly status: "ready"; readonly uri: string }
  | { readonly status: "failed"; readonly retry: () => void };

/**
 * One attachment as a local file, read over its machine's own connection
 * (`attachmentFiles.ts`). It loads by itself when `auto` (a row showing an
 * image), else on `load`. A failed read tries again when the machine
 * reconnects, and on the reader's tap. `uri` short-cuts all of it: a message
 * this device is still sending shows its own local copy.
 */
export function useAttachmentFile(input: {
  readonly reference: AttachmentFileReference | null;
  readonly auto: boolean;
  /**
   * With `auto`, for a preview read: at most this many bytes load by themselves; more (a
   * machine without previews sending a large original) waits for a tap, like a file that is
   * not `auto`.
   */
  readonly autoMaxBytes?: number | undefined;
  /**
   * A list row (a thread image, a sheet thumbnail): its read by itself waits for a row read slot
   * (`ATTACHMENT_ROW_READS_AT_ONCE`). The reader's tap never waits.
   */
  readonly rowRead?: boolean | undefined;
  readonly uri?: string | undefined;
}): AttachmentFile {
  const { reference } = input;
  const key = reference === null ? "" : attachmentFileKey(reference);
  const status = useWsConnectionStatusForEnvironment(
    // The hook needs an id; without a reference nothing is read.
    reference?.environmentId ?? ("" as AttachmentFileReference["environmentId"]),
  );
  // A new connection is a new chance for a read that failed while offline.
  const connection = status.phase === "connected" ? (status.connectedAt ?? "connected") : "";
  const [request, setRequest] = useState({ key, attempt: 0, asked: false });
  const current = request.key === key ? request : { key, attempt: 0, asked: false };
  const wantedByRow =
    input.uri === undefined && reference !== null && (input.auto || current.asked);
  const generation = `${current.attempt}:${connection}`;
  const [loaded, setLoaded] = useState<{ readonly key: string; readonly uri: string }>();
  const [failure, setFailure] = useState<{ readonly key: string; readonly generation: string }>();
  const [tooLarge, setTooLarge] = useState<string>();
  // The reader's tap reads without the limit; until then a read found too large stays waiting.
  const autoMaxBytes = current.asked ? undefined : input.autoMaxBytes;
  const rowRead = input.rowRead === true && !current.asked;
  const waitsForTap = !current.asked && tooLarge === key;
  const wanted = wantedByRow && !waitsForTap;
  const kept = loaded?.key === key ? loaded.uri : key ? peekStoredAttachmentFile(key) : undefined;
  // The file this row shows stays on disk while it does.
  useEffect(() => {
    if (kept === undefined || key === "") return;
    return holdAttachmentFile(key);
  }, [key, kept]);

  const environmentId = reference?.environmentId;
  const threadId = reference?.threadId;
  const messageId = reference?.messageId;
  const attachmentId = reference?.attachmentId;
  const name = reference?.name;
  const sizeBytes = reference?.sizeBytes;
  const preview = reference?.preview;
  useEffect(() => {
    if (
      !wanted ||
      kept !== undefined ||
      environmentId === undefined ||
      threadId === undefined ||
      messageId === undefined ||
      attachmentId === undefined ||
      name === undefined ||
      sizeBytes === undefined
    )
      return;
    const lease = acquireAttachmentFile({
      reference: { environmentId, threadId, messageId, attachmentId, name, sizeBytes, preview },
      currentTransport: () => readEnvironmentApi(environmentId)?.attachments,
      maxBytes: autoMaxBytes,
      rowRead,
    });
    let active = true;
    lease.promise.then(
      (uri) => {
        if (active) setLoaded({ key, uri });
      },
      (error: unknown) => {
        if (!active) return;
        if (error instanceof AttachmentTooLargeError) setTooLarge(key);
        else setFailure({ key, generation });
      },
    );
    return () => {
      active = false;
      lease.release();
    };
  }, [
    attachmentId,
    autoMaxBytes,
    environmentId,
    generation,
    key,
    kept,
    messageId,
    name,
    preview,
    rowRead,
    sizeBytes,
    threadId,
    wanted,
  ]);

  const ask = () => setRequest({ key, attempt: current.attempt + 1, asked: true });
  if (input.uri !== undefined) return { status: "ready", uri: input.uri };
  if (kept !== undefined) return { status: "ready", uri: kept };
  if (!wanted) return { status: "idle", load: ask };
  if (failure?.key === key && failure.generation === generation) {
    return { status: "failed", retry: ask };
  }
  return { status: "loading" };
}
