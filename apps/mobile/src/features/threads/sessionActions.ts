import { createThreadSessionActions } from "@ryco/mobile-core/features/thread/model/sessionActions";

import { newCommandId } from "../../lib/ids";
import { uuidv4 } from "../../lib/uuid";

/** The phone core's thread commands, with this app's ids. */
export const {
  interruptThreadTurn,
  respondToThreadApproval,
  respondToThreadUserInput,
  stopThreadSubagent,
  compactThreadNow,
  renameThread,
  renameWorkGroup,
  setThreadRuntimeMode,
  setThreadInteractionMode,
  setThreadTokenMode,
  setThreadArchived,
  setThreadSettled,
  setThreadGoal,
  sendThreadGoalPlan,
  stopThreadSession,
  trashThread,
} = createThreadSessionActions({ newCommandId, newId: uuidv4 });
