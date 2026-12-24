import type { EnvironmentApi, EnvironmentId } from "@ryco/contracts";
import { ORCHESTRATION_WS_METHODS } from "@ryco/contracts/orchestration";
import { threadGoalBlock } from "@ryco/mobile-core/features/thread/model/threadGoalChange";

import { ensureEnvironmentApi } from "../../connection/environmentApi";
import { mobileNodeMethodCapability } from "../../connection/nodeMethodCapability";

/** The only way the chat's screen changes a goal: asks the machine's session first. */
export async function changeThreadGoal(
  environmentId: EnvironmentId,
  connected: boolean,
  send: (api: EnvironmentApi) => Promise<void>,
): Promise<void> {
  const block = threadGoalBlock({
    connected,
    capability: mobileNodeMethodCapability(environmentId, ORCHESTRATION_WS_METHODS.dispatchCommand),
  });
  if (block !== null) throw new Error(block);
  await send(ensureEnvironmentApi(environmentId));
}
