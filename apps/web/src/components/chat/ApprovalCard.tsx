import { memo, useEffect, useState, type ReactNode } from "react";
import type { ApprovalRequestId, EnvironmentId, ProviderApprovalDecision } from "@ryco/contracts";
import {
  APPROVAL_REASON_LABEL,
  pendingApprovalOffersAcceptForSession,
  pendingApprovalOriginLabel,
  pendingApprovalReason,
} from "@ryco/client-runtime/state/session";
import { ExpandIcon } from "lucide-react";

import { type PendingApproval } from "../../session-logic";
import { usePresentationTier } from "../../hooks/usePresentationTier";
import { Button } from "../ui/button";
import { DisclosureChevron } from "../ui/DisclosureChevron";
import { DisclosureRegion } from "../ui/DisclosureRegion";
import {
  MobileSheet,
  MobileSheetDescription,
  MobileSheetFooter,
  MobileSheetHeader,
  MobileSheetPanel,
  MobileSheetTitle,
} from "../mobile/MobileSheet";
import { DISCLOSURE_CLEANUP_BUFFER_MS, DISCLOSURE_TRANSITION_MS } from "../../lib/disclosureMotion";
import { ComposerPendingApprovalActions } from "./ComposerPendingApprovalActions";
import {
  ComposerPendingApprovalPanel,
  pendingApprovalSummaryLabel,
} from "./ComposerPendingApprovalPanel";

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

/** One question, what it is about, and the answers. */
function ApprovalQuestion(props: {
  readonly approval: PendingApproval;
  readonly pendingCount: number;
  readonly children: ReactNode;
}) {
  const { approval, pendingCount } = props;
  const origin = pendingApprovalOriginLabel(approval);
  const reason = pendingApprovalReason(approval);
  // Keyed by request so the next approval starts collapsed.
  const [reasonOpenFor, setReasonOpenFor] = useState<ApprovalRequestId | null>(null);
  const reasonOpen = reasonOpenFor === approval.requestId;
  const status =
    approval.responseState === "uncertain"
      ? "Delivery outcome is unknown. Waiting for provider settlement; do not resend."
      : approval.responseState === "submitting"
        ? "Decision submitted. Waiting for provider settlement."
        : null;
  return (
    <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 pt-[13px] pr-3.5 pb-3 pl-4">
      <div className="min-w-[210px] flex-1 text-sm leading-[21px]">
        <p>
          {approvalQuestion(approval)}
          {pendingCount > 1 ? (
            <span className="ml-2 text-xs text-muted-foreground tabular-nums">
              1 of {pendingCount}
            </span>
          ) : null}
        </p>
        {approval.detail ? (
          <code
            data-testid="pending-approval-detail"
            className="block max-h-[min(10rem,20dvh)] overflow-y-auto overscroll-contain whitespace-pre-wrap wrap-anywhere font-mono text-xs leading-[21px] text-muted-foreground select-text"
          >
            {approval.detail}
          </code>
        ) : null}
        {origin ? (
          <p data-testid="pending-approval-origin" className="text-xs text-muted-foreground">
            {origin}
          </p>
        ) : null}
        {status ? (
          <p role="status" className="text-xs text-muted-foreground">
            {status}
          </p>
        ) : null}
        {reason ? (
          <>
            <button
              type="button"
              className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
              aria-expanded={reasonOpen}
              onClick={() => setReasonOpenFor(reasonOpen ? null : approval.requestId)}
            >
              {APPROVAL_REASON_LABEL}
              <DisclosureChevron open={reasonOpen} className="size-3.5" />
            </button>
            <DisclosureRegion open={reasonOpen}>
              <p className="pt-1 whitespace-pre-wrap wrap-break-word text-xs text-muted-foreground select-text">
                {reason}
              </p>
            </DisclosureRegion>
          </>
        ) : null}
      </div>
      <div data-testid="approval-card-actions" className="ml-auto flex items-center gap-2">
        {props.children}
      </div>
    </div>
  );
}

interface ApprovalCardProps {
  /** The environment the approval belongs to; `null` for the routed node. */
  environmentId: EnvironmentId | null;
  approval: PendingApproval;
  pendingCount: number;
  isResponding: boolean;
  onRespondToApproval: (
    requestId: ApprovalRequestId,
    decision: ProviderApprovalDecision,
  ) => Promise<void>;
}

/**
 * The dedicated approval card: scrollable, wrap-safe approval detail plus the
 * single action set, rendered above the composer input on every tier. On the
 * phone tier long detail expands into a bottom sheet pinned above the
 * keyboard inset; while the sheet is open the action set moves into the sheet
 * footer so exactly one set is ever rendered. Arrival is announced through an
 * assertive live region with the bounded summary only. Off the phone tier the
 * card asks in one line, leads with Deny and Allow once and says why the provider asked;
 * typing a message and sending it is the other answer (decline and redirect).
 * Approval semantics, stores, and capability gating are untouched — this
 * component only composes the existing panel and actions.
 */
