import { ISSUE_TRACKER_LABELS } from "@ryco/client-runtime/state/issues";
import type {
  EnvironmentId,
  IssueRef,
  IssueSummary,
  ProjectId,
  WorkItemState,
} from "@ryco/contracts";
import { DateTime, Option } from "effect";
import { ExternalLinkIcon, RefreshCwIcon, SendIcon, XIcon } from "lucide-react";
import { memo, useState, type ReactNode } from "react";

import { errorMessage } from "~/lib/errorMessage";
import { cn } from "~/lib/utils";
import { useAddIssueCommentMutation, useIssueDetail } from "~/rpc/useIssues";

import { CommentItem } from "../projectExplorer/CommentThread";
import { LabelChip } from "../projectExplorer/LabelChip";
import { StateBadge, type StateBadgeKind } from "../projectExplorer/StateBadge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Textarea } from "../ui/textarea";

/** The state glyph a row or header shows: open work, finished work, or unknown. */
export function issueStateBadgeKind(state: WorkItemState): StateBadgeKind {
  switch (state) {
    case "open":
    case "in_progress":
      return "issue-open";
    case "done":
    case "closed":
      return "issue-closed";
    case "unknown":
      return "issue-unknown";
  }
}

function Field(props: { readonly label: string; readonly children: ReactNode }) {
  return (
    <div className="flex min-w-0 items-baseline gap-2 text-xs">
      <span className="w-20 shrink-0 text-muted-foreground">{props.label}</span>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">{props.children}</div>
    </div>
  );
}

/**
 * One issue, from whichever tracker holds it: the header, its fields, the
 * description and recent comments, and a comment box that writes through the
 * tracker's own API. `actions` (start a chat, link a chat) and `linked` (the
 * tasks and chats already on it) come from the surface that shows it.
 */
