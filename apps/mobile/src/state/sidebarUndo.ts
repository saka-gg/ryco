import {
  createSidebarUndoHistory,
  createSidebarUndoLocalContextReader,
  type SidebarUndoNotice,
} from "@ryco/client-runtime/state/threads";
import { resolveHostedRpcCapability } from "@ryco/client-runtime/authorization";
import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { Alert } from "react-native";
import { readEnvironmentApi } from "../connection/environmentApi";
import {
  directRoleMayDispatch,
  readThreadUndoContext,
  undoFailureAlert,
} from "@ryco/mobile-core/features/chats/model/undoContext";
import { createMobileConnectionRegistry } from "../runtime/bootstrap";
import { getMobileHostedConnectionCoordinator } from "@ryco/mobile-core/connection/hostedConnectionCoordinator";
import { readEnvironmentServerConfig } from "./environmentServerConfigs";
import { selectProjectByRef, selectSidebarThreadSummaryByRef, useStore } from "./threadsRuntime";
import { newCommandId } from "../lib/ids";

let notices: readonly SidebarUndoNotice[] = [];
const listeners = new Set<() => void>();
export const sidebarUndoNotices = {
  read: () => notices,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },
};
/** Local pin state needs no connection: only the thread's cached ordering fields. */
export const readMobileSidebarUndoLocalContext = createSidebarUndoLocalContextReader({
  getState: () => useStore.getState(),
  subscribe: (listener) => useStore.subscribe(listener),
  selectThread: selectSidebarThreadSummaryByRef,
  selectProject: selectProjectByRef,
});
function mayDispatch(environmentId: EnvironmentId, source: string): boolean {
  if (source !== "hub-hosted") {
    return directRoleMayDispatch(
      createMobileConnectionRegistry().catalog.getRuntime(environmentId).role,
    );
  }
  const record = getMobileHostedConnectionCoordinator().read(environmentId);
  return resolveHostedRpcCapability({
    hosted: true,
    role: record?.effectiveRole ?? null,
    fresh:
      record?.transportStatus === "online" && record.attemptPrepared && record.sessionEstablished,
    sessionReady: record?.sessionStatus === "ready",
    method: ORCHESTRATION_WS_METHODS.dispatchCommand,
  }).allowed;
}
export function readMobileSidebarUndoContext(target: ScopedThreadRef) {
  const connection = createMobileConnectionRegistry().driver.supervisor.read(target.environmentId);
  return readThreadUndoContext(target, {
    connection,
    api: readEnvironmentApi(target.environmentId),
    readLocalContext: readMobileSidebarUndoLocalContext,
    mayDispatch: () =>
      connection !== null && mayDispatch(target.environmentId, connection.knownEnvironment.source),
    supported:
      readEnvironmentServerConfig(target.environmentId)?.environment.capabilities
        .threadSidebarUndo === true,
  });
}
export const sidebarUndo = createSidebarUndoHistory({
  readContext: readMobileSidebarUndoContext,
  readLocalContext: readMobileSidebarUndoLocalContext,
  newCommandId,
  changed: (next) => {
    notices = next;
    for (const listener of listeners) listener();
  },
  failed: (error) => {
    const { title, message } = undoFailureAlert(error);
    Alert.alert(title, message);
  },
});