export const ApprovalCard = memo(function ApprovalCard({
  environmentId,
  approval,
  pendingCount,
  isResponding,
  onRespondToApproval,
}: ApprovalCardProps) {
  const tier = usePresentationTier();
  // Keyed by request id so the expanded sheet never persists across
  // approvals; leaving the phone tier discards it as well, so a tier round
  // trip does not silently reopen it.
  const [expandedRequestId, setExpandedRequestId] = useState<ApprovalRequestId | null>(null);
  const sheetOpen = tier === "phone" && expandedRequestId === approval.requestId;
  if (tier !== "phone" && expandedRequestId !== null) {
    setExpandedRequestId(null);
  }

  const actions = (
    <ComposerPendingApprovalActions
      environmentId={environmentId}
      requestId={approval.requestId}
      approvalIdentity={approval.approvalIdentity}
      isResponding={
        isResponding ||
        (approval.responseState !== undefined && approval.responseState !== "retryable")
      }
      // The frozen phone tier keeps its four inline buttons; elsewhere the explicit decisions
      // lead and the session-wide grant and Cancel turn move into a menu.
      layout={tier === "phone" ? "inline" : "compact"}
      acceptForSessionOffered={pendingApprovalOffersAcceptForSession(approval)}
      onRespondToApproval={onRespondToApproval}
    />
  );

  if (tier !== "phone") {
    return (
      <div data-testid="approval-card">
        <p role="alert" className="sr-only">
          {pendingApprovalSummaryLabel(approval)}
        </p>
        <ApprovalQuestion approval={approval} pendingCount={pendingCount}>
          {actions}
        </ApprovalQuestion>
      </div>
    );
  }

  return (
    <div data-testid="approval-card">
      {/* Assertive announcement of arrival; bounded summary only. */}
      <p role="alert" className="sr-only">
        {pendingApprovalSummaryLabel(approval)}
      </p>
      <ComposerPendingApprovalPanel approval={approval} pendingCount={pendingCount} />
      {approval.detail ? (
        <div className="px-4 pb-1 sm:px-5">
          <Button
            size="sm"
            variant="ghost"
            className="min-h-11 text-muted-foreground"
            onClick={() => setExpandedRequestId(approval.requestId)}
          >
            <ExpandIcon aria-hidden /> Show full detail
          </Button>
        </div>
      ) : null}
      {sheetOpen ? null : (
        <div
          data-testid="approval-card-actions"
          className="flex flex-wrap items-center justify-end gap-2 px-3 pb-3 sm:px-4"
        >
          {actions}
        </div>
      )}
      <MobileSheet
        open={sheetOpen}
        onOpenChange={(nextOpen) => {
          if (!nextOpen) setExpandedRequestId(null);
        }}
        label="Approval detail"
      >
        <MobileSheetHeader>
          <MobileSheetTitle>{pendingApprovalSummaryLabel(approval)}</MobileSheetTitle>
          {pendingCount > 1 ? (
            <MobileSheetDescription>1/{pendingCount} pending approvals</MobileSheetDescription>
          ) : (
            <MobileSheetDescription className="sr-only">
              Full approval detail
            </MobileSheetDescription>
          )}
        </MobileSheetHeader>
        <MobileSheetPanel>
          <div className="whitespace-pre-wrap wrap-break-word text-sm text-muted-foreground select-text">
            {approval.detail}
          </div>
        </MobileSheetPanel>
        <MobileSheetFooter
          className="flex-row flex-wrap justify-end gap-2"
          data-testid="approval-card-actions"
        >
          {actions}
        </MobileSheetFooter>
      </MobileSheet>
    </div>
  );
});

/** The card opens above the composer's input, and closes over what was answered. */
export function ApprovalCardSlot(
  props: Omit<ApprovalCardProps, "approval"> & { readonly approval: PendingApproval | null },
) {
  const { approval, ...rest } = props;
  // What the slot closes over is the approval it last showed.
  const [shown, setShown] = useState(approval);
  if (approval !== null && approval !== shown) setShown(approval);
  // The first paint is closed, so the card is seen to open.
  const [open, setOpen] = useState(false);
  const present = approval !== null;
  useEffect(() => {
    if (!present) {
      setOpen(false);
      const timeout = window.setTimeout(
        () => setShown(null),
        DISCLOSURE_TRANSITION_MS + DISCLOSURE_CLEANUP_BUFFER_MS,
      );
      return () => window.clearTimeout(timeout);
    }
    const frame = window.requestAnimationFrame(() => setOpen(true));
    return () => window.cancelAnimationFrame(frame);
  }, [present]);
  if (shown === null) return null;
  return (
    <DisclosureRegion open={open && present} still>
      <div className="border-b border-border/65">
        <ApprovalCard {...rest} approval={shown} />
      </div>
    </DisclosureRegion>
  );
}
