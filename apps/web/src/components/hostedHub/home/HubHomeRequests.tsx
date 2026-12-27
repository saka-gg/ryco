import type { HubAppsOverview } from "@ryco/contracts/hub-apps";
import {
  EMPTY_AGENT_CONTROL_QUEUE_STATE,
  selectAgentControlExternalActivity,
  useAgentControlStore,
} from "@ryco/client-runtime/state/agentControl";
import type { AgentControlProposalView } from "@ryco/contracts";
import { useEffect, useMemo, type ComponentProps } from "react";
import { useShallow } from "zustand/react/shallow";

import { hostedWebConnectionScopes } from "../../../hostedHub/hostedConnectionScopes";
import type { HostedHubNode } from "../../../hostedHub/types";
import { preloadableLazy, useLazyComponentReady } from "../../../lib/preloadableLazy";
import { useAgentControlSyncEnvironmentIds } from "../../agent-control/agentControlSyncGate";
import {
  environmentIdsOfKey,
  proposalSyncKey,
  useAutomationProposalSync,
} from "../../automations/data/useAutomationProposalSync";
import { HubSectionHeading } from "../shell/HubSection";
import type * as HubHomeRequestCardsModule from "./HubHomeRequestCards";
import { environmentsAskedLately } from "./hubHome.logic";

/** Most homes never have one: the cards load with the first request. */
const LazyRequestCards = preloadableLazy<
  ComponentProps<typeof HubHomeRequestCardsModule.HubHomeRequestCards>
>(() => import("./HubHomeRequestCards").then((module) => module.HubHomeRequestCards));

export interface DeviceRequests {
  readonly node: HostedHubNode;
  readonly pending: ReadonlyArray<AgentControlProposalView>;
}

/**
 * What apps asked for that waits for the person, on every device this browser
 * is connected to. The assistant sends the person to Ryco to answer, so home is
 * where they look. A device keeps such a request itself and the Hub never sees
 * it: home connects the devices an app that asks first used in the last
 * minutes, for as long as a request can still wait there, and no others.
 */
export function useDeviceRequests(
  nodes: ReadonlyArray<HostedHubNode>,
  overview: HubAppsOverview | null,
  nowMs: number,
): ReadonlyArray<DeviceRequests> {
  const present = useMemo(
    () => nodes.filter((node) => node.revokedAt === null && node.presence.online),
    [nodes],
  );
  const environmentIds = useMemo(() => present.map((node) => node.environmentId), [present]);
  useAutomationProposalSync(useAgentControlSyncEnvironmentIds(environmentIds));

  const askedKey = proposalSyncKey(environmentsAskedLately(overview, environmentIds, nowMs));
  useEffect(() => {
    const releases = environmentIdsOfKey(askedKey).map((environmentId) =>
      hostedWebConnectionScopes.retain(environmentId, { type: "interactive" }),
    );
    return () => {
      for (const release of releases) release();
    };
  }, [askedKey]);

  const queues = useAgentControlStore(
    useShallow((state) =>
      present.map(
        (node) => state.queueByEnvironmentId[node.environmentId] ?? EMPTY_AGENT_CONTROL_QUEUE_STATE,
      ),
    ),
  );
  return useMemo(
    () =>
      present.flatMap((node, index) => {
        const { pending } = selectAgentControlExternalActivity(queues[index]!);
        return pending.length > 0 ? [{ node, pending }] : [];
      }),
    [present, queues],
  );
}

/** The waiting requests, each with its answer. Nothing while there is none. */
export function HubHomeRequests({
  requests,
}: {
  readonly requests: ReadonlyArray<DeviceRequests>;
}) {
  const ready = useLazyComponentReady(LazyRequestCards, requests.length > 0);
  if (requests.length === 0 || !ready) return null;
  return (
    <section className="settings-subsections-enter mt-10">
      <HubSectionHeading title="Waiting for your approval" />
      <div className="space-y-4">
        {requests.map(({ node, pending }) => (
          <LazyRequestCards
            key={node.environmentId}
            environmentId={node.environmentId}
            deviceLabel={node.label}
            pending={pending}
          />
        ))}
      </div>
    </section>
  );
}
