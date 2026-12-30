import type { StateBadgeKind } from "../sourceControl/stateBadgeVariants";
import { inboxPullRequestVariant } from "./inboxPullRequestState";
import type { InboxPullRequest } from "./inboxPullRequests";

/** What still needs someone comes first, what is done last. */
const KIND_ORDER: readonly StateBadgeKind[] = [
  "pr-open",
  "pr-draft",
  "pr-unknown",
  "pr-closed",
  "pr-merged",
];

export interface InboxPullRequestGroup {
  readonly kind: StateBadgeKind;
  readonly label: string;
  /** Newest first. */
  readonly requests: readonly InboxPullRequest[];
}

export function groupInboxPullRequests(
  requests: readonly InboxPullRequest[],
): readonly InboxPullRequestGroup[] {
  return KIND_ORDER.flatMap((kind) => {
    const members = requests.filter((pr) => inboxPullRequestVariant(pr).kind === kind);
    if (members.length === 0) return [];
    return {
      kind,
      label: inboxPullRequestVariant(members[0]!).label ?? "Unknown",
      requests: members.toSorted((left, right) => right.number - left.number),
    };
  });
}

/** "2 open · 5 merged" */
export function describeInboxPullRequestGroups(
  groups: readonly InboxPullRequestGroup[],
  separator = " · ",
): string {
  return groups
    .map(({ label, requests }) => `${requests.length} ${label.toLowerCase()}`)
    .join(separator);
}

/** "7 PRs: 2 open, 5 merged" */
export function summarizeInboxPullRequests(
  groups: readonly InboxPullRequestGroup[],
  shortName: string,
): string {
  const total = groups.reduce((sum, group) => sum + group.requests.length, 0);
  return `${total} ${shortName}s: ${describeInboxPullRequestGroups(groups, ", ")}`;
}

/**
 * Every change request the row speaks for: the thread's own with its live
 * state, then the rest of its workspace's. The loaded stack knows its layers'
 * states before the stored links do.
 */
export function resolveInboxRowPullRequests(input: {
  readonly own: InboxPullRequest | null;
  readonly others: readonly InboxPullRequest[];
  /** The thread's own change request and its stack, from its loaded detail. */
  readonly loaded: readonly InboxPullRequest[];
}): readonly InboxPullRequest[] {
  const { own } = input;
  if (!own) return [];
  const loaded = new Map(input.loaded.map((pr) => [pr.number, pr]));
  return [own, ...input.others.filter((pr) => pr.number !== own.number)].map(
    (pr) => loaded.get(pr.number) ?? pr,
  );
}
