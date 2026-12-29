import {
  resolveStateBadgeVariant,
  type StateBadgeVariant,
} from "../sourceControl/stateBadgeVariants";
import type { InboxPullRequest } from "./inboxPullRequests";

/** A change request's shared state look, plus its text color without a box. */
export function inboxPullRequestVariant(
  pr: Pick<InboxPullRequest, "state" | "isDraft">,
): StateBadgeVariant & { readonly inlineClassName: string } {
  const variant = resolveStateBadgeVariant({ kind: "pr", state: pr.state, isDraft: pr.isDraft });
  return {
    ...variant,
    inlineClassName:
      variant.tone === "violet" ? "text-violet-600 dark:text-violet-400" : variant.textClassName,
  };
}
