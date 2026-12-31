// FILE: ControlAsk.tsx
// Purpose: An Agent Control request on the deck (Approve, Reject, and exactly what would happen),
//          and a plan that waits for a word.
// Layer: Composer
// Exports: ControlAsk, PlanAsk

import {
  agentControlCardDecisions,
  buildAgentControlProposalCardModel,
} from "@ryco/client-runtime/state/agentControl";
import type { AgentControlProposalView, EnvironmentId, ThreadId } from "@ryco/contracts";
import { ChevronRightIcon, MessageCircleIcon } from "lucide-react";
import { useState } from "react";

import { proposedPlanTitle } from "../../proposedPlan";
import { useSettingsDialogStore } from "../../settingsDialogStore";
import {
  AgentControlClientExecutionPreview,
  AgentControlPlanFacts,
} from "../agent-control/AgentControlClientExecutionPreview";
import { useAgentControlClientExecutor } from "../agent-control/agentControlClientExecutor";
import { AgentControlProposalCard } from "../agent-control/AgentControlProposalCard";
import type { AgentControlDecisions } from "../agent-control/useAgentControlDecisions";
import { planSteps } from "./deck.logic";
import { Act, Ask, AskTag, DeckButton, Fold } from "./deckParts";

export function ControlAsk(props: {
  readonly environmentId: EnvironmentId;
  readonly proposal: AgentControlProposalView;
  readonly decisions: AgentControlDecisions;
  readonly getThreadTitle: (id: ThreadId) => string | undefined;
}) {
  const { environmentId, proposal, decisions, getThreadTitle } = props;
  const executor = useAgentControlClientExecutor();
  const [details, setDetails] = useState(false);
  const model = buildAgentControlProposalCardModel(proposal, getThreadTitle);
  const offers = agentControlCardDecisions(model, executor?.canExecute ?? null);
  const submitting = decisions.submittingIds.includes(proposal.proposalId);
  const error = decisions.decisionErrorsById[proposal.proposalId] ?? null;
  const disabled = submitting || decisions.disabledReason !== null;
  const why = decisions.disabledReason ?? undefined;
  return (
    <Ask
      kind="control"
      label={`${model.actionLabel}: ${model.targetLabel}`}
      icon={<MessageCircleIcon aria-hidden />}
      who="This chat"
      state="is waiting"
      title={
        <>
          <span>{model.actionLabel}?</span>
          {model.isDestructive || model.warningLabel !== null ? (
            <AskTag tone="am">{model.isDestructive ? "Destructive" : "High risk"}</AskTag>
          ) : null}
        </>
      }
    >
      <p className="deck-sub">{model.targetLabel}</p>
      {details ? null : (
        // What approving does on its target, and the setup command it runs, verbatim.
        <div className="-mx-3 -my-1 empty:hidden">
          {model.requiresClientExecutor ? (
            <AgentControlClientExecutionPreview
              executor={executor}
              environmentId={environmentId}
              proposal={proposal}
              enabled={offers.canApprove}
              variant="row"
            />
          ) : null}
          <AgentControlPlanFacts facts={model.keyFacts} variant="row" />
        </div>
      )}
      <div className="deck-buttons">
        {offers.canApprove ? (
          <DeckButton
            look="primary"
            disabled={disabled}
            title={why}
            onClick={() => decisions.decide(proposal, "accept")}
          >
            Approve
          </DeckButton>
        ) : null}
        <DeckButton
          disabled={disabled}
          title={why}
          onClick={() => decisions.decide(proposal, "reject")}
        >
          Reject
        </DeckButton>
        {offers.offersUpdate ? (
          <DeckButton onClick={() => useSettingsDialogStore.getState().openSettings("updates")}>
            Update Ryco
          </DeckButton>
        ) : null}
        <DeckButton
          look="quiet"
          aria-expanded={details}
          onClick={() => setDetails((open) => !open)}
        >
          Details
        </DeckButton>
        {offers.approveUnavailableLabel !== null ? (
          <AskTag>{offers.approveUnavailableLabel}</AskTag>
        ) : null}
        {error !== null ? (
          <AskTag tone="bad" role="alert">
            {error}
          </AskTag>
        ) : null}
      </div>
      <Fold open={details}>
        <AgentControlProposalCard
          model={model}
          proposal={proposal}
          environmentId={environmentId}
          getThreadTitle={getThreadTitle}
          isSubmitting={submitting}
          decisionError={null}
          disabledReason={decisions.disabledReason}
          onAccept={() => decisions.decide(proposal, "accept")}
          onReject={() => decisions.decide(proposal, "reject")}
          showDecisions={false}
        />
      </Fold>
    </Ask>
  );
}

/** The plan itself stands in the timeline; the composer's own button implements or refines it. */
export function PlanAsk({ markdown }: { readonly markdown: string }) {
  const [open, setOpen] = useState(false);
  const title = proposedPlanTitle(markdown);
  const steps = planSteps(markdown);
  return (
    <Ask
      kind="plan"
      label="Plan ready"
      icon={<MessageCircleIcon aria-hidden />}
      who="This chat"
      state="can wait"
      tight
      title={
        <>
          <span>{title ? `The plan is ready: ${title}` : "The plan is ready."}</span>
          {steps.length > 0 ? (
            <Act aria-expanded={open} onClick={() => setOpen((value) => !value)}>
              Steps
              <ChevronRightIcon aria-hidden className="deck-chevron" />
            </Act>
          ) : null}
        </>
      }
    >
      {steps.length > 0 ? (
        <Fold open={open}>
          <div className="deck-steps">
            {steps.map((step, index) => (
              <div key={index}>
                <span>{step}</span>
              </div>
            ))}
          </div>
        </Fold>
      ) : null}
    </Ask>
  );
}
