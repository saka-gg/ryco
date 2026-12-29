import { useState } from "react";

import {
  pullRequestActionsControl,
  pullRequestReviewDraftControl,
  selectPullRequestReviewDraft,
  type PullRequestActionKind,
  type PullRequestActionsControl,
  type PullRequestActionsInput,
  type PullRequestActionsState,
  type PullRequestReviewDraftControl,
  type PullRequestReviewDraftOwner,
} from "@ryco/mobile-core/features/pullRequests/pullRequestActions";

import { readRpcClient } from "../../connection/environmentApi";
import { useConnectionRegistry } from "../../providers/ConnectionRegistryProvider";
import { refreshPullRequestReads } from "../../rpc/pullRequestAtoms";
import { pullRequestReviewDrafts, usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";
import { useReviewedRevision } from "./useReviewedRevision";

export type { PullRequestActionKind, PullRequestActionsControl, PullRequestReviewDraftControl };

const UNTOUCHED: Omit<PullRequestActionsState, "seen"> = {
  method: null,
  deleteBranch: null,
  pending: null,
  error: null,
  notice: null,
};

/**
 * Review, merge and branch update for one pull request (the rules are
 * `pullRequestActionsControl` in @ryco/mobile-core).
 *
 * The review draft is not read here: it changes on every keystroke, and the
 * screen that calls this renders the whole timeline. The review sheet reads it
 * (`usePullRequestReviewDraft`) and hands it to `submitReview`.
 */
export function usePullRequestActions(input: PullRequestActionsInput): PullRequestActionsControl {
  const { driver } = useConnectionRegistry();
  const [state, setState] = useState(UNTOUCHED);
  const { seen, setSeen } = useReviewedRevision(input.detail, input.activity);
  return pullRequestActionsControl(
    input,
    { ...state, seen },
    ({ seen: accepted, ...change }) => {
      if (accepted !== undefined) setSeen(accepted);
      // The same object when nothing changed, so React skips the render (the
      // screen draws the whole timeline).
      setState((current) => {
        const next = { ...current, ...change };
        const same =
          next.method === current.method &&
          next.deleteBranch === current.deleteBranch &&
          next.pending === current.pending &&
          next.error === current.error &&
          next.notice === current.notice;
        return same ? current : next;
      });
    },
    {
      drafts: pullRequestReviewDrafts,
      readClient: readRpcClient,
      readConnection: (environmentId) => driver.supervisor.read(environmentId),
      refreshReads: refreshPullRequestReads,
    },
  );
}

/**
 * The review being written, for the review sheet alone: it subscribes to the
 * draft, so a keystroke re-renders the sheet and nothing behind it.
 */
export function usePullRequestReviewDraft(
  control: PullRequestReviewDraftOwner,
): PullRequestReviewDraftControl {
  const access = usePullRequestReviewDrafts(
    (state) => selectPullRequestReviewDraft(state, control).access,
  );
  const draft = usePullRequestReviewDrafts(
    (state) => selectPullRequestReviewDraft(state, control).draft,
  );
  return pullRequestReviewDraftControl(control, { access, draft }, pullRequestReviewDrafts);
}
