import { ORCHESTRATION_WS_METHODS, type EnvironmentId, type ThreadId } from "@ryco/contracts";
import {
  createChatFileUploadEngine,
  watchDirectChatFileUploadReadiness,
  isFileUploadTokenUsable,
  resolveFileUploadMaxBytes,
  type ChatFileUploadRecord,
  type ChatFileUploadStatus,
} from "@ryco/client-runtime/state/composer";
import { useSyncExternalStore } from "react";

import type { ComposerImageAttachment } from "./composerDraftStore";
import { isHostedHubMode } from "./env";
import { usePrimaryEnvironmentDescriptor } from "./environments/primary/context";
import {
  getEnvironmentHttpBaseUrl,
  useSavedEnvironmentRuntimeStore,
  useSavedEnvironmentRegistryStore,
} from "./environments/runtime/catalog";
import { webChatFileUploadTransport } from "./platform/attachmentUpload";

export type {
  ChatFileUploadRecord,
  ChatFileUploadStatus,
  ChatFileUploadTransport,
} from "@ryco/client-runtime/state/composer";
export {
  isFileUploadTokenUsable,
  resolveFileUploadMaxBytes,
} from "@ryco/client-runtime/state/composer";

/**
 * Hosted builds only: whether the hosted environment's connection is being
 * established, and the stores that change it (the hosted state for the
 * selected node, the session registry for every other one). Loaded on demand
 * so standard builds never reach the hosted modules from here.
 */
async function loadHostedUploadPhase(environmentId: EnvironmentId) {
  const [{ readHostedRpcCapability }, { getHostedEnvironmentSessions, useHostedHubStore }] =
    await Promise.all([import("./hostedHub/capabilities"), import("./hostedHub/state")]);
  return {
    establishing: () =>
      readHostedRpcCapability(ORCHESTRATION_WS_METHODS.dispatchCommand, environmentId).kind ===
      "establishing",
    subscribe: (listener: () => void) => {
      const stopHosted = useHostedHubStore.subscribe(listener);
      const stopSessions = getHostedEnvironmentSessions().subscribe(listener);
      return () => {
        stopHosted();
        stopSessions();
      };
    },
  };
}

/** Where a draft's file stands: still going up, gone from this device, or ready to send. */
export function describeComposerFileUpload(
  file: ComposerImageAttachment,
  status: ChatFileUploadStatus | undefined,
  nowMs: number,
): "reattach" | "uploading" | "uploaded" | "ready" {
  if (status !== undefined) {
    if (status.kind === "needsReattach") return "reattach";
    if (status.kind === "uploading" || status.kind === "pending") return "uploading";
    return status.kind === "uploaded" ? "uploaded" : "ready";
  }
  // Without an engine record a file can still carry a valid upload token (a rolled-back send, a
  // stash), and a saved draft's file whose bytes are still loading is not missing them.
  const hasToken =
    file.uploadToken !== undefined &&
    file.expiresAt !== undefined &&
    isFileUploadTokenUsable(file.expiresAt, nowMs);
  return file.file === null && !file.bytesPending && !hasToken ? "reattach" : "ready";
}

/**
 * Process-wide upload queue for composer file attachments. Records are keyed
 * by composer attachment id and hold bytes only in memory — the draft store
 * persists token metadata, never streamed bytes.
 */
export const composerFileUploadEngine = createChatFileUploadEngine(webChatFileUploadTransport, {
  watchReadiness: async (environmentId, onChange) => {
    // Lazy: the connection service imports composer drafts back.
    const { readEnvironmentConnection, subscribeEnvironmentConnections } =
      await import("./environments/runtime/service");
    const hostedPhase = isHostedHubMode() ? await loadHostedUploadPhase(environmentId) : null;
    return watchDirectChatFileUploadReadiness({
      environmentId,
      onChange,
      readConnection: () => readEnvironmentConnection(environmentId),
      canUpload: () =>
        getEnvironmentHttpBaseUrl(environmentId) !== null &&
        (readEnvironmentConnection(environmentId)?.kind === "primary" ||
          useSavedEnvironmentRuntimeStore.getState().byId[environmentId]?.authState ===
            "authenticated"),
      ...(hostedPhase ? { hostedEstablishing: hostedPhase.establishing } : {}),
      subscribe: (listener) => {
        const stopConnections = subscribeEnvironmentConnections(listener);
        const stopRuntime = useSavedEnvironmentRuntimeStore.subscribe(listener);
        const stopRegistry = useSavedEnvironmentRegistryStore.subscribe(listener);
        const stopHosted = hostedPhase?.subscribe(listener);
        return () => {
          stopConnections();
          stopRuntime();
          stopRegistry();
          stopHosted?.();
        };
      },
    });
  },
});

