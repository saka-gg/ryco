import { useId, useState } from "react";
import type { AgentControlProposalView, EnvironmentId, ProjectId, ThreadId } from "@ryco/contracts";
import {
  buildAgentControlProposalCardModel,
  isConnectedAppProposal,
  type AgentControlThreadActivity as ThreadActivity,
} from "@ryco/client-runtime/state/agentControl";
import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";

import { formatRelativeTimeLabel } from "../../timestampFormat";
import { Button } from "../ui/button";
import { AgentControlProposalCard } from "./AgentControlProposalCard";

export interface AgentControlThreadActivityProps {
  readonly environmentId: EnvironmentId;
  readonly selection: ThreadActivity;
  readonly getThreadTitle: (threadId: ThreadId) => string | undefined;
  readonly getProjectTitle?: (projectId: ProjectId) => string | undefined;
  readonly submittingIds: ReadonlyArray<string>;
  readonly decisionErrorsById: Readonly<Record<string, string>>;
  readonly disabledReason: string | null;
  readonly onDecide: (proposal: AgentControlProposalView, decision: "accept" | "reject") => void;
}

/**
 * External integrations' live Agent Control requests and their compact
 * activity. A thread's own requests live in the composer's delegation dock.
 */
export function AgentControlThreadActivity({
  environmentId,
  selection: { pending, activity },
  getThreadTitle,
  getProjectTitle,
  submittingIds,
  decisionErrorsById,
  disabledReason,
  onDecide,
}: AgentControlThreadActivityProps) {
  const [activityOpen, setActivityOpen] = useState(false);
  const statusSummaryId = useId();
  const label = [...pending, ...activity].every(isConnectedAppProposal)
    ? "Connected apps"
    : "External Agent Control";
  const latest = activity[0];
  const latestModel = latest
    ? buildAgentControlProposalCardModel(latest, getThreadTitle, getProjectTitle)
    : null;
  const pendingResultCount = activity.reduce(
    (count, proposal) =>
      count +
      (proposal.completionReturns?.filter((result) =>
        ["waiting", "ready", "dispatching"].includes(result.status),
      ).length ?? 0),
    0,
  );
  const attentionCount = activity.filter(
    (proposal) =>
      proposal.status === "failed" ||
      proposal.completionReturns?.some((result) =>
        ["blocked", "failed", "uncertain"].includes(result.status),
      ),
  ).length;
  if (pending.length === 0 && !latest) return null;

  return (
    <div
      className="mx-auto mb-2 w-full min-w-0 max-w-(--chat-composer-max-width)"
      data-testid="agent-control-external-approvals"
    >
      {pending.length > 0 ? (
        <section aria-label={`${label} approval requests`}>
          <p className="px-2 py-1 text-xs font-medium text-muted-foreground">
            {label} · {pending.length} awaiting approval
          </p>
          <div className="max-h-[min(18rem,35dvh)] overflow-y-auto overscroll-contain">
            {pending.map((proposal) => (
              <AgentControlProposalCard
                key={proposal.proposalId}
                model={buildAgentControlProposalCardModel(
                  proposal,
                  getThreadTitle,
                  getProjectTitle,
                )}
                proposal={proposal}
                environmentId={environmentId}
                getThreadTitle={getThreadTitle}
                isSubmitting={submittingIds.includes(proposal.proposalId)}
                decisionError={decisionErrorsById[proposal.proposalId] ?? null}
                disabledReason={disabledReason}
                onAccept={() => onDecide(proposal, "accept")}
                onReject={() => onDecide(proposal, "reject")}
              />
            ))}
          </div>
        </section>
      ) : null}
      {latest && latestModel ? (
        <>
          <Button
            size="xs"
            variant="ghost"
            className="h-auto w-full min-w-0 flex-wrap justify-start gap-x-2 gap-y-0.5 py-1.5 text-xs text-muted-foreground"
            aria-label={`${label} activity · ${activity.length} actions`}
            aria-describedby={
              pendingResultCount > 0 || attentionCount > 0 ? statusSummaryId : undefined
            }
            aria-expanded={activityOpen}
            onClick={() => setActivityOpen((current) => !current)}
          >
            <span className="flex w-full min-w-0 items-center gap-2">
              {activityOpen ? (
                <ChevronDownIcon className="size-3 shrink-0" />
              ) : (
                <ChevronRightIcon className="size-3 shrink-0" />
              )}
              <span className="shrink-0">
                {label} · {activity.length}
              </span>
              <span className="min-w-0 truncate text-left">
                {latestModel.statusLabel} · {latestModel.actionLabel} · {latestModel.targetLabel}
              </span>
              <span className="ml-auto shrink-0">{formatRelativeTimeLabel(latest.updatedAt)}</span>
            </span>
            {pendingResultCount > 0 || attentionCount > 0 ? (
              <span
                id={statusSummaryId}
                className="flex w-full flex-wrap gap-x-2 pl-5 text-left whitespace-normal"
              >
                {pendingResultCount > 0 ? (
                  <span>
                    {pendingResultCount} child result{pendingResultCount === 1 ? "" : "s"} pending
                  </span>
                ) : null}
                {attentionCount > 0 ? (
                  <span className="text-destructive">
                    {attentionCount} {attentionCount === 1 ? "needs" : "need"} attention
                  </span>
                ) : null}
              </span>
            ) : null}
          </Button>
          {activityOpen ? (
            <div
              data-testid="agent-control-activity-details"
              className="mt-1 max-h-[min(18rem,35dvh)] overflow-y-auto overscroll-contain"
            >
              {activity.map((proposal) => (
                <AgentControlProposalCard
                  key={proposal.proposalId}
                  model={buildAgentControlProposalCardModel(
                    proposal,
                    getThreadTitle,
                    getProjectTitle,
                  )}
                  environmentId={environmentId}
                  getThreadTitle={getThreadTitle}
                  isSubmitting={false}
                  decisionError={null}
                  disabledReason={null}
                  onAccept={() => {}}
                  onReject={() => {}}
                />
              ))}
            </div>
          ) : null}
        </>
      ) : null}
    </div>
  );
}
