import { type MouseEvent, use, useEffect, useId, useRef, useState } from "react";

import { cn } from "../../lib/utils";
import { TooltipTrigger } from "../ui/tooltip";
import { inboxPullRequestVariant } from "./inboxPullRequestState";
import type { InboxPullRequest } from "./inboxPullRequests";
import { InboxHintContext } from "./InboxRowHint";
import { groupInboxPullRequests, summarizeInboxPullRequests } from "./inboxPullRequestTally.logic";

/** How long the pointer rests on the counts before their list opens. */
const LIST_DELAY_MS = 260;
/** Long enough to cross the gap into the list. */
const LIST_CLOSE_DELAY_MS = 200;

/**
 * A thread with several change requests: one colored icon and count per status,
 * open first. Resting on it (or clicking it) lists them; the status under the
 * pointer stands out in the list.
 */
export function InboxPullRequestTally(props: {
  readonly requests: readonly InboxPullRequest[];
  readonly shortName: string;
  readonly providerName: string;
  readonly onOpenInApp?: ((pr: InboxPullRequest) => void) | undefined;
}) {
  const context = use(InboxHintContext);
  const id = useId();
  const [highlight, setHighlight] = useState<string | null>(null);
  const takeOver = useRef<ReturnType<typeof setTimeout> | null>(null);
  const cancelTakeOver = () => {
    if (takeOver.current !== null) clearTimeout(takeOver.current);
    takeOver.current = null;
  };
  useEffect(() => cancelTakeOver, []);

  const groups = groupInboxPullRequests(props.requests);
  const counts = groups.map(({ kind, requests }) => {
    const { Icon, inlineClassName } = inboxPullRequestVariant(requests[0]!);
    return (
      <span
        key={kind}
        className={cn("inline-flex items-center gap-0.5", inlineClassName)}
        onPointerEnter={() => setHighlight(kind)}
      >
        <Icon aria-hidden className="size-[11px]" />
        <span>{requests.length}</span>
      </span>
    );
  });
  const attributes = {
    "aria-label": summarizeInboxPullRequests(groups, props.shortName),
    className:
      "relative inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-sm text-[11px] font-medium tabular-nums after:absolute after:-inset-x-1 after:-inset-y-0.5 after:-z-10 after:rounded-md hover:after:bg-sidebar-accent data-popup-open:after:bg-sidebar-accent isolate",
    "data-testid": "inbox-pr-tally",
    role: "img",
  } as const;
  if (!context) return <span {...attributes}>{counts}</span>;

  const { disabled, previewHandle, pullRequestsHandle } = context;
  const openList = () => {
    cancelTakeOver();
    previewHandle.close();
    pullRequestsHandle.open(id);
  };
  return (
    <TooltipTrigger
      closeDelay={LIST_CLOSE_DELAY_MS}
      closeOnClick={false}
      delay={LIST_DELAY_MS}
      // While the row card is open, crossing the counts on the way into it must
      // not close it; only resting on them trades the card for the list.
      disabled={disabled}
      handle={pullRequestsHandle}
      id={id}
      payload={{
        requests: props.requests,
        highlight,
        shortName: props.shortName,
        providerName: props.providerName,
        onOpenInApp: props.onOpenInApp,
        onClose: () => pullRequestsHandle.close(),
      }}
      render={<span {...attributes} />}
      onClick={(event: MouseEvent) => {
        // The counts sit inside the row's open-thread button.
        event.preventDefault();
        event.stopPropagation();
        openList();
      }}
      onPointerEnter={(event) => {
        cancelTakeOver();
        if (disabled && event.pointerType === "mouse") {
          takeOver.current = setTimeout(openList, LIST_DELAY_MS);
        }
      }}
      onPointerLeave={() => {
        cancelTakeOver();
        setHighlight(null);
      }}
    >
      {counts}
    </TooltipTrigger>
  );
}
