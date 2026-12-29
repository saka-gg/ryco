import {
  pendingApprovalOffersAcceptForSession,
  pendingApprovalOriginLabel,
} from "@ryco/client-runtime/state/session";
import { type ReactNode, useState } from "react";

import { useThreadPendingRequests } from "../../hooks/useThreadPendingRequests";
import { ComposerPendingApprovalActions } from "../chat/ComposerPendingApprovalActions";
import { pendingApprovalSummaryLabel } from "../chat/ComposerPendingApprovalPanel";
import { DeviceIcon } from "../DeviceIcon";
import { Button } from "../ui/button";
import { inboxAttentionDetail } from "./inboxRowPresentation";
import type { InboxSidebarRow } from "./inboxSidebarModel";

/** Questions shown before "more". */
const SHOWN_LIMIT = 3;

type OpenRow = (row: InboxSidebarRow) => void;

function NeedsYouCard(props: {
  readonly row: InboxSidebarRow;
  readonly onOpenRow: OpenRow;
  readonly detail: ReactNode;
  readonly actions: ReactNode;
}) {
  const { row } = props;
  return (
    <li
      className="rounded-lg border border-warning/30 bg-warning/6 px-2.5 py-2"
      data-testid="inbox-needs-you-card"
    >
      <button
        type="button"
        className="flex w-full min-w-0 items-center gap-1.5 rounded text-left text-[11px] leading-4 text-muted-foreground outline-hidden hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
        title={`Open ${row.title}`}
        onClick={() => props.onOpenRow(row)}
      >
        <DeviceIcon
          environmentId={row.environmentId}
          label={row.machineLabel}
          className="size-3 shrink-0"
        />
        <span className="min-w-0 truncate">{row.title}</span>
        {row.spansMachines ? (
          <span className="ml-auto max-w-[40%] shrink-0 truncate text-muted-foreground/70">
            {row.machineLabel}
          </span>
        ) : null}
      </button>
      <div className="mt-1 text-xs leading-4 text-sidebar-foreground">{props.detail}</div>
      <div className="mt-2 flex flex-wrap items-center justify-end gap-1.5">{props.actions}</div>
    </li>
  );
}

function OpenButton(props: {
  readonly row: InboxSidebarRow;
  readonly label: string;
  readonly onOpenRow: OpenRow;
}) {
  return (
    <Button
      size="xs"
      variant="outline"
      aria-label={`${props.label}: ${props.row.title}`}
      onClick={() => props.onOpenRow(props.row)}
    >
      {props.label}
    </Button>
  );
}

/** A thread that waits for an approval or an answer. */
function RequestCard(props: { readonly row: InboxSidebarRow; readonly onOpenRow: OpenRow }) {
  const { row } = props;
  const pending = useThreadPendingRequests({
    environmentId: row.environmentId,
    threadId: row.threadId,
    waiting: true,
  });
  const error = pending.error ? (
    <p role="alert" className="mt-1 text-destructive-foreground">
      {pending.error}
    </p>
  ) : null;
  const approval = pending.approvals[0];
  if (approval) {
    const origin = pendingApprovalOriginLabel(approval);
    const undecided =
      approval.responseState === undefined || approval.responseState === "retryable";
    return (
      <NeedsYouCard
        row={row}
        onOpenRow={props.onOpenRow}
        detail={
          <>
            <p className="font-medium">
              {origin ?? pendingApprovalSummaryLabel(approval)}
              {pending.approvals.length > 1 ? (
                <span className="font-normal text-muted-foreground">
                  {` · 1 of ${pending.approvals.length}`}
                </span>
              ) : null}
            </p>
            {approval.detail ? (
              // Scrolls instead of cutting off: what is allowed must be readable here.
              <p className="mt-1 max-h-24 overflow-y-auto overscroll-contain rounded bg-sidebar-accent/60 px-1.5 py-1 font-mono text-[11px] leading-4 break-words whitespace-pre-wrap select-text">
                {approval.detail}
              </p>
            ) : null}
            {undecided ? null : (
              <p role="status" className="mt-1 text-muted-foreground">
                {approval.responseState === "uncertain"
                  ? "Delivery is unconfirmed. Do not send it again."
                  : "Sent. Waiting for the agent."}
              </p>
            )}
            {error}
          </>
        }
        actions={
          <ComposerPendingApprovalActions
            key={approval.requestId}
            environmentId={row.environmentId}
            requestId={approval.requestId}
            approvalIdentity={approval.approvalIdentity}
            isResponding={
              !undecided || pending.actions.respondingRequestIds.includes(approval.requestId)
            }
            layout="card"
            acceptForSessionOffered={pendingApprovalOffersAcceptForSession(approval)}
            onRespondToApproval={pending.actions.respondToApproval}
          />
        }
      />
    );
  }
  const question = pending.inputs[0]?.questions[0];
  const more = (pending.inputs[0]?.questions.length ?? 0) - 1;
  return (
    <NeedsYouCard
      row={row}
      onOpenRow={props.onOpenRow}
      detail={
        <>
          <p className="line-clamp-4 break-words">
            {question?.question ?? inboxAttentionDetail(row)}
          </p>
          {more > 0 ? (
            <p className="text-muted-foreground">{`and ${more} more ${more === 1 ? "question" : "questions"}`}</p>
          ) : null}
          {error}
        </>
      }
      actions={
        <OpenButton
          row={row}
          label={row.attention === "approval" ? "Open" : "Answer"}
          onOpenRow={props.onOpenRow}
        />
      }
    />
  );
}

