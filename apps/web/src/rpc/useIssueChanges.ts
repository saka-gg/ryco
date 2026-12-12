import { retainIssueChanges } from "@ryco/client-runtime/state/issues";
import {
  WS_METHODS,
  type EnvironmentId,
  type IssueChangeScope,
  type IssueRef,
  type ServerConfig,
} from "@ryco/contracts";
import { useCallback, useEffect, useRef, useSyncExternalStore } from "react";
import { readEnvironmentConnection, subscribeEnvironmentConnections } from "~/environments/runtime";
import { useEnvironmentServerConfigSelector } from "~/hooks/useChatsAvailability";
import { readHostedRpcCapability, useHostedRpcCapability } from "~/hostedHub/capabilities";

const supportsHints = (config: ServerConfig | null) =>
  config?.environment.capabilities.issueChanges === true;

/** Only attach to a live, authorized client. This read creates no machine demand. */
export function useIssueChanges<T extends IssueChangeScope>(
  environmentId: EnvironmentId | null,
  scope: T | null,
  invalidate: (environmentId: EnvironmentId, scope: T, ref: IssueRef | null) => void,
): boolean {
  const available = useEnvironmentServerConfigSelector(environmentId, supportsHints);
  const capability = useHostedRpcCapability(WS_METHODS.issuesSubscribeChanges, environmentId);
  const read = useCallback(
    () =>
      environmentId && available && capability.allowed
        ? (readEnvironmentConnection(environmentId)?.client.issues ?? null)
        : null,
    [environmentId, available, capability.allowed],
  );
  const client = useSyncExternalStore(subscribeEnvironmentConnections, read, read);
  const previous = useRef<{ environmentId: EnvironmentId; scope: T } | null>(null);
  useEffect(() => {
    if (!environmentId || !scope) {
      previous.current = null;
      return;
    }
    if (!client) return;
    // A replacement client's empty feed says nothing about a result retained
    // from its predecessor. Let the first authorized reset reconcile it.
    const reattaching =
      previous.current?.environmentId === environmentId && previous.current.scope === scope;
    previous.current = { environmentId, scope };
    return retainIssueChanges(client, scope, (ref) => invalidate(environmentId, scope, ref), {
      reattaching,
      isCurrent: () =>
        readEnvironmentConnection(environmentId)?.client.issues === client &&
        readHostedRpcCapability(WS_METHODS.issuesSubscribeChanges, environmentId).allowed,
    });
  }, [client, environmentId, scope, invalidate]);
  return available;
}
