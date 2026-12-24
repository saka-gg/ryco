import type { EnvironmentId } from "@ryco/contracts";
import {
  createChatFileUploadEngine,
  watchDirectChatFileUploadReadiness,
  resolveFileUploadMaxBytes,
  type ChatFileUploadRecord,
} from "@ryco/client-runtime/state/composer";
import { useSyncExternalStore } from "react";

import { usePrimaryEnvironmentDescriptor } from "../hostedHub/usePrimaryEnvironmentDescriptor";
import { mobileChatFileUploadTransport } from "../platform/attachmentUpload";
import { createMobileConnectionRegistry } from "../runtime/bootstrap";

export type {
  ChatFileUploadRecord,
  ChatFileUploadStatus,
  ChatFileUploadTransport,
} from "@ryco/client-runtime/state/composer";
export {
  deriveChatFileUploadSendBlock,
  isFileUploadTokenUsable,
  resolveFileUploadMaxBytes,
} from "@ryco/client-runtime/state/composer";

/**
 * Process-wide upload queue for composer file attachments, over the mobile
 * transport. Records are keyed by composer attachment id and hold bytes only
 * in memory — the outbox persists token metadata, never streamed bytes.
 */
export const composerFileUploadEngine = createChatFileUploadEngine(mobileChatFileUploadTransport, {
  watchReadiness: (environmentId, onChange) => {
    const { catalog, driver } = createMobileConnectionRegistry();
    return watchDirectChatFileUploadReadiness({
      environmentId,
      onChange,
      readConnection: () => driver.supervisor.read(environmentId),
      canUpload: () =>
        catalog.get(environmentId) !== null &&
        catalog.getRuntime(environmentId).authState === "authenticated",
      subscribe: (listener) => {
        const stopConnections = driver.supervisor.subscribe(listener);
        const stopRuntime = catalog.runtimeStore.subscribe(listener);
        const stopRegistry = catalog.registryStore.subscribe(listener);
        return () => {
          stopConnections();
          stopRuntime();
          stopRegistry();
        };
      },
    });
  },
});

/** Live upload records for the composer UI; one snapshot per engine change. */
export function useComposerFileUploadRecords(): ReadonlyMap<string, ChatFileUploadRecord> {
  return useSyncExternalStore(
    composerFileUploadEngine.subscribe,
    () => composerFileUploadEngine.snapshot(),
    () => composerFileUploadEngine.snapshot(),
  );
}

/** Streaming-upload byte limit for the environment, null when the connected
 * server predates file uploads OR the environment has no direct HTTP base
 * (hosted-relay primaries keep the legacy attach paths).
 */
export function useComposerFileUploadMaxBytes(environmentId: EnvironmentId | null): number | null {
  const catalog = createMobileConnectionRegistry().catalog;
  const httpBaseUrl = useSyncExternalStore(
    catalog.registryStore.subscribe,
    () => (environmentId ? (catalog.get(environmentId)?.httpBaseUrl ?? null) : null),
    () => null,
  );
  const savedDescriptor = useSyncExternalStore(
    catalog.runtimeStore.subscribe,
    () => (environmentId ? catalog.getRuntime(environmentId).descriptor : null),
    () => null,
  );
  const primaryDescriptor = usePrimaryEnvironmentDescriptor();
  const descriptor =
    primaryDescriptor?.environmentId === environmentId ? primaryDescriptor : savedDescriptor;
  const advertised = resolveFileUploadMaxBytes(descriptor?.capabilities);
  return advertised !== null && httpBaseUrl !== null ? advertised : null;
}
