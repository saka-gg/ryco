import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import {
  buildSubmitReviewInput,
  EMPTY_REVIEW_DRAFT,
  guardDraftTransfer,
  isHeadMovedError,
  resolveChangeRequestRefreshScope,
  reviewDraftKey,
  reviewDraftAccess,
  selectScopedReviewDraft,
  type ChangeRequestNextAction,
  type ChangeRequestRefreshScope,
  type ReviewDraft,
  type TransferReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import type { ChangeRequestHostCapabilities } from "@ryco/shared/changeRequestHostCapabilities";
import type {
  ChangeRequestReviewEvent,
  ChangeRequestUpdateAction,
  ChangeRequestActivity,
  EnvironmentId,
  ProjectId,
  ReviewDraftTarget,
  SourceControlChangeRequestDetail,
  SourceControlChangeRequestMergeMethod,
} from "@ryco/contracts";
import { useState } from "react";

import { readRpcClient } from "../../connection/environmentApi";
import type { NodeSessionRole } from "@ryco/mobile-core/connection/nodeRoleAccess";
import { useConnectionRegistry } from "../../providers/ConnectionRegistryProvider";
import { refreshPullRequestReads } from "../../rpc/pullRequestAtoms";
import {
  buildPullRequestMergeInput,
  buildPullRequestUpdateBranchInput,
  derivePullRequestActions,
  derivePullRequestEdits,
  currentReviewDraftTarget,
  describePullRequestActionError,
  PULL_REQUEST_NOT_READY,
  pullRequestReviewedHead,
  pullRequestReviewEvent,
  type PullRequestActions,
  type PullRequestEdits,
} from "./pullRequestActionsModel";
import {
  describeOutdatedDraftComments,
  splitDraftCommentsByHead,
} from "./pullRequestFileReviewModel";
import { reviewedRevision, type PullRequestFreshness } from "./pullRequestFreshness";
import { useReviewedRevision } from "./useReviewedRevision";
import { usePullRequestReviewDrafts } from "./pullRequestReviewDrafts";

export type PullRequestActionKind = "review" | "merge" | "update-branch" | "update" | "comment";

const CONNECTION_CHANGED = "The connection changed. Reconnect and try again.";

/** Every pull request read of the checkout: a merge or branch update moves its head. */
const CHECKOUT_SCOPE: ChangeRequestRefreshScope = {
  checkout: true,
  detail: false,
  activity: false,
  lists: false,
};

export interface PullRequestActionsControl extends PullRequestActions {
  readonly transfer?: {
    readonly target: ReviewDraftTarget;
    readonly request: TransferReviewDraft;
  };
  readonly pending: PullRequestActionKind | null;
  /** Why the last change failed, until the next one starts. */
  readonly error: string | null;
  /** What the last change did ("Approved", "#42 merged."), until the next one starts. */
  readonly notice: string | null;
  /** The review draft's key; null until the node, checkout and number are known. */
  readonly draftKey: string | null;
  readonly draftTarget: ReviewDraftTarget | null;
  readonly readsStillCurrent: () => boolean;
  /**
   * The head a review is written against and sent for (the one the reader
   * opened with; see `pullRequestReviewedHead`); draft comments written on
   * another head are outdated and are not sent.
   */
  readonly headSha: string | null;
  /** Changes to the account, base or head require explicit acknowledgement. */
  readonly revisionChange: string | null;
  readonly acceptRevision: () => void;
  /** The verdict a review sends for the one picked in the draft. */
  readonly reviewEventFor: (chosen: ChangeRequestReviewEvent | null) => ChangeRequestReviewEvent;
  readonly setMethod: (method: SourceControlChangeRequestMergeMethod) => void;
  /** The "Delete branch after merge" choice; null when it does not apply. */
  readonly deleteBranch: boolean | null;
  readonly setDeleteBranch: (deleteBranch: boolean) => void;
  /** Sends the review written in `draft` (the review sheet's own read of it). */
  readonly submitReview: (
    draft: ReviewDraft,
    onDone: () => void,
    event?: ChangeRequestReviewEvent,
  ) => void;
  readonly runMerge: (onDone: () => void) => void;
  readonly runUpdateBranch: () => void;
  /** Title, description, reviewers and labels the viewer may change, and commenting. */
  readonly edits: PullRequestEdits;
  /** Sends one lifecycle edit (title/body, reviewers, labels). */
  readonly runUpdate: (
    action: ChangeRequestUpdateAction,
    notice: string,
    onDone: () => void,
  ) => void;
  /** Posts a conversation comment. */
  readonly addComment: (body: string, onDone: () => void) => void;
}

type RpcClient = NonNullable<ReturnType<typeof readRpcClient>>;

/**
 * Review, merge and branch update for one pull request on the phone. Every
 * change is refused unless the node takes changes now, and re-checks at send
 * time that the connection it was offered on is still the current one (the
 * same capture the thread screen sends with). After the host accepts, the
 * reads the shared refresh rules name are read again.
 *
 * The review draft is not read here: it changes on every keystroke, and the
 * screen that calls this renders the whole timeline. The review sheet reads it
 * (`usePullRequestReviewDraft`) and hands it to `submitReview`.
 */
export function usePullRequestActions(input: {
  readonly transfer?: {
    readonly allowed: () => boolean;
  };
  readonly projectId: ProjectId | null;
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly detail: SourceControlChangeRequestDetail | null;
  readonly activity: ChangeRequestActivity | null;
  readonly freshness: PullRequestFreshness;
  readonly readsStillCurrent: () => boolean;
  readonly nextAction: ChangeRequestNextAction | null;
  readonly capabilities: ChangeRequestHostCapabilities;
  readonly mutationReady: boolean;
  /** The session's role on the node; undefined while unknown. */
  readonly role: NodeSessionRole | undefined;
  /** Comments in a review the viewer started on the host; they are submitted too. */
  readonly hostPendingComments: number;
}): PullRequestActionsControl {
  const { environmentId, cwd, number, detail, capabilities, mutationReady } = input;
  const { driver } = useConnectionRegistry();
  const draftKey =
    environmentId !== null && cwd !== null && number !== null
      ? reviewDraftKey({ environmentId, cwd, number })
      : null;
  const [method, setMethod] = useState<SourceControlChangeRequestMergeMethod | null>(null);
  const [deleteBranchChoice, setDeleteBranch] = useState<boolean | null>(null);
  const [pending, setPending] = useState<PullRequestActionKind | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const viewer = input.activity?.viewer ?? null;
  const { revision, seen, setSeen, revisionChange } = useReviewedRevision(detail, input.activity);
  const reviewed = pullRequestReviewedHead(seen?.head ?? null, revision?.head ?? null);
  const blockedReason = !mutationReady
    ? PULL_REQUEST_NOT_READY
    : (input.freshness.message ?? revisionChange);
  const draftTarget = currentReviewDraftTarget({
    projectId: input.projectId,
    cwd,
    number,
    detail,
    activity: input.activity,
    role: input.role,
    current: !blockedReason && input.freshness.state === "current",
  });
  const transferTarget = input.transfer && input.role === "owner" ? draftTarget : null;
  const actions = derivePullRequestActions({
    detail,
    viewer,
    nextAction: input.nextAction,
    capabilities,
    mutationReady,
    role: input.role,
    chosenMethod: method,
  });
  const reviewEventFor = (chosen: ChangeRequestReviewEvent | null) =>
    pullRequestReviewEvent({ capabilities, viewer, chosen });
  const deleteBranchDefault = actions.merge?.deleteBranchDefault ?? null;
  const deleteBranch =
    deleteBranchDefault === null ? null : (deleteBranchChoice ?? deleteBranchDefault);

  /**
   * Sends one change: refused offline or while another is in flight, checked
   * against the connection it was offered on, and followed by the refresh its
   * scope names (the whole checkout when new commits arrived meanwhile).
   */
  const send = <T>(
    kind: PullRequestActionKind,
    perform: (client: RpcClient) => Promise<T>,
    scope: (result: T) => ChangeRequestRefreshScope,
    done: (result: T) => void,
  ) => {
    if (pending !== null || environmentId === null || cwd === null || number === null) return;
    // Read on press, never in render: the compiler would keep a render-time read.
    if (blockedReason !== null || !input.readsStillCurrent()) {
      setError(blockedReason ?? "The review changed. Check the latest details and try again.");
      return;
    }
    const client = readRpcClient(environmentId);
    if (client === null) {
      setError(PULL_REQUEST_NOT_READY);
      return;
    }
    const assertReady = captureReviewedSendReadiness(
      environmentId,
      () => driver.supervisor.read(environmentId),
      CONNECTION_CHANGED,
    );
    setPending(kind);
    setError(null);
    setNotice(null);
    Promise.resolve()
      .then(() => {
        assertReady();
        if (!input.readsStillCurrent()) throw new Error("The review changed. Try again.");
        return perform(client);
      })
      .then(
        (result) => {
          setPending(null);
          refreshPullRequestReads({ environmentId, cwd, number, scope: scope(result) });
          done(result);
        },
        (cause: unknown) => {
          setPending(null);
          setError(describePullRequestActionError(cause));
          if (isHeadMovedError(cause)) {
            refreshPullRequestReads({ environmentId, cwd, number, scope: CHECKOUT_SCOPE });
          }
        },
      );
  };

  const submitReview = (
    draft: ReviewDraft,
    onDone: () => void,
    event?: ChangeRequestReviewEvent,
  ) => {
    if (
      draftKey === null ||
      cwd === null ||
      number === null ||
      actions.review === null ||
      !draftTarget
    )
      return;
    const unchanged = () => {
      const state = usePullRequestReviewDrafts.getState();
      return (
        reviewDraftAccess(state, draftKey, draftTarget) === "ready" &&
        selectScopedReviewDraft(state, draftKey, draftTarget) === draft
      );
    };
    if (!unchanged()) {
      setError("The draft changed. Review it before submitting.");
      return;
    }
    const built = buildSubmitReviewInput(draft, {
      cwd,
      draftTarget,
      transferTarget,
      reference: String(number),
      headSha: reviewed.headSha,
      event: reviewEventFor(event ?? draft.event),
      hostPendingComments: input.hostPendingComments,
    });
    if (!built.ok) {
      setError(built.message);
      return;
    }
    send(
      "review",
      (client) => {
        if (!unchanged()) throw new Error("The draft changed. Review it before submitting.");
        return client.sourceControl.submitChangeRequestReview(built.input);
      },
      () => resolveChangeRequestRefreshScope({ kind: "review" }),
      () => {
        usePullRequestReviewDrafts.getState().clearSubmitted(
          draftKey,
          {
            commentIds: built.commentIds,
            comments: draft.comments,
            summary: built.summary,
            event: built.event,
          },
          draftTarget,
        );
        setNotice(
          built.event === "approve"
            ? "Approved."
            : built.event === "request_changes"
              ? "Changes requested."
              : "Review submitted.",
        );
        onDone();
      },
    );
  };

  const runMerge = (onDone: () => void) => {
    const offered = actions.merge;
    if (offered === null || cwd === null || number === null) return;
    const request = buildPullRequestMergeInput({
      cwd,
      number,
      method: offered.method,
      deleteBranch,
      headSha: reviewed.headSha,
      capabilities,
    });
    send(
      "merge",
      (client) => client.sourceControl.mergeChangeRequest(request),
      () => CHECKOUT_SCOPE,
      (result) => {
        setNotice(
          result.outcome === "enqueued"
            ? `#${number} merges when the queue reaches it.`
            : `#${number} merged.`,
        );
        onDone();
      },
    );
  };

  const runUpdateBranch = () => {
    const offered = actions.updateBranch;
    const headSha = detail?.headSha;
    if (offered === null || headSha === undefined || cwd === null || number === null) return;
    const request = buildPullRequestUpdateBranchInput({
      cwd,
      number,
      method: offered.method,
      headSha,
    });
    send(
      "update-branch",
      (client) => client.sourceControl.updateChangeRequest(request),
      (result) =>
        resolveChangeRequestRefreshScope({
          kind: "update",
          action: request.action,
          previous: detail,
          next: result.detail,
        }),
      (result) => {
        // The reader moved the head themselves: the new one is the one they review.
        setSeen(reviewedRevision(result.detail ?? null, input.activity));
        setNotice("Branch updated.");
      },
    );
  };

  const edits = derivePullRequestEdits({
    detail,
    viewer,
    capabilities,
    role: input.role,
  });

  const runUpdate = (action: ChangeRequestUpdateAction, done: string, onDone: () => void) => {
    if (cwd === null || number === null) return;
    if (action.kind !== "edit" && action.kind !== "reviewers" && action.kind !== "labels") return;
    if (!edits[action.kind]) return;
    const request = { cwd, reference: String(number), action };
    send(
      "update",
      (client) => client.sourceControl.updateChangeRequest(request),
      (result) =>
        resolveChangeRequestRefreshScope({
          kind: "update",
          action,
          previous: detail,
          next: result.detail,
        }),
      () => {
        setNotice(done);
        onDone();
      },
    );
  };

  const addComment = (body: string, onDone: () => void) => {
    if (cwd === null || number === null || !edits.comment) return;
    const request = { cwd, reference: String(number), body };
    send(
      "comment",
      (client) => client.sourceControl.addChangeRequestComment(request),
      () => resolveChangeRequestRefreshScope({ kind: "comment" }),
      () => {
        setNotice("Comment posted.");
        onDone();
      },
    );
  };

  return {
    ...actions,
    ...(transferTarget && input.transfer && environmentId
      ? {
          transfer: {
            target: transferTarget,
            request: guardDraftTransfer(
              environmentId,
              () => driver.supervisor.read(environmentId),
              () => input.transfer?.allowed() === true && input.readsStillCurrent(),
            ),
          },
        }
      : {}),
    pending,
    error,
    notice,
    draftKey,
    draftTarget,
    readsStillCurrent: input.readsStillCurrent,
    headSha: reviewed.headSha,
    blockedReason,
    revisionChange,
    acceptRevision: () => {
      if (!input.readsStillCurrent()) return;
      setSeen(revision);
      setError(null);
    },
    reviewEventFor,
    setMethod,
    deleteBranch,
    setDeleteBranch,
    submitReview,
    runMerge,
    runUpdateBranch,
    edits,
    runUpdate,
    addComment,
  };
}

export interface PullRequestReviewDraftControl {
  readonly access: ReturnType<typeof reviewDraftAccess>;
  readonly adopt: () => void;
  /** Local-only recovery when a node no longer supports the transfer panel. */
  readonly discardLocal: (() => void) | null;
  readonly summary: string;
  /** Line comments written on the current head; they are sent with the review. */
  readonly comments: number;
  /** Why some comments are not sent (written on older commits); null when all are. */
  readonly outdatedNote: string | null;
  /** The verdict the review sends: the draft's pick where the rules allow it. */
  readonly event: ChangeRequestReviewEvent;
  readonly setSummary: (summary: string) => void;
  readonly setEvent: (event: ChangeRequestReviewEvent) => void;
  readonly submit: (onDone: () => void) => void;
}

/**
 * The review being written, for the review sheet alone: it subscribes to the
 * draft, so a keystroke re-renders the sheet and nothing behind it.
 */
export function usePullRequestReviewDraft(
  control: Pick<
    PullRequestActionsControl,
    | "draftKey"
    | "draftTarget"
    | "transfer"
    | "readsStillCurrent"
    | "headSha"
    | "reviewEventFor"
    | "submitReview"
  >,
): PullRequestReviewDraftControl {
  const { draftKey, draftTarget } = control;
  const access = usePullRequestReviewDrafts((state) =>
    !draftKey || !draftTarget ? "hidden" : reviewDraftAccess(state, draftKey, draftTarget),
  );
  const draft = usePullRequestReviewDrafts((state) =>
    draftKey === null ? EMPTY_REVIEW_DRAFT : selectScopedReviewDraft(state, draftKey, draftTarget),
  );
  const setDraftSummary = usePullRequestReviewDrafts((state) => state.setSummary);
  const setDraftEvent = usePullRequestReviewDrafts((state) => state.setEvent);
  const byHead = splitDraftCommentsByHead(draft.comments, control.headSha);
  return {
    access,
    adopt: () => {
      if (!draftKey || !draftTarget || access !== "legacy" || !control.readsStillCurrent()) return;
      const state = usePullRequestReviewDrafts.getState();
      if (state.draftsByKey[draftKey] === draft) state.adopt(draftKey, draftTarget);
    },
    discardLocal:
      !control.transfer && draftKey && access === "ready" && draft !== EMPTY_REVIEW_DRAFT
        ? () => {
            if (!control.readsStillCurrent()) return;
            const state = usePullRequestReviewDrafts.getState();
            if (state.draftsByKey[draftKey] === draft) state.clear(draftKey);
          }
        : null,
    summary: draft.summary,
    comments: byHead.current,
    outdatedNote: describeOutdatedDraftComments(byHead.outdated),
    event: control.reviewEventFor(draft.event),
    setSummary: (summary) => {
      if (draftKey && draftTarget && access === "ready" && control.readsStillCurrent())
        setDraftSummary(draftKey, summary, draftTarget);
    },
    setEvent: (event) => {
      if (draftKey && draftTarget && access === "ready" && control.readsStillCurrent())
        setDraftEvent(draftKey, event, draftTarget);
    },
    submit: (onDone) => {
      if (access === "ready") control.submitReview(draft, onDone);
    },
  };
}