if (import.meta.hot) import.meta.hot.dispose(() => composerFileUploadEngine.releaseAll());

/** Streams one attached file through the upload queue; its bytes stay in memory only. */
export function enqueueComposerFileUpload(input: {
  attachmentId: string;
  threadId: ThreadId;
  environmentId: EnvironmentId;
  file: File;
}): void {
  const { file } = input;
  composerFileUploadEngine.enqueue({
    attachmentId: input.attachmentId,
    threadId: input.threadId,
    environmentId: input.environmentId,
    name: file.name || "file",
    mimeType: file.type || "application/octet-stream",
    sizeBytes: file.size,
    readBytes: async () => new Uint8Array(await file.arrayBuffer()),
  });
}

/** Release only uploads previously owned by this composer, preserving other drafts. */
export function releaseUnusedComposerFileUploads(
  candidateIds: ReadonlySet<string>,
  retainedIds: ReadonlySet<string>,
): void {
  for (const id of candidateIds) {
    if (!retainedIds.has(id)) composerFileUploadEngine.release(id);
  }
}

/** Seeds an uploaded file restored from persisted draft/stash state. */
export function seedComposerFileUploadFromPersisted(input: {
  attachmentId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  uploadToken: string;
  expiresAt: string;
}): void {
  composerFileUploadEngine.seedUploaded({
    ...input,
    threadId: "" as never,
    environmentId: "" as EnvironmentId,
  });
}

/** Seeds a needsReattach row for a streamed file whose bytes were never kept. */
export function seedComposerFileNeedsReattach(attachmentId: string): void {
  composerFileUploadEngine.seedNeedsReattach(attachmentId);
}

/**
 * Returns the still-usable upload token for a file attachment, demoting the
 * record to needsReattach when its token expired.
 */
export function getUsableComposerFileUploadToken(
  attachmentId: string,
): { uploadToken: string; expiresAt: string } | null {
  const record = composerFileUploadEngine.get(attachmentId);
  if (!record || record.status.kind !== "uploaded") {
    return null;
  }
  if (!composerFileUploadEngine.verifyUsable(attachmentId, Date.now())) {
    return null;
  }
  const status = composerFileUploadEngine.get(attachmentId)?.status;
  return status?.kind === "uploaded"
    ? { uploadToken: status.uploadToken, expiresAt: status.expiresAt }
    : null;
}

/** A composer attachment as the send state reads it. */
interface ComposerSendAttachment {
  readonly id: string;
  readonly type: string;
  readonly name: string;
  readonly file: File | null;
  readonly uploadToken?: string | undefined;
  readonly expiresAt?: string | undefined;
  /** A saved draft's attachment whose bytes are still loading. */
  readonly bytesPending?: true | undefined;
}

/**
 * Whether the composer's attachments let a send go out. `uploading`: only uploads still running
 * hold it, so a send can be accepted now and go out once they finish (`attachmentIds`).
 * `blocked`: a failed upload, a file to attach again, an expired token or bytes still loading
 * hold it until the user acts.
 */
export type ComposerFileUploadSendState =
  | { readonly kind: "ready" }
  | {
      readonly kind: "uploading";
      readonly reason: string;
      readonly attachmentIds: ReadonlyArray<string>;
    }
  | { readonly kind: "blocked"; readonly reason: string };

const READY: ComposerFileUploadSendState = { kind: "ready" };

