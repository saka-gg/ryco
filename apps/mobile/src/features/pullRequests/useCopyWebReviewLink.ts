import {
  buildWebReviewLink,
  type ReviewPosition,
} from "@ryco/client-runtime/state/pull-request-review";
import type { EnvironmentId, ProjectId, SourceControlChangeRequestDetail } from "@ryco/contracts";

import { readEnvironmentSession } from "../../connection/environmentApi";
import { getMobileHostedConfig } from "@ryco/mobile-core/hostedHub/runtimeConfig";
import { useMobileHostedConnectionsStore } from "../../hostedHub/state";
import { copyTextWithHaptic } from "../../lib/copyTextWithHaptic";
import type { MobileQueryResult } from "../../rpc/useMobileQuery";
import type { PullRequestDiffAnchor } from "@ryco/mobile-core/features/pullRequests/model/pullRequestFileReviewModel";

/** No configured web origin or no matching hosted session means no copy action.
 * A local pairing must not leak its project, path or revision into a Hub link. */
export function useCopyWebReviewLink(input: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly number: number | null;
  readonly detail: Pick<
    MobileQueryResult<SourceControlChangeRequestDetail>,
    "data" | "isCurrent" | "liveSession"
  >;
  readonly tab: ReviewPosition["tab"];
  readonly commit?: string | undefined;
  readonly file?: string | undefined;
}): ((anchor?: PullRequestDiffAnchor) => void) | null {
  const { environmentId, projectId, number, detail, tab, commit, file } = input;
  const session = useMobileHostedConnectionsStore((state) =>
    state.selectedNodes.find((node) => node.environmentId === environmentId),
  );
  if (
    !session?.sessionEstablished ||
    !environmentId ||
    !projectId ||
    !number ||
    !detail.isCurrent ||
    !detail.data?.headSha ||
    detail.data.number !== number ||
    !detail.liveSession
  )
    return null;
  const appUrl = getMobileHostedConfig()?.appUrl;
  if (!appUrl) return null;
  const position: ReviewPosition = {
    environmentId,
    projectId,
    number,
    tab,
    commit,
    file,
    headSha: detail.data.headSha,
    baseSha: detail.data.baseSha,
    baseRefName: detail.data.baseRefName,
  };
  const link = buildWebReviewLink(position, appUrl);
  if (!link) return null;
  return (anchor) => {
    if (
      getMobileHostedConfig()?.appUrl !== appUrl ||
      readEnvironmentSession(environmentId) !== detail.liveSession ||
      !useMobileHostedConnectionsStore
        .getState()
        .selectedNodes.some(
          (node) =>
            node.environmentId === environmentId &&
            node.sessionEstablished &&
            node.generation === session.generation,
        )
    )
      return;
    const value = anchor ? buildWebReviewLink({ ...position, ...anchor }, appUrl) : link;
    if (value) copyTextWithHaptic(value, { target: "web review link" });
  };
}
