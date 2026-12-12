import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  EMPTY_REVIEW_DRAFT,
  selectScopedReviewDraft,
} from "@ryco/client-runtime/state/pull-request-review";
import { useEffect } from "react";

import { useTranslation } from "~/i18n";
import { usePullRequestReviewDraftStore } from "../../../pullRequestReviewDraftStore";
import { RollingText, useTravelDirection } from "../../chat/RollingText";
import { Button } from "../../ui/button";
import { Popover, PopoverPopup, PopoverTrigger } from "../../ui/popover";
import { Tooltip, TooltipPopup, TooltipTrigger } from "../../ui/tooltip";
import { KeyHint } from "../primitives";
import { usePullRequestSelection } from "../PullRequestsPageContext";
import { usePullRequestsShortcut } from "../pullRequestsShortcuts";
import { pendingReviewCount } from "./pullRequestFiles.logic";
import { usePullRequestFilesUiStore } from "./pullRequestFilesStore";
import { ReviewSubmitPopover } from "./ReviewSubmitPopover";
import { useReviewDraftTarget } from "./DraftTransferPanel";

/**
 * The bar's Review button: the single home of the pending review. Its badge
 * counts comments waiting to be sent (drafts here plus any in a review started
 * on the host) and rolls when that number changes. Opens the submit popover;
 * `R` opens it from any tab.
 */
export function ReviewButton() {
  const t = useTranslation(pullRequestsChangesMessages);
  const selection = usePullRequestSelection();
  const draftKey = selection.draftKey;
  const draftTarget = useReviewDraftTarget();
  const headSha = selection.headSha;
  const draft = usePullRequestReviewDraftStore((state) =>
    draftKey ? selectScopedReviewDraft(state, draftKey, draftTarget) : EMPTY_REVIEW_DRAFT,
  );
  const markHead = usePullRequestReviewDraftStore((state) => state.markHead);
  const open = usePullRequestFilesUiStore((state) => state.reviewOpen);
  const setOpen = usePullRequestFilesUiStore((state) => state.setReviewOpen);
  const count = pendingReviewCount(draft.comments, selection.activity.data?.pendingReview);
  const direction = useTravelDirection(count);

  // Drafts remember the head they were written on; record where the PR is now.
  useEffect(() => {
    if (draftKey && headSha && draftTarget) markHead(draftKey, headSha, draftTarget);
  }, [draftKey, headSha, markHead, draftTarget]);
  // A new reader (another pull request) starts with the popover closed.
  useEffect(() => () => usePullRequestFilesUiStore.getState().setReviewOpen(false), []);

  usePullRequestsShortcut("r", () => {
    if (!draftKey) return false;
    setOpen(true);
  });

  if (!draftKey) return null;
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  size="sm"
                  variant="outline"
                  aria-label={count > 0 ? t("review.labelPending", { count }) : t("review.button")}
                  className="gap-1.5"
                />
              }
            >
              {t("review.button")}
              {count > 0 ? (
                <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-foreground px-1 text-[10px] leading-none font-medium text-background tabular-nums">
                  <RollingText text={String(count)} direction={direction} align="center" />
                </span>
              ) : null}
            </PopoverTrigger>
          }
        />
        <TooltipPopup side="bottom" sideOffset={4}>
          <span className="inline-flex items-center gap-1.5">
            {t("submit.title")}
            {/* oxlint-disable-next-line ryco/no-untranslated-text -- a keyboard key */}
            <KeyHint>R</KeyHint>
          </span>
        </TooltipPopup>
      </Tooltip>
      <PopoverPopup align="end" sideOffset={6} className="p-0" viewportClassName="p-0">
        <ReviewSubmitPopover draftKey={draftKey} draft={draft} onClose={() => setOpen(false)} />
      </PopoverPopup>
    </Popover>
  );
}