export function deriveComposerFileUploadSendState(input: {
  readonly attachments: ReadonlyArray<ComposerSendAttachment>;
  readonly nowMs: number;
  /**
   * The upload records to judge against; defaults to the live engine. Render
   * callers pass the snapshot they subscribed to (useComposerFileUploadRecords)
   * so a memoized derivation recomputes when uploads progress.
   */
  readonly records?: ReadonlyMap<string, ChatFileUploadRecord>;
}): ComposerFileUploadSendState {
  const records = input.records;
  let uploading: { reason: string; attachmentIds: string[] } | null = null;
  for (const attachment of input.attachments) {
    if (attachment.bytesPending) {
      return { kind: "blocked", reason: `Loading '${attachment.name}'…` };
    }
    if (attachment.type !== "file") {
      continue;
    }
    const status = (
      records ? records.get(attachment.id) : composerFileUploadEngine.get(attachment.id)
    )?.status;
    if (status) {
      if (status.kind === "pending" || status.kind === "uploading") {
        uploading ??= { reason: `Uploading '${attachment.name}'…`, attachmentIds: [] };
        uploading.attachmentIds.push(attachment.id);
        continue;
      }
      if (status.kind === "failed") {
        return {
          kind: "blocked",
          reason: `'${attachment.name}' failed to upload. ${status.message} Retry it or remove it.`,
        };
      }
      if (
        status.kind === "needsReattach" ||
        (status.kind === "uploaded" && !isFileUploadTokenUsable(status.expiresAt, input.nowMs))
      ) {
        return {
          kind: "blocked",
          reason: `Attach '${attachment.name}' again to send this message.`,
        };
      }
      continue;
    }
    if (attachment.file === null && !hasUsableTokenOnAttachment(attachment, input.nowMs)) {
      return { kind: "blocked", reason: `Attach '${attachment.name}' again to send this message.` };
    }
  }
  return uploading === null ? READY : { kind: "uploading", ...uploading };
}

/**
 * What the composer's draft persistence reads from the upload records, as one string: per file
 * attachment, uploaded (with its token and expiry), another status, or no record. Progress
 * ticks leave it unchanged, so the persist effect re-runs only when what it writes would change.
 */
export function composerFileUploadPersistKey(
  attachments: ReadonlyArray<{ readonly type: string; readonly id: string }>,
  records: ReadonlyMap<string, Pick<ChatFileUploadRecord, "status">>,
): string {
  let key = "";
  for (const attachment of attachments) {
    if (attachment.type !== "file") continue;
    const status = records.get(attachment.id)?.status;
    const state =
      status === undefined
        ? "none"
        : status.kind === "uploaded"
          ? `uploaded:${status.uploadToken}:${status.expiresAt}`
          : "other";
    key += `${attachment.id}:${state}\n`;
  }
  return key;
}

/**
 * Send-block reason across the composer's attachments: uploading, failed,
 * needsReattach, or an expired token all hold the send back. A byte-less file
 * with a still-valid token on the attachment itself (e.g. restored from a
 * stash snapshot) sends fine without an engine record.
 */
export function deriveComposerFileUploadSendBlock(
  input: Parameters<typeof deriveComposerFileUploadSendState>[0],
): string | null {
  const state = deriveComposerFileUploadSendState(input);
  return state.kind === "ready" ? null : state.reason;
}

function hasUsableTokenOnAttachment(
  attachment: { uploadToken?: string | undefined; expiresAt?: string | undefined },
  nowMs: number,
): boolean {
  return (
    attachment.uploadToken !== undefined &&
    attachment.expiresAt !== undefined &&
    isFileUploadTokenUsable(attachment.expiresAt, nowMs)
  );
}

/** Live upload records for the composer UI; one snapshot per engine change. */
export function useComposerFileUploadRecords(): ReadonlyMap<string, ChatFileUploadRecord> {
  return useSyncExternalStore(
    composerFileUploadEngine.subscribe,
    () => composerFileUploadEngine.snapshot(),
    () => composerFileUploadEngine.snapshot(),
  );
}

/**
 * Streaming-upload byte limit advertised by the environment (null when the
 * connected server predates file uploads).
 */
export function useEnvironmentFileUploadCapability(environmentId: EnvironmentId): number | null {
  const runtimeDescriptor = useSavedEnvironmentRuntimeStore(
    (state) => state.byId[environmentId]?.descriptor ?? null,
  );
  const primaryDescriptor = usePrimaryEnvironmentDescriptor();
  const descriptor =
    primaryDescriptor?.environmentId === environmentId ? primaryDescriptor : runtimeDescriptor;
  return resolveFileUploadMaxBytes(descriptor?.capabilities);
}
