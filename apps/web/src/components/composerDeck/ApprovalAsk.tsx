// FILE: ApprovalAsk.tsx
// Purpose: An approval on the deck: what would run, and Allow once, Deny or something else.
// Layer: Composer
// Exports: ApprovalAsk

import {
  APPROVAL_REASON_LABEL,
  pendingApprovalOffersAcceptForSession,
  pendingApprovalOriginLabel,
  pendingApprovalReason,
  type PendingApproval,
} from "@ryco/client-runtime/state/session";
import type { EnvironmentId, ProviderApprovalDecision } from "@ryco/contracts";
import { ChevronRightIcon, EllipsisIcon } from "lucide-react";
import { useState, type ReactNode } from "react";

import { useApprovalAvailability } from "../chat/ComposerPendingApprovalActions";
import { pendingApprovalSummaryLabel } from "../chat/ComposerPendingApprovalPanel";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { useAim, type AskPlace } from "./askTarget";
import type { DeckApprovals } from "./composerDeckContext";
import { Act, Ask, AskTag, DeckButton, Fold } from "./deckParts";

/** What is asked, in the reader's words. */
function approvalQuestion(approval: PendingApproval): string {
  switch (approval.requestKind) {
    case "command":
      return "Run this command?";
    case "file-read":
      return "Read this file?";
    default:
      return "Change these files?";
  }
}

export function ApprovalAsk(props: {
  readonly place: AskPlace;
  /** The environment the approval belongs to. */
  readonly environmentId: EnvironmentId;
  readonly approval: PendingApproval;
  readonly responding: boolean;
  readonly onRespond: DeckApprovals["onRespond"];
  /** Offered where a message can take the approval's place. */
  readonly canRedirect: boolean;
  readonly icon: ReactNode;
  readonly who: string;
  readonly error?: string | null;
}) {
  const { approval, place } = props;
  const { allowed, unavailableReason } = useApprovalAvailability(props.environmentId);
  const { aim } = useAim(place, approval.requestId);
  const [reasonOpen, setReasonOpen] = useState(false);
  const question = approvalQuestion(approval);
  const origin = pendingApprovalOriginLabel(approval);
  const reason = pendingApprovalReason(approval);
  const settled = approval.responseState !== undefined && approval.responseState !== "retryable";
  const disabled = props.responding || settled || !allowed;
  const why = unavailableReason ?? undefined;
  const respond = (decision: ProviderApprovalDecision) =>
    void props.onRespond(approval.requestId, decision, approval.approvalIdentity);
  const status =
    approval.responseState === "uncertain"
      ? "Delivery outcome is unknown. Waiting for provider settlement; do not resend."
      : approval.responseState === "submitting"
        ? "Decision submitted. Waiting for provider settlement."
        : unavailableReason;
  return (
    <Ask
      kind="approval"
      label={question}
      icon={props.icon}
      who={props.who}
      state="is waiting"
      title={question}
    >
      <p role="alert" className="sr-only">
        {pendingApprovalSummaryLabel(approval)}
      </p>
      {origin ? (
        <p className="deck-sub" data-testid="pending-approval-origin">
          {origin}
        </p>
      ) : null}
      {approval.detail ? (
        <code className="deck-command" data-testid="pending-approval-detail">
          {approval.detail}
        </code>
      ) : null}
      <div className="deck-buttons" data-testid="approval-card-actions">
        <DeckButton
          look="primary"
          disabled={disabled}
          title={why}
          onClick={() => respond("accept")}
        >
          Allow once
        </DeckButton>
        <DeckButton disabled={disabled} title={why} onClick={() => respond("decline")}>
          Deny
        </DeckButton>
        {props.canRedirect ? (
          <DeckButton look="quiet" disabled={disabled} onClick={() => aim("approval", question)}>
            Do something else
          </DeckButton>
        ) : null}
        <Menu>
          <MenuTrigger
            render={
              <DeckButton
                look="quiet"
                aria-label="More approval actions"
                disabled={disabled}
                title={why}
              />
            }
          >
            <EllipsisIcon aria-hidden />
          </MenuTrigger>
          <MenuPopup align="end" side="top">
            {pendingApprovalOffersAcceptForSession(approval) ? (
              <MenuItem disabled={disabled} onClick={() => respond("acceptForSession")}>
                Always allow this session
              </MenuItem>
            ) : null}
            <MenuItem variant="destructive" disabled={disabled} onClick={() => respond("cancel")}>
              Cancel turn
            </MenuItem>
          </MenuPopup>
        </Menu>
        {status ? <AskTag role="status">{status}</AskTag> : null}
        {props.error ? (
          <AskTag tone="bad" role="alert">
            {props.error}
          </AskTag>
        ) : null}
      </div>
      {reason ? (
        <div className="-mt-1 -mb-1 -ml-2.5">
          <Act aria-expanded={reasonOpen} onClick={() => setReasonOpen((open) => !open)}>
            {APPROVAL_REASON_LABEL}
            <ChevronRightIcon aria-hidden className="deck-chevron" />
          </Act>
          <Fold open={reasonOpen}>
            <p className="pt-1 pl-2.5 whitespace-pre-wrap wrap-break-word text-muted-foreground select-text">
              {reason}
            </p>
          </Fold>
        </div>
      ) : null}
    </Ask>
  );
}