/**
 * Every question the listed threads wait on, above the list, so none is missed inside a group.
 * Approvals are answered here; written answers and plans open their thread.
 *
 * Cards keep the order they arrived in, and the second click of a double click is dropped, so a
 * card that moves up never takes a press meant for the one before it.
 */
export function InboxNeedsYou(props: {
  readonly rows: ReadonlyArray<InboxSidebarRow>;
  readonly onOpenRow: OpenRow;
}) {
  const [order, setOrder] = useState<ReadonlyArray<string>>([]);
  const [showAll, setShowAll] = useState(false);
  const rowByKey = new Map(props.rows.map((row) => [row.key, row]));
  const kept = order.filter((key) => rowByKey.has(key));
  const next = [...kept, ...[...rowByKey.keys()].filter((key) => !kept.includes(key))];
  if (next.length !== order.length || next.some((key, index) => key !== order[index])) {
    setOrder(next);
  }
  if (next.length === 0) return null;
  const shown = showAll ? next : next.slice(0, SHOWN_LIMIT);
  const folded = next.length - SHOWN_LIMIT;
  return (
    <section
      aria-labelledby="inbox-needs-you"
      className="px-0.5 pb-3"
      data-testid="inbox-needs-you"
      onClickCapture={(event) => {
        if (event.detail > 1) {
          event.preventDefault();
          event.stopPropagation();
        }
      }}
    >
      <div className="flex items-center gap-2 px-2 py-1.5">
        <h2
          id="inbox-needs-you"
          className="text-[10px] font-semibold uppercase tracking-[0.08em] text-warning-foreground"
        >
          Needs you
        </h2>
        <span className="text-[10px] tabular-nums text-muted-foreground/60">{next.length}</span>
      </div>
      <ul className="space-y-1.5">
        {shown.map((key) => {
          const row = rowByKey.get(key)!;
          return row.attention === "plan" ? (
            <NeedsYouCard
              key={key}
              row={row}
              onOpenRow={props.onOpenRow}
              detail={inboxAttentionDetail(row)}
              actions={<OpenButton row={row} label="Review" onOpenRow={props.onOpenRow} />}
            />
          ) : (
            <RequestCard key={key} row={row} onOpenRow={props.onOpenRow} />
          );
        })}
      </ul>
      {folded > 0 ? (
        <button
          type="button"
          aria-expanded={showAll}
          className="mt-1 w-full rounded-md px-2 py-1 text-left text-[11px] text-muted-foreground outline-hidden hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-ring"
          onClick={() => setShowAll((all) => !all)}
        >
          {showAll ? "Show fewer" : `${folded} more`}
        </button>
      ) : null}
    </section>
  );
}
