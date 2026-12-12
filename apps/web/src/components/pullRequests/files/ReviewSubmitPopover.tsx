import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import type { ChangeRequestReviewEvent } from "@ryco/contracts";
import { reviewTransferRevision } from "@ryco/shared/reviewDraftTransfer";
import {
  buildSubmitReviewInput,
  reviewDraftAccess,
  selectReviewDraft,
  EMPTY_REVIEW_DRAFT,
  isReviewDraftCommentOutdated,
  resolveReviewEvents,
  type ReviewDraft,
  type ReviewDraftComment,
} from "@ryco/client-runtime/state/pull-request-review";
import { ArrowUpRightIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState, type KeyboardEvent } from "react";

import { cn } from "../../../lib/utils";
import {
  dismissReviewDraftConflict,
  useReviewDraftConflicts,
  useReviewDraftStorageFailed,
  usePullRequestReviewDraftStore,
} from "../../../pullRequestReviewDraftStore";
import { useSubmitChangeRequestReviewMutation } from "../../../rpc/useSourceControl";
import { Button } from "../../ui/button";
import { rovingRadioGroup } from "../../ui/roving-radio-group";
import { Spinner } from "../../ui/spinner";
import { stackedThreadToast, toastManager } from "../../ui/toast";
import { KeyHint } from "../primitives";
import {
  usePullRequestHostName,
  usePullRequestSelection,
  usePullRequestsPage,
} from "../PullRequestsPageContext";
import { SUBMIT_SHORTCUT_LABEL } from "../threads/ReplyComposer";
import { commentSnippet } from "../threads/reviewThread.logic";
import { lineCommentTargetLabel } from "./pullRequestFiles.logic";
import {
  DraftTransferPanel,
  requestDraftTransfer,
  useReviewDraftTarget,
  useDraftTransferSupported,
} from "./DraftTransferPanel";
import { errorMessage } from "~/lib/errorMessage";
import { useTranslation } from "~/i18n";

const CONFIRM_WINDOW_MS = 4000;

function draftLocation(comment: ReviewDraftComment): string {
  const name = comment.path.split("/").at(-1) ?? comment.path;
  if (comment.subjectType === "file" || comment.line === undefined) return name;
  const label = lineCommentTargetLabel({
    path: comment.path,
    line: comment.line,
    side: comment.side ?? "right",
    ...(comment.startLine !== undefined
      ? { startLine: comment.startLine, startSide: comment.startSide ?? comment.side ?? "right" }
      : {}),
  });
  return `${name}:${label.replace(/^lines? /u, "")}`;
}

/**
 * Finishing the pending review: a summary, the verdict, and the comments that
 * go with it (each one a jump back to its line). Drafts written against an
 * older head are marked and can be removed; they are never sent. Comments in
 * a review the viewer started on the host are submitted along with it.
 */
