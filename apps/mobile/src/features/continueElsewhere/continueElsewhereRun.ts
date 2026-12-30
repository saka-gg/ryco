import { CONTINUE_ELSEWHERE_COPY } from "@ryco/client-runtime/state/threads/continueElsewhere";
import {
  continueElsewherePhaseLabel,
  continueElsewhereProgressFraction,
} from "@ryco/client-runtime/state/threads/continueElsewhereView";
import type { EnvironmentId, ScopedThreadRef } from "@ryco/contracts";
import {
  createThreadMoves,
  type ThreadMove,
} from "@ryco/mobile-core/features/continueElsewhere/moves";
import { useSyncExternalStore } from "react";
import { Alert } from "react-native";

import { readEnvironmentApi, readRpcClient } from "../../connection/environmentApi";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";
import { uuidv4 } from "../../lib/uuid";
import { openThread } from "../../navigation/openThread";
import { createMobileConnectionRegistry } from "../../runtime/bootstrap";
import { readEnvironmentServerConfig } from "../../state/environmentServerConfigs";
import { isThreadPinned, setThreadPinned } from "../../state/threadPins";
import { readMobileNodeCatalog } from "../projectCopy/mobileNodeCatalog";
import { readProjectCopyNotice, setProjectCopyNotice } from "../projectCopy/projectCopyNotice";
import { handOffComposerText } from "../threads/composerDraftHandoff";
import { beginLocalThreadArrival } from "../threads/threadFilesArrival";

/**
 * The phone's moves (`createThreadMoves`) over this app's connections: progress shows in the app's
 * copy notice while no move screen does, and a move's end in an alert.
 */

type Navigation = Parameters<typeof openThread>[0];

/** Where the last move was started: the moved thread opens there. */
let navigation: Navigation | null = null;

const open = (ref: ScopedThreadRef): boolean => {
  if (navigation === null) return false;
  openThread(navigation, { environmentId: ref.environmentId, threadId: ref.threadId });
  return true;
};

const connectionOf = (environmentId: EnvironmentId) =>
  createMobileConnectionRegistry().driver.supervisor.read(environmentId);

function showProgress(threadKey: string, move: ThreadMove | null): void {
  const copyId = `continue-elsewhere:${threadKey}`;
  if (move === null) {
    if (readProjectCopyNotice()?.copyId === copyId) setProjectCopyNotice(null);
    return;
  }
  const fraction = continueElsewhereProgressFraction(move.phase, move.progress);
  setProjectCopyNotice({
    copyId,
    kind: "progress",
    view: {
      kind: "progress",
      title: CONTINUE_ELSEWHERE_COPY.title,
      description: continueElsewherePhaseLabel({
        phase: move.phase,
        progress: move.progress,
        sourceLabel: move.sourceLabel,
        targetLabel: move.targetLabel ?? "the other machine",
      }),
      percent: fraction === null ? null : fraction * 100,
      keepOpen: true,
      retryLabel: null,
    },
    primary: null,
    secondary: null,
  });
}

const moves = createThreadMoves({
  readApi: readEnvironmentApi,
  readClient: readRpcClient,
  readConnection: connectionOf,
  capability: mobileNodeMethodCapability,
  readConfig: readEnvironmentServerConfig,
  nodes: () => readMobileNodeCatalog().nodes,
  isPairedDirectly: (environmentId) =>
    createMobileConnectionRegistry().catalog.get(environmentId) !== undefined,
  createIo: async () => {
    const [nodeIo, copyManager] = await Promise.all([
      import("@ryco/client-runtime/projectCopy/nodeIo"),
      import("../projectCopy/mobileCopyManager"),
    ]);
    return copyManager.createMobileProjectCopyIo(nodeIo.createProjectCopyNodeIo);
  },
  newId: uuidv4,
  pins: { isPinned: isThreadPinned, setPinned: setThreadPinned },
  moveDraft: handOffComposerText,
  beginArrival: beginLocalThreadArrival,
  openThread: open,
  ended: (end) => {
    if (end.kind === "moved") {
      if (end.notes.length > 0) {
        Alert.alert(`Moved to ${end.targetLabel}`, end.notes.join("\n\n"));
      }
      return;
    }
    if (end.kind === "failed" && end.viewed) return;
    if (end.kind === "returned" && end.movedRef !== null) open(end.threadRef);
    Alert.alert(end.title, end.message);
  },
  progress: showProgress,
});

/** The thread's move as it stands, subscribed. */
export function useContinueElsewhereRun(threadRef: ScopedThreadRef): ThreadMove {
  const read = () => moves.read(threadRef);
  return useSyncExternalStore(moves.subscribe, read, read);
}

export const viewContinueElsewhereRun = moves.view;
export const cancelContinueElsewhere = moves.cancel;
export const resetContinueElsewhereRun = moves.reset;
export const continueElsewherePreflight = moves.preflight;

/** Starts the thread's move; the moved thread opens through `navigation`. */
export function startPhoneContinueElsewhere({
  navigation: from,
  ...input
}: Parameters<typeof moves.start>[0] & { readonly navigation: Navigation }): void {
  navigation = from;
  moves.start(input);
}
