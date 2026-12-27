import type { AgentControlProposalView, EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts";
import { buildAgentControlProposalCardModel } from "@ryco/client-runtime/state/agentControl";
import { useCallback } from "react";

import { useStore } from "../../../store";
import { AgentControlProposalCard } from "../../agent-control/AgentControlProposalCard";
import { useAgentControlDecisions } from "../../agent-control/useAgentControlDecisions";
import { DeviceIcon } from "../../DeviceIcon";

/** One device's waiting requests, with the same cards and the same decisions as its chats show. */
export function HubHomeRequestCards({
  environmentId,
  deviceLabel,
  pending,
}: {
  readonly environmentId: EnvironmentId;
  readonly deviceLabel: string;
  readonly pending: ReadonlyArray<AgentControlProposalView>;
}) {
  const threadShells = useStore(
    (state) => state.environmentStateById[environmentId]?.threadShellById,
  );
  const getThreadTitle = useCallback(
    (threadId: ThreadId) => threadShells?.[threadId]?.title,
    [threadShells],
  );
  const projects = useStore((state) => state.environmentStateById[environmentId]?.projectById);
  const getProjectTitle = useCallback(
    (projectId: ProjectId) => projects?.[projectId]?.name,
    [projects],
  );
  const { submittingIds, decisionErrorsById, disabledReason, decide } =
    useAgentControlDecisions(environmentId);

  return (
    <div role="group" aria-label={`On ${deviceLabel}`}>
      <p className="mb-2 flex items-center gap-2 text-muted-foreground text-xs">
        <DeviceIcon environmentId={environmentId} label={deviceLabel} className="size-3.5" />
        On {deviceLabel}
      </p>
      {pending.map((proposal) => (
        <AgentControlProposalCard
          key={proposal.proposalId}
          model={buildAgentControlProposalCardModel(proposal, getThreadTitle, getProjectTitle)}
          proposal={proposal}
          environmentId={environmentId}
          getThreadTitle={getThreadTitle}
          isSubmitting={submittingIds.includes(proposal.proposalId)}
          decisionError={decisionErrorsById[proposal.proposalId] ?? null}
          disabledReason={disabledReason}
          onAccept={() => decide(proposal, "accept")}
          onReject={() => decide(proposal, "reject")}
        />
      ))}
    </div>
  );
}
