import {
  createSidebarUndoHistory,
  createSidebarUndoLocalContextReader,
  type SidebarUndoNotice,
} from "@ryco/client-runtime/state/threads";
import type { ScopedThreadRef } from "@ryco/contracts";
import { Alert } from "react-native";
import { readEnvironmentApi } from "../connection/environmentApi";
import {
  mayDispatchThreadCommands,
  readThreadUndoContext,
  undoFailureAlert,
} from "@ryco/mobile-core/features/chats/model/undoContext";
import { createMobileConnectionRegistry } from "../runtime/bootstrap";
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
export function readMobileSidebarUndoContext(target: ScopedThreadRef) {
  const { catalog, driver } = createMobileConnectionRegistry();
  const connection = driver.supervisor.read(target.environmentId);
  return readThreadUndoContext(target, {
    connection,
    api: readEnvironmentApi(target.environmentId),
    readLocalContext: readMobileSidebarUndoLocalContext,
    mayDispatch: () =>
      mayDispatchThreadCommands(
        connection,
        target.environmentId,
        () => catalog.getRuntime(target.environmentId).role,
      ),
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
