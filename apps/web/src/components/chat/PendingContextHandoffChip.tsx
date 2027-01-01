import { FORK_ORIGIN_COPY } from "@ryco/client-runtime/state/session";
import type { ContextHandoffEndpointSnapshot } from "@ryco/contracts";
import { ArrowLeftRightIcon, ArrowRightIcon, GitForkIcon, XIcon } from "lucide-react";
import { memo } from "react";

import {
  ContextHandoffEndpointLabel,
  contextHandoffEndpointAccessibleLabel,
} from "./ContextHandoffEndpointLabel";

export const PendingContextHandoffChip = memo(function PendingContextHandoffChip(props: {
  source: ContextHandoffEndpointSnapshot;
  target: ContextHandoffEndpointSnapshot;
  /** Goes back to the model the chat runs on, before anything is sent. */
  onCancel: () => void;
}) {
  const cancelLabel = `Cancel handoff and keep ${props.source.modelDisplayName ?? props.source.modelSlug}`;
  const accessibleLabel = `Next message will hand off context from ${contextHandoffEndpointAccessibleLabel(props.source)} to ${contextHandoffEndpointAccessibleLabel(props.target)}`;

  return (
    <div
      data-pending-context-handoff="true"
      data-pending-context-handoff-source={props.source.providerInstanceId}
      data-pending-context-handoff-target={props.target.providerInstanceId}
      className="composer-handoff selection-glass-surface inline-flex min-w-0 max-w-full items-center rounded-full border py-0.5 pr-0.5 pl-2.5 text-[11px] leading-4 text-muted-foreground shadow-sm"
    >
      <div
        role="status"
        aria-label={accessibleLabel}
        title={accessibleLabel}
        className="flex min-w-0 items-center gap-1.5"
      >
        <ArrowLeftRightIcon className="size-3.5 shrink-0" aria-hidden />
        <span className="shrink-0 font-medium">Next message hands off context</span>
        <span className="text-muted-foreground/45" aria-hidden>
          ·
        </span>
        <ContextHandoffEndpointLabel endpoint={props.source} className="max-w-32 sm:max-w-44" />
        <ArrowRightIcon className="size-3.5 shrink-0 text-muted-foreground/55" aria-hidden />
        <ContextHandoffEndpointLabel
          endpoint={props.target}
          className="max-w-32 font-medium text-foreground/85 sm:max-w-44"
        />
      </div>
      <button
        type="button"
        aria-label={cancelLabel}
        title={cancelLabel}
        className="ml-1 grid size-5 shrink-0 cursor-pointer place-items-center rounded-full outline-none transition-colors hover:bg-foreground/10 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/70"
        onClick={props.onCancel}
      >
        <XIcon className="size-3" aria-hidden />
      </button>
    </div>
  );
});

/** A handoff fork's first send delivers its inherited conversation to a fresh session. */
export const PendingForkHandoffChip = memo(function PendingForkHandoffChip() {
  const label = FORK_ORIGIN_COPY.handoffPending;
  return (
    <div
      role="status"
      aria-label={label}
      title={label}
      data-pending-fork-handoff="true"
      className="selection-glass-surface inline-flex min-w-0 max-w-full items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] leading-4 text-muted-foreground shadow-sm"
    >
      <GitForkIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="min-w-0 truncate font-medium">{label}</span>
    </div>
  );
});