export const IssueTrackerDetail = memo(function IssueTrackerDetail(props: {
  readonly environmentId: EnvironmentId | null;
  readonly projectId: ProjectId | null;
  readonly issueRef: IssueRef;
  /** The list row, shown while the detail loads. */
  readonly summary?: IssueSummary | null | undefined;
  readonly actions?: ReactNode;
  readonly linked?: ReactNode;
  readonly onClose?: (() => void) | undefined;
  readonly className?: string;
}) {
  const detail = useIssueDetail({
    environmentId: props.environmentId,
    projectId: props.projectId,
    ref: props.issueRef,
  });
  const addComment = useAddIssueCommentMutation({
    environmentId: props.environmentId,
    projectId: props.projectId,
    ref: props.issueRef,
  });
  const [draft, setDraft] = useState("");
  const issue = detail.data ?? props.summary ?? null;

  const submitComment = () => {
    const body = draft.trim();
    if (body.length === 0 || addComment.isPending) return;
    addComment.mutate(body, {
      onSuccess: () => {
        setDraft((current) => (current.trim() === body ? "" : current));
      },
    });
  };

  return (
    <section
      aria-label={issue ? `${issue.displayKey} ${issue.title}` : "Issue"}
      className={cn("flex min-h-0 min-w-0 flex-col", props.className)}
    >
      <header className="flex items-start gap-2 border-border/60 border-b px-4 py-3">
        {issue ? (
          <StateBadge kind={issueStateBadgeKind(issue.state)} iconOnly className="mt-1 shrink-0" />
        ) : null}
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2 text-muted-foreground text-xs">
            <span>{ISSUE_TRACKER_LABELS[props.issueRef.tracker]}</span>
            <span className="tabular-nums">{issue?.displayKey ?? props.issueRef.key}</span>
            {issue?.stateName ? <span>· {issue.stateName}</span> : null}
          </div>
          <h2 className="mt-0.5 font-semibold text-base leading-snug">
            {issue?.title ?? "Loading…"}
          </h2>
        </div>
        <div className="flex shrink-0 items-center gap-0.5">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label="Refresh"
            title="Refresh"
            onClick={() => detail.refetch()}
          >
            {detail.isFetching ? <Spinner className="size-3.5" /> : <RefreshCwIcon />}
          </Button>
          {issue?.url ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label={`Open in ${ISSUE_TRACKER_LABELS[props.issueRef.tracker]}`}
              title={`Open in ${ISSUE_TRACKER_LABELS[props.issueRef.tracker]}`}
              render={<a href={issue.url} target="_blank" rel="noreferrer" />}
            >
              <ExternalLinkIcon />
            </Button>
          ) : null}
          {props.onClose ? (
            <Button
              size="icon-xs"
              variant="ghost"
              aria-label="Close"
              title="Close"
              onClick={props.onClose}
            >
              <XIcon />
            </Button>
          ) : null}
        </div>
      </header>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto px-4 py-3">
        {props.actions ? (
          <div className="flex flex-wrap items-center gap-1.5">{props.actions}</div>
        ) : null}

        {issue ? (
          <div className="space-y-1.5">
            <Field label="Assignee">
              {issue.assignees.length > 0 ? (
                issue.assignees.join(", ")
              ) : (
                <span className="text-muted-foreground">Nobody</span>
              )}
            </Field>
            {issue.labels.length > 0 ? (
              <Field label="Labels">
                {issue.labels.map((label) => (
                  <LabelChip key={label.name} label={label} />
                ))}
              </Field>
            ) : null}
            {issue.priority ? <Field label="Priority">{issue.priority}</Field> : null}
            {issue.scope ? <Field label="In">{issue.scope}</Field> : null}
            {issue.author ? <Field label="Opened by">{issue.author}</Field> : null}
          </div>
        ) : null}

        {props.linked}

        {detail.isError ? (
          <p role="alert" className="text-destructive text-sm">
            {errorMessage(detail.error, "Couldn’t read the issue.")}
          </p>
        ) : null}
        {detail.data === null && detail.isLoading ? (
          <div className="flex items-center gap-2 text-muted-foreground text-sm">
            <Spinner className="size-3.5" /> Reading the issue…
          </div>
        ) : null}

        {detail.data ? (
          <div className="space-y-3">
            <CommentItem
              author={detail.data.author ?? ISSUE_TRACKER_LABELS[detail.data.tracker]}
              body={detail.data.body.trim().length > 0 ? detail.data.body : "_No description._"}
              createdAt={createdAtOf(detail.data)}
              itemKind="body"
              isOriginalPost
            />
            {detail.data.comments.map((comment, index) => (
              <CommentItem
                key={comment.id ?? `${index}`}
                author={comment.author}
                body={comment.body}
                createdAt={comment.createdAt}
                reactions={comment.reactions}
              />
            ))}
            {detail.data.truncated ? (
              <p className="text-muted-foreground text-xs">
                Shortened here.{" "}
                <a className="underline" href={detail.data.url} target="_blank" rel="noreferrer">
                  Read all of it in {ISSUE_TRACKER_LABELS[detail.data.tracker]}
                </a>
                .
              </p>
            ) : null}
          </div>
        ) : null}

        {detail.data ? (
          <form
            className="space-y-2"
            onSubmit={(event) => {
              event.preventDefault();
              submitComment();
            }}
          >
            <Textarea
              aria-label="Comment"
              placeholder={`Comment on ${detail.data.displayKey}`}
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
                  event.preventDefault();
                  submitComment();
                }
              }}
              rows={3}
            />
            <div className="flex items-center justify-end gap-2">
              {addComment.error ? (
                <span role="alert" className="min-w-0 flex-1 truncate text-destructive text-xs">
                  {errorMessage(addComment.error, "The comment wasn’t added.")}
                </span>
              ) : null}
              <Button
                type="submit"
                size="sm"
                disabled={draft.trim().length === 0 || addComment.isPending}
              >
                {addComment.isPending ? <Spinner className="size-3.5" /> : <SendIcon />}
                Comment
              </Button>
            </div>
          </form>
        ) : null}
      </div>
    </section>
  );
});

/** When the issue was opened, else last changed; the description's date. */
function createdAtOf(detail: Pick<IssueSummary, "createdAt" | "updatedAt">): DateTime.Utc {
  const created = detail.createdAt ?? Option.none();
  return Option.getOrElse(
    Option.orElse(created, () => detail.updatedAt),
    () => DateTime.nowUnsafe(),
  );
}
