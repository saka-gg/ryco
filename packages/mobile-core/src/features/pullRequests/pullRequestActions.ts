import type { EnvironmentConnection } from "@ryco/client-runtime/connection";
import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import { captureReviewedSendReadiness } from "@ryco/client-runtime/state/composer";
import {
  buildSubmitReviewInput,
  describeWorkflowRerunError,
  EMPTY_REVIEW_DRAFT,
  guardDraftTransfer,
  isHeadMovedError,
  resolveChangeRequestRefreshScope,
  reviewDraftKey,
  reviewDraftAccess,
  selectScopedReviewDraft,
  type ChangeRequestNextAction,
  type ChangeRequestRefreshScope,
  type createReviewDraftStore,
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

import type { NodeSessionRole } from "../../connection/nodeRoleAccess.ts";
import {
  buildPullRequestMergeInput,
  buildPullRequestUpdateBranchInput,
  canRerunPullRequestChecks,
  derivePullRequestActions,
  derivePullRequestEdits,
  currentReviewDraftTarget,
  describePullRequestActionError,
  PULL_REQUEST_NOT_READY,
  pullRequestReviewedHead,
  pullRequestReviewEvent,
  pullRequestThreadActions,
  type PullRequestActions,
  type PullRequestEdits,
} from "./model/pullRequestActionsModel.ts";
import {
  describeOutdatedDraftComments,
  splitDraftCommentsByHead,
} from "./model/pullRequestFileReviewModel.ts";
import {
  reviewedRevision,
  reviewedRevisionChange,
  type PullRequestFreshness,
  type ReviewedRevision,
} from "./model/pullRequestFreshness.ts";
import type { PullRequestReads } from "./pullRequestReads.ts";
import { buildWorkflowRerunInput, workflowRerunNotice } from "../sourceControl/workflowRerun.ts";

export type ReviewDraftStore = ReturnType<typeof createReviewDraftStore>;

export type PullRequestActionKind =
  | "review"
  | "merge"
  | "update-branch"
  | "update"
  | "comment"
  | "thread-reply"
  | "thread-resolve"
  | "rerun";

const FAILED_JOBS = { target: "failed-jobs" } as const;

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
  /** Answers a review thread, where `pullRequestThreadActions` offers it. */
  readonly replyToThread: (threadId: string, body: string, onDone: () => void) => void;
  /** Resolves an open review thread, reopens a resolved one. */
  readonly setThreadResolved: (threadId: string, resolved: boolean) => void;
  /** Runs the failed jobs of these workflow runs again; see `rerunnablePullRequestRuns`. */
  readonly rerunFailedChecks: (runIds: ReadonlyArray<string>) => void;
}

type RpcClient = Pick<WsRpcClient, "sourceControl">;

/** What one open pull request's screen remembers between answers. */
export interface PullRequestActionsState {
  readonly method: SourceControlChangeRequestMergeMethod | null;
  readonly deleteBranch: boolean | null;
  readonly pending: PullRequestActionKind | null;
  readonly error: string | null;
  readonly notice: string | null;
  /** The revision and account the reader first saw (`seenRevision`). */
  readonly seen: ReviewedRevision | null;
}

export interface PullRequestActionsDeps {
  readonly drafts: Pick<ReviewDraftStore, "getState">;
  readonly readClient: (environmentId: EnvironmentId) => RpcClient | null;
  readonly readConnection: (environmentId: EnvironmentId) => EnvironmentConnection | null;
  readonly refreshReads: PullRequestReads["refreshPullRequestReads"];
}

