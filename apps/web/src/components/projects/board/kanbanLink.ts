import { issueRefKey } from "@ryco/client-runtime/state/issues";
import { isProjectChangeRequestLink } from "@ryco/client-runtime/state/tasks";
import { checkoutRepositoryKey } from "@ryco/shared/git";
import { ISSUES_ROUTE_PATH } from "~/issuesRoute";
import type { ProjectCheckoutOption } from "~/projectCheckouts.logic";
import { buildPullRequestLocation } from "~/pullRequestsRoute";
import type { cardLink } from "./kanbanModel";

export type CardLink = NonNullable<ReturnType<typeof cardLink>>;

/** A copied board can include the same number from unrelated repositories.
 * Keep unmatched (and arbitrary Jira site) URLs on the external host. */
export function kanbanLinkLocation(
  checkout: Pick<ProjectCheckoutOption, "environmentId" | "projectId" | "repositoryRemoteUrl">,
  link: CardLink,
) {
  if (
    link.kind === "workItem" ||
    !isProjectChangeRequestLink(link, checkoutRepositoryKey(checkout.repositoryRemoteUrl))
  )
    return null;
  const { environmentId, projectId } = checkout;
  if (link.kind === "pr")
    return buildPullRequestLocation({ environmentId, projectId, number: link.number });
  return {
    to: ISSUES_ROUTE_PATH,
    search: {
      env: environmentId,
      project: projectId,
      issue: issueRefKey({ tracker: "github", key: String(link.number) }),
    },
  } as const;
}
