import { cn } from "../../lib/utils";
import { openInboxPullRequest } from "./InboxPullRequestBadges";
import { inboxPullRequestVariant } from "./inboxPullRequestState";
import {
  describeInboxPullRequestGroups,
  groupInboxPullRequests,
} from "./inboxPullRequestTally.logic";
import type { InboxPullRequestListPayload } from "./InboxRowHint";

/** The list behind a row's change request counts. */
export function InboxPullRequestList({
  payload,
}: {
  readonly payload: InboxPullRequestListPayload;
}) {
  const { highlight, onOpenInApp, providerName, shortName } = payload;
  const groups = groupInboxPullRequests(payload.requests);
  return (
    <div className="-mx-1 w-[18.875rem] text-left" data-testid="inbox-pr-list">
      <div className="flex justify-between gap-3 px-1.5 pt-0.5 pb-1 text-[11px] leading-4 text-muted-foreground">
        <span>{`${payload.requests.length} ${shortName}s`}</span>
        <span>{describeInboxPullRequestGroups(groups)}</span>
      </div>
      <ul className="max-h-60 overflow-y-auto overscroll-contain">
        {groups.flatMap(({ kind, label, requests }) =>
          requests.map((pr) => {
            const { Icon, inlineClassName } = inboxPullRequestVariant(pr);
            const canOpen = onOpenInApp !== undefined || pr.url !== undefined;
            return (
              <li key={pr.number}>
                <a
                  aria-label={`${shortName} #${pr.number} · ${label}${pr.title ? ` · ${pr.title}` : ""}`}
                  className={cn(
                    "grid grid-cols-[13px_auto_minmax(0,1fr)] items-center gap-1.5 rounded-sm px-1.5 py-1 text-xs leading-4 outline-hidden transition-opacity duration-(--app-motion-duration-chip) motion-reduce:transition-none",
                    canOpen &&
                      "cursor-pointer hover:bg-accent hover:text-accent-foreground focus-visible:bg-accent",
                    highlight !== null && highlight !== kind && "opacity-40",
                  )}
                  title={
                    onOpenInApp && pr.url
                      ? `${pr.title ?? label}\n⌘-click opens ${providerName}`
                      : pr.title
                  }
                  {...(pr.url ? { href: pr.url } : {})}
                  {...(canOpen
                    ? {
                        onClick: (event) => {
                          openInboxPullRequest(event, pr, onOpenInApp);
                          payload.onClose();
                        },
                      }
                    : {})}
                >
                  <Icon aria-hidden className={cn("size-[13px]", inlineClassName)} />
                  <span className="tabular-nums text-muted-foreground">#{pr.number}</span>
                  <span className="truncate">{pr.title ?? label}</span>
                </a>
              </li>
            );
          }),
        )}
      </ul>
    </div>
  );
}