export interface PullRequestActionsInput {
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
}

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
export function pullRequestActionsControl(
  input: PullRequestActionsInput,
  state: PullRequestActionsState,
  set: (change: Partial<PullRequestActionsState>) => void,
  deps: PullRequestActionsDeps,
): PullRequestActionsControl {
  const { environmentId, cwd, number, detail, capabilities, mutationReady } = input;
  const draftKey =
    environmentId !== null && cwd !== null && number !== null
      ? reviewDraftKey({ environmentId, cwd, number })
      : null;
  const { pending, error, notice, seen } = state;
  const viewer = input.activity?.viewer ?? null;
  const revision = reviewedRevision(detail, input.activity);
  const revisionChange = reviewedRevisionChange(seen, revision);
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
    chosenMethod: state.method,
  });
  const reviewEventFor = (chosen: ChangeRequestReviewEvent | null) =>
    pullRequestReviewEvent({ capabilities, viewer, chosen });
  const deleteBranchDefault = actions.merge?.deleteBranchDefault ?? null;
  const deleteBranch =
    deleteBranchDefault === null ? null : (state.deleteBranch ?? deleteBranchDefault);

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
    describeFailure: (cause: unknown) => string = describePullRequestActionError,
  ) => {
    if (pending !== null || environmentId === null || cwd === null || number === null) return;
    // Read on press, never before: the screen may keep an older answer.
    if (blockedReason !== null || !input.readsStillCurrent()) {
      set({
        error: blockedReason ?? "The review changed. Check the latest details and try again.",
      });
      return;
    }
    const client = deps.readClient(environmentId);
    if (client === null) {
      set({ error: PULL_REQUEST_NOT_READY });
      return;
    }
    const assertReady = captureReviewedSendReadiness(
      environmentId,
      () => deps.readConnection(environmentId),
      CONNECTION_CHANGED,
    );
    set({ pending: kind, error: null, notice: null });
    Promise.resolve()
      .then(() => {
        assertReady();
        if (!input.readsStillCurrent()) throw new Error("The review changed. Try again.");
        return perform(client);
      })
      .then(
        (result) => {
          set({ pending: null });
          deps.refreshReads({ environmentId, cwd, number, scope: scope(result) });
          done(result);
        },
        (cause: unknown) => {
          set({ pending: null, error: describeFailure(cause) });
          if (isHeadMovedError(cause)) {
            deps.refreshReads({ environmentId, cwd, number, scope: CHECKOUT_SCOPE });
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
      const state = deps.drafts.getState();
      return (
        reviewDraftAccess(state, draftKey, draftTarget) === "ready" &&
        selectScopedReviewDraft(state, draftKey, draftTarget) === draft
      );
    };
    if (!unchanged()) {
      set({ error: "The draft changed. Review it before submitting." });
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
      set({ error: built.message });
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
        deps.drafts.getState().clearSubmitted(
          draftKey,
          {
            commentIds: built.commentIds,
            comments: draft.comments,
            summary: built.summary,
            event: built.event,
          },
          draftTarget,
        );
        set({
          notice:
            built.event === "approve"
              ? "Approved."
              : built.event === "request_changes"
                ? "Changes requested."
                : "Review submitted.",
        });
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
        set({
          notice:
            result.outcome === "enqueued"
              ? `#${number} merges when the queue reaches it.`
              : `#${number} merged.`,
        });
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
        set({ seen: reviewedRevision(result.detail ?? null, input.activity) });
        set({ notice: "Branch updated." });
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
      (result) => ({
        ...resolveChangeRequestRefreshScope({
          kind: "update",
          action,
          previous: detail,
          next: result.detail,
        }),
        // The shared scope leaves it out, as the web writes the returned detail; a phone that does
        // neither keeps showing the old title and labels.
        detail: true,
      }),
      () => {
        set({ notice: done });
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
        set({ notice: "Comment posted." });
        onDone();
      },
    );
  };

  const threadActions = (threadId: string) => {
    const thread = input.activity?.reviewThreads.find((entry) => entry.id === threadId);
    return thread ? pullRequestThreadActions({ thread, capabilities, role: input.role }) : null;
  };

  const replyToThread = (threadId: string, body: string, onDone: () => void) => {
    if (cwd === null || number === null || !threadActions(threadId)?.reply) return;
    const request = { cwd, reference: String(number), threadId, body };
    send(
      "thread-reply",
      (client) => client.sourceControl.replyToReviewThread(request),
      () => resolveChangeRequestRefreshScope({ kind: "thread-reply" }),
      () => {
        set({ notice: "Reply posted." });
        onDone();
      },
    );
  };

  const setThreadResolved = (threadId: string, resolved: boolean) => {
    if (cwd === null || number === null || !threadActions(threadId)?.resolve) return;
    const request = { cwd, reference: String(number), threadId, resolved };
    send(
      "thread-resolve",
      (client) => client.sourceControl.setReviewThreadResolved(request),
      () => resolveChangeRequestRefreshScope({ kind: "thread-resolve" }),
      () => set({ notice: resolved ? "Conversation resolved." : "Conversation reopened." }),
    );
  };

  const rerunFailedChecks = (runIds: ReadonlyArray<string>) => {
    if (cwd === null || runIds.length === 0) return;
    if (!canRerunPullRequestChecks({ detail, capabilities, role: input.role })) return;
    const scope = { checkout: false, detail: true, activity: false, lists: false };
    send(
      "rerun",
      async (client) => {
        let restarted = false;
        try {
          for (const runId of runIds) {
            await client.sourceControl.rerunWorkflow(
              buildWorkflowRerunInput(cwd, runId, FAILED_JOBS),
            );
            restarted = true;
          }
        } catch (cause) {
          // The ones before it run again: they are not offered a second time.
          if (restarted && environmentId !== null && number !== null) {
            deps.refreshReads({ environmentId, cwd, number, scope });
          }
          throw cause;
        }
      },
      () => scope,
      () => set({ notice: workflowRerunNotice(FAILED_JOBS) }),
      (cause) => describeWorkflowRerunError(cause).message,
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
              () => deps.readConnection(environmentId),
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
      set({ seen: revision });
      set({ error: null });
    },
    reviewEventFor,
    setMethod: (chosen) => set({ method: chosen }),
    deleteBranch,
    setDeleteBranch: (chosen) => set({ deleteBranch: chosen }),
    submitReview,
    runMerge,
    runUpdateBranch,
    edits,
    runUpdate,
    addComment,
    replyToThread,
    setThreadResolved,
    rerunFailedChecks,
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

export type PullRequestReviewDraftOwner = Pick<
  PullRequestActionsControl,
  | "draftKey"
  | "draftTarget"
  | "transfer"
  | "readsStillCurrent"
  | "headSha"
  | "reviewEventFor"
  | "submitReview"
>;

/** Which part of the draft store the review sheet shows. */
export function selectPullRequestReviewDraft(
  state: ReturnType<ReviewDraftStore["getState"]>,
  { draftKey, draftTarget }: Pick<PullRequestReviewDraftOwner, "draftKey" | "draftTarget">,
) {
  return {
    access:
      !draftKey || !draftTarget
        ? ("hidden" as const)
        : reviewDraftAccess(state, draftKey, draftTarget),
    draft:
      draftKey === null
        ? EMPTY_REVIEW_DRAFT
        : selectScopedReviewDraft(state, draftKey, draftTarget),
  };
}

/** The review being written, for the review sheet alone. */
export function pullRequestReviewDraftControl(
  control: PullRequestReviewDraftOwner,
  { access, draft }: ReturnType<typeof selectPullRequestReviewDraft>,
  drafts: PullRequestActionsDeps["drafts"],
): PullRequestReviewDraftControl {
  const { draftKey, draftTarget } = control;
  const byHead = splitDraftCommentsByHead(draft.comments, control.headSha);
  return {
    access,
    adopt: () => {
      if (!draftKey || !draftTarget || access !== "legacy" || !control.readsStillCurrent()) return;
      const state = drafts.getState();
      if (state.draftsByKey[draftKey] === draft) state.adopt(draftKey, draftTarget);
    },
    discardLocal:
      !control.transfer && draftKey && access === "ready" && draft !== EMPTY_REVIEW_DRAFT
        ? () => {
            if (!control.readsStillCurrent()) return;
            const state = drafts.getState();
            if (state.draftsByKey[draftKey] === draft) state.clear(draftKey);
          }
        : null,
    summary: draft.summary,
    comments: byHead.current,
    outdatedNote: describeOutdatedDraftComments(byHead.outdated),
    event: control.reviewEventFor(draft.event),
    setSummary: (summary) => {
      if (draftKey && draftTarget && access === "ready" && control.readsStillCurrent())
        drafts.getState().setSummary(draftKey, summary, draftTarget);
    },
    setEvent: (event) => {
      if (draftKey && draftTarget && access === "ready" && control.readsStillCurrent())
        drafts.getState().setEvent(draftKey, event, draftTarget);
    },
    submit: (onDone) => {
      if (access === "ready") control.submitReview(draft, onDone);
    },
  };
}
