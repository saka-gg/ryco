import type { DesktopComputerJoinProblem } from "@ryco/contracts";

import type { DesktopHostedIdentityStatus } from "./desktopHostedIdentity.ts";

/**
 * Why this computer is not in the account the app is signed in to, as the
 * window and the log are told; `undefined` when it is in it, when nobody is
 * signed in, or when it only waits for the person's own sign-in.
 */
export function desktopComputerJoinState(input: {
  readonly status: DesktopHostedIdentityStatus;
  /** The person turned this computer's connection to the Hub off. */
  readonly connectionTurnedOff: boolean;
  /** Saved Hub settings wait for a relaunch. */
  readonly restartRequired: boolean;
}): DesktopComputerJoinProblem | undefined {
  const { status } = input;
  if (status.status !== "ready" || status.nodeId !== null) return undefined;
  const problem = status.computerProblem;
  // Signing in turned the connection on; the backend that runs was started without it.
  if ((problem === "connection-off" || problem === "not-ready") && input.restartRequired) {
    return "restart-needed";
  }
  // Nothing was tried: a background resume leaves a connection that is off alone.
  if (problem === undefined && input.connectionTurnedOff) return "connection-off";
  return problem;
}