export function ReviewSubmitPopover(props: {
  readonly draftKey: string;
  readonly draft: ReviewDraft;
  readonly onClose: () => void;
}) {
  // Uncompiled on purpose: Babel's React Compiler never compiled this function
  // (it bails on value blocks inside try/catch). Oxc can, but its render reads
  // have not been audited for purity yet. Remove after that audit.
  "use no memo";
  const t = useTranslation(pullRequestsChangesMessages);
  const { nav, model } = usePullRequestsPage();
  const selection = usePullRequestSelection();
  const hostName = usePullRequestHostName();
  const { draftKey } = props;
  const draftTarget = useReviewDraftTarget();
  const current = !!draftTarget && draftTarget.headSha === selection.activity.data?.headSha;
  const transferTarget = useDraftTransferSupported() && current ? draftTarget : null;
  const access = usePullRequestReviewDraftStore((state) =>
    reviewDraftAccess(state, draftKey, draftTarget),
  );
  const draft = access === "hidden" ? EMPTY_REVIEW_DRAFT : props.draft;
  const storageFailed = useReviewDraftStorageFailed();
  const conflict = useReviewDraftConflicts((draftsByKey) =>
    reviewDraftAccess({ draftsByKey }, draftKey, draftTarget) === "ready"
      ? draftsByKey[draftKey]
      : undefined,
  );
  const viewer = selection.activity.data?.viewer ?? null;
  // A review the viewer started on the host only counts where the host reports it.
  const hostPending = model.capabilities.submitReview.pendingReview
    ? (selection.activity.data?.pendingReview ?? null)
    : null;
  const headSha = selection.headSha;
  const isAuthor = viewer?.isAuthor ?? false;
  // Verdicts the host does not take are not offered at all; the author can only comment.
  const { options: events, event } = resolveReviewEvents({
    capabilities: model.capabilities,
    isAuthor,
    chosen: draft.event,
  });

  const setSummary = usePullRequestReviewDraftStore((state) => state.setSummary);
  const setEvent = usePullRequestReviewDraftStore((state) => state.setEvent);
  const removeComments = usePullRequestReviewDraftStore((state) => state.removeComments);
  const removeComment = usePullRequestReviewDraftStore((state) => state.removeComment);
  const clear = usePullRequestReviewDraftStore((state) => state.clear);
  const clearSubmitted = usePullRequestReviewDraftStore((state) => state.clearSubmitted);
  const submit = useSubmitChangeRequestReviewMutation(selection.mutationTarget);
  const [error, setError] = useState<string | null>(null);
  const [discardTarget, setDiscardTarget] = useState<{
    readonly draftKey: string;
    readonly draft: ReviewDraft;
  } | null>(null);
  // An edit or a loaded machine copy needs its own confirmation.
  const confirmDiscard = discardTarget?.draftKey === draftKey && discardTarget.draft === draft;
  const summaryRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!discardTarget) return;
    const timer = window.setTimeout(() => setDiscardTarget(null), CONFIRM_WINDOW_MS);
    return () => window.clearTimeout(timer);
  }, [discardTarget]);

  const outdated = draft.comments.filter((comment) =>
    isReviewDraftCommentOutdated(comment, headSha),
  );
  const hasAnything =
    draft.comments.length > 0 ||
    draft.summary.trim().length > 0 ||
    (hostPending?.commentsCount ?? 0) > 0;

  const onSubmit = async () => {
    if (submit.isPending || !model.cwd || access !== "ready" || !current) return;
    if (selectReviewDraft(usePullRequestReviewDraftStore.getState(), draftKey) !== draft) {
      setError(t("transfer.changed"));
      return;
    }
    setError(null);
    const built = buildSubmitReviewInput(draft, {
      cwd: model.cwd,
      transferTarget,
      draftTarget,
      reference: selection.reference,
      headSha,
      event,
      hostPendingComments: hostPending?.commentsCount ?? 0,
    });
    if (!built.ok) {
      setError(t(`submit.error.${built.reason}`));
      return;
    }
    const { cwd: _cwd, reference: _reference, ...payload } = built.input;
    try {
      await submit.mutateAsync(payload);
      clearSubmitted(
        draftKey,
        {
          commentIds: built.commentIds,
          comments: draft.comments,
          summary: built.summary,
          event: built.event,
        },
        draftTarget,
      );
      toastManager.add(
        stackedThreadToast({
          type: "success",
          title:
            built.event === "approve"
              ? t("submit.approved")
              : built.event === "request_changes"
                ? t("submit.changesRequested")
                : t("submit.submitted"),
          timeout: 2000,
        }),
      );
      props.onClose();
    } catch (cause) {
      setError(errorMessage(cause, t("submit.failed")));
    }
  };

  const onSummaryKeyDown = (keyEvent: KeyboardEvent<HTMLTextAreaElement>) => {
    if (keyEvent.key === "Enter" && (keyEvent.metaKey || keyEvent.ctrlKey)) {
      keyEvent.preventDefault();
      void onSubmit();
    }
  };

  // The author can only comment on their own pull request.
  const verdictGroup = rovingRadioGroup<ChangeRequestReviewEvent>({
    options: events.map((option) => ({
      value: option.event,
      disabled: option.disabled || submit.isPending,
    })),
    value: event,
    onChange: (next) => setEvent(draftKey, next, draftTarget),
  });

  const jumpTo = (comment: ReviewDraftComment) => {
    props.onClose();
    nav.revealFile(
      comment.path,
      comment.line,
      comment.line === undefined ? undefined : comment.side,
    );
  };

  if (!draftTarget || access === "hidden")
    return (
      <p role="status" className="max-w-sm p-4 text-sm">
        {t("transfer.hidden")}
      </p>
    );
  return (
    <div className="flex max-h-[min(90dvh,var(--available-height,90dvh))] w-[min(24rem,calc(100vw-2rem))] flex-col overflow-y-auto">
      <div className="space-y-3 px-4 pt-4 pb-3">
        <p className="text-[13px] font-medium text-foreground">{t("submit.title")}</p>
        {!current && (
          <p role="status" className="text-xs">
            {t("transfer.stale")}
          </p>
        )}
        {access === "legacy" && current && (
          <div className="space-y-2 text-xs">
            <p>{t("transfer.legacy")}</p>
            <p>
              {draftTarget.viewer} · #{draftTarget.number} · {draftTarget.headSha.slice(0, 7)}
            </p>
            <Button
              size="xs"
              onClick={() => {
                const state = usePullRequestReviewDraftStore.getState();
                if (selectReviewDraft(state, draftKey) === draft)
                  state.adopt(draftKey, draftTarget);
              }}
            >
              {t("transfer.adopt")}
            </Button>
          </div>
        )}
        {access === "ready" && transferTarget && model.environmentId && !submit.isPending && (
          <DraftTransferPanel
            key={JSON.stringify([draftKey, reviewTransferRevision(transferTarget)])}
            draftKey={draftKey}
            target={transferTarget}
            request={requestDraftTransfer(model.environmentId)}
          />
        )}
        {storageFailed && (
          <p role="alert" className="text-xs text-destructive">
            {t("submit.storageFailed")}
          </p>
        )}
        {conflict && current && access === "ready" && (
          <details className="space-y-2 rounded-md border p-2 text-xs">
            <summary className="cursor-pointer">{t("submit.conflict")}</summary>
            <div className="max-h-40 space-y-2 overflow-auto whitespace-pre-wrap break-words select-text">
              <p>{conflict.summary}</p>
              {conflict.comments.map((comment) => (
                <p key={comment.id}>
                  <strong>{draftLocation(comment)}</strong>
                  <br />
                  {comment.body}
                </p>
              ))}
            </div>
            <Button
              size="xs"
              variant="outline"
              onClick={() => dismissReviewDraftConflict(draftKey)}
            >
              {t("submit.dismissConflict")}
            </Button>
          </details>
        )}
        <textarea
          ref={summaryRef}
          aria-label={t("submit.summaryLabel")}
          placeholder={t("submit.summaryPlaceholder")}
          value={draft.summary}
          onChange={(change) => setSummary(draftKey, change.target.value, draftTarget)}
          readOnly={access !== "ready"}
          onKeyDown={onSummaryKeyDown}
          disabled={submit.isPending}
          className="block field-sizing-content max-h-48 min-h-20 w-full resize-none rounded-lg border border-border/70 bg-transparent px-3 py-2.5 text-[13px] leading-[1.55] text-foreground outline-none transition-colors duration-(--app-motion-duration-chip) placeholder:text-muted-foreground/70 focus:border-ring/50"
        />
        <div>
          <div
            role="radiogroup"
            aria-label={t("submit.verdict")}
            className="flex gap-0.5 rounded-lg border border-border/70 p-0.5"
            onKeyDown={verdictGroup.onKeyDown}
          >
            {events.map((option) => {
              const checked = event === option.event;
              return (
                <button
                  key={option.event}
                  {...verdictGroup.radio(option.event)}
                  className={cn(
                    "h-7 flex-auto rounded-md px-2.5 text-xs whitespace-nowrap outline-hidden transition-colors duration-(--app-motion-duration-chip) focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-45",
                    checked
                      ? "bg-accent font-medium text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {t(`submit.event.${option.event}`)}
                </button>
              );
            })}
          </div>
          {isAuthor ? (
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              {t("submit.authorOnlyComment")}
            </p>
          ) : null}
        </div>
      </div>
      {draft.comments.length > 0 || hostPending ? (
        <div className="border-t border-border/60 px-4 pt-3 pb-2">
          <div className="flex items-center justify-between gap-2">
            <p className="text-[11px] text-muted-foreground">
              {t.rich("submit.pendingComments", {
                count: draft.comments.length,
                num: (chunks) => (
                  <span key="num" className="tabular-nums">
                    {chunks}
                  </span>
                ),
              })}
            </p>
            {outdated.length > 0 ? (
              <button
                type="button"
                onClick={() =>
                  removeComments(
                    draftKey,
                    outdated.map((comment) => comment.id),
                    draftTarget,
                  )
                }
                className="rounded text-[11px] text-muted-foreground underline-offset-2 outline-hidden hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring"
              >
                {t("submit.removeOutdated", { count: outdated.length })}
              </button>
            ) : null}
          </div>
          {draft.comments.length > 0 ? (
            <ul className="-mx-2 mt-1.5 max-h-48 overflow-y-auto">
              {draft.comments.map((comment) => {
                const isOutdated = isReviewDraftCommentOutdated(comment, headSha);
                return (
                  <li key={comment.id} className="group/pending flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => jumpTo(comment)}
                      className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 text-left text-xs outline-hidden transition-colors duration-(--app-motion-duration-chip) hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <span
                        className={cn(
                          "shrink-0 font-mono text-[11px]",
                          isOutdated ? "text-muted-foreground line-through" : "text-foreground/85",
                        )}
                      >
                        {draftLocation(comment)}
                      </span>
                      <span className="min-w-0 flex-1 truncate text-muted-foreground">
                        {isOutdated ? t("submit.outdatedPrefix") : ""}
                        {commentSnippet(comment.body, 90)}
                      </span>
                      <ArrowUpRightIcon
                        aria-hidden
                        className="size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity duration-(--app-motion-duration-chip) group-hover/pending:opacity-100"
                      />
                    </button>
                    <button
                      type="button"
                      aria-label={t("submit.removePending", { location: draftLocation(comment) })}
                      onClick={() => removeComment(draftKey, comment.id, draftTarget)}
                      className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-0 outline-hidden transition-[opacity,color,background-color] duration-(--app-motion-duration-chip) group-focus-within/pending:opacity-100 group-hover/pending:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      <XIcon className="size-3" />
                    </button>
                  </li>
                );
              })}
            </ul>
          ) : null}
          {hostPending && hostPending.commentsCount > 0 ? (
            <p className="mt-1.5 mb-1 text-[11px] text-muted-foreground">
              {t("submit.alsoSubmits", { count: hostPending.commentsCount, host: hostName })}
            </p>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-h-12 items-center gap-2 border-t border-border/60 px-3 py-2">
        {draft.comments.length > 0 || draft.summary.length > 0 || draft.event !== null ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={submit.isPending}
            onClick={() => {
              if (!confirmDiscard) {
                setDiscardTarget({ draftKey, draft });
                return;
              }
              if (
                selectReviewDraft(usePullRequestReviewDraftStore.getState(), draftKey) !== draft
              ) {
                setDiscardTarget(null);
                setError(t("transfer.changed"));
                return;
              }
              clear(draftKey);
              setDiscardTarget(null);
              props.onClose();
            }}
            className={cn(
              confirmDiscard
                ? "text-destructive-foreground hover:text-destructive-foreground"
                : "text-muted-foreground hover:text-foreground",
            )}
          >
            {confirmDiscard
              ? draft.comments.length > 0
                ? t("submit.discardComments", { count: draft.comments.length })
                : t("submit.discardReview")
              : t("submit.discard")}
          </Button>
        ) : null}
        <div className="min-w-0 flex-1 truncate text-xs text-destructive" aria-live="polite">
          {error}
        </div>
        <Button
          size="sm"
          disabled={
            !current ||
            access !== "ready" ||
            submit.isPending ||
            (!hasAnything && event !== "approve") ||
            !headSha
          }
          onClick={() => void onSubmit()}
        >
          {submit.isPending ? <Spinner className="size-3.5" /> : null}
          {t("submit.submit")}
          <KeyHint className="border-current/25 text-current/70">{SUBMIT_SHORTCUT_LABEL}</KeyHint>
        </Button>
      </div>
    </div>
  );
}
