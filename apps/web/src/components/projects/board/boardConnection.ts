import { WS_METHODS, type EnvironmentId } from "@ryco/contracts";
import { requireEnvironmentConnection } from "~/environments/runtime";
import { useHostedRpcCapability } from "~/hostedHub/capabilities";
import { useHostedHubStore } from "~/hostedHub/state";
import { useWsConnectionStatusForEnvironment } from "~/rpc/wsConnectionState";

export function useBoardConnection(environmentId: EnvironmentId) {
  const socket = useWsConnectionStatusForEnvironment(environmentId);
  const access = useHostedRpcCapability(
    WS_METHODS.sourceControlGetGitHubProjectBoard,
    environmentId,
  );
  const account = useHostedHubStore((state) =>
    state.accountStatus === "authenticated" ? state.account?.id : null,
  );
  return {
    owner: access.hosted ? (account ?? null) : "direct",
    generation: socket.connectedAt,
    unavailable: !access.allowed
      ? (access.reason ?? "Project board access is not available.")
      : socket.phase !== "connected"
        ? "The selected device is offline or reconnecting. No private cards are cached."
        : null,
  };
}

export function readBoard(
  environmentId: EnvironmentId,
  input: { viewUrl: string; priorityField?: string; dateField?: string },
) {
  return requireEnvironmentConnection(environmentId).client.sourceControl.getGitHubProjectBoard(
    input,
  );
}
