import type { SelectedLineRange } from "@pierre/diffs";
import { Virtualizer } from "@pierre/diffs/react";
import type { ChangeRequestReviewThread } from "@ryco/contracts";
import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import type { ReviewDraftComment } from "@ryco/client-runtime/state/pull-request-review";
import { ExternalLinkIcon, RotateCcwIcon } from "lucide-react";
import type { ReactNode, RefObject } from "react";

import { useTranslation } from "~/i18n";
import { openExternalLink } from "../../../lib/openExternalLink";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { DiffFileSection, type DiffFileActions, type DiffRenderSettings } from "./DiffFileSection";
import type { FileThreadCounts } from "./FileTreePane";
import type { FileViewedState, LineCommentTarget } from "./pullRequestFiles.logic";
import { PullRequestDiffSkeleton } from "./PullRequestDiffSkeleton";
import type { FilesViewedModel } from "./useFilesViewed";
import type { PullRequestDiffFiles } from "./usePullRequestDiffFiles";

const EMPTY_THREADS: ReadonlyArray<ChangeRequestReviewThread> = [];
const EMPTY_DRAFTS: ReadonlyArray<ReviewDraftComment> = [];

export interface DiffStreamState {
  readonly isOpen: (path: string) => boolean;
  readonly viewed: FilesViewedModel;
  readonly threadsByPath: ReadonlyMap<string, ReadonlyArray<ChangeRequestReviewThread>>;
  readonly outdatedByPath: ReadonlyMap<string, ReadonlyArray<ChangeRequestReviewThread>>;
  readonly draftsByPath: ReadonlyMap<string, ReadonlyArray<ReviewDraftComment>>;
  readonly threadCounts: ReadonlyMap<string, FileThreadCounts>;
  readonly composer: { readonly path: string; readonly target: LineCommentTarget } | null;
  readonly selection: {
    readonly path: string;
    readonly range: SelectedLineRange;
    readonly final: boolean;
  } | null;
  /** Render keys of patches whose full file contents the host refused. */
  readonly expansionBlocked: ReadonlySet<string>;
}

/**
 * The diff: one pierre `Virtualizer` holding every file of the change request
 * (or of one commit) in reading order, highlighted in the shared worker pool.
 * While the diff loads, a few quiet skeleton rows hold the layout; a diff the
 * host refuses to produce sends the reader to the host instead.
 */
export function PullRequestDiffStream(props: {
  readonly files: PullRequestDiffFiles;
  readonly state: DiffStreamState;
  readonly settings: DiffRenderSettings;
  readonly actionsRef: RefObject<DiffFileActions>;
  readonly viewportRef: RefObject<HTMLDivElement | null>;
  readonly filesUrl: string | null;
  /** The host's name, for "Open on …". */
  readonly hostName: string;
  readonly commitScoped: boolean;
  readonly onRetry: () => void;
  /** Find's bar while it is open: a strip above the diff, in flow. */
  readonly findBar?: ReactNode;
  readonly className?: string | undefined;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  const { files, state, settings, actionsRef, viewportRef } = props;

  if (files.status === "loading") {
    return <PullRequestDiffSkeleton className={props.className} />;
  }

  if (files.status === "oversized" || files.status === "error" || files.status === "empty") {
    return (
      <DiffNotice
        className={props.className}
        title={
          files.status === "oversized"
            ? t("stream.oversized.title")
            : files.status === "empty"
              ? props.commitScoped
                ? t("stream.emptyCommit.title")
                : t("stream.empty.title")
              : t("stream.error.title")
        }
        detail={
          files.status === "oversized"
            ? t("stream.oversized.detail")
            : files.status === "empty"
              ? t("stream.empty.detail")
              : (files.error ?? t("stream.error.detail"))
        }
      >
        {files.status === "error" ? (
          <Button size="sm" variant="outline" onClick={props.onRetry}>
            <RotateCcwIcon className="size-3.5" />
            {t("stream.retry")}
          </Button>
        ) : null}
        {files.status === "oversized" && props.filesUrl ? (
          <OpenOnHostButton url={props.filesUrl} hostName={props.hostName} />
        ) : null}
      </DiffNotice>
    );
  }

  return (
    <div
      ref={viewportRef}
      className={cn("relative flex min-h-0 min-w-0 flex-1 flex-col", props.className)}
    >
      {props.findBar}
      <Virtualizer
        // Find makes the scroller focusable (a click into the diff lands there, so
        // keyboard scrolling keeps working): a ring for keyboard focus only.
        className="diff-render-surface min-h-0 flex-1 overflow-auto overscroll-contain outline-hidden [scrollbar-gutter:stable] focus-visible:ring-1 focus-visible:ring-ring/70 focus-visible:ring-inset"
        contentClassName="px-6 pt-4 pb-40 @max-[640px]/reader:px-3"
        config={{ overscrollSize: 600, intersectionObserverMargin: 1200 }}
      >
        {files.files.map((file, fileIndex) => {
          const viewedState: FileViewedState | undefined = state.viewed.states.get(file.path);
          return (
            <DiffFileSection
              key={`${file.renderKey}:${settings.theme}`}
              file={file}
              fileIndex={fileIndex}
              open={state.isOpen(file.path)}
              viewedState={viewedState}
              viewedSupported={state.viewed.supported}
              viewedDisabled={!state.viewed.writable || state.viewed.pendingPaths.has(file.path)}
              threads={state.threadsByPath.get(file.path) ?? EMPTY_THREADS}
              outdatedThreads={state.outdatedByPath.get(file.path) ?? EMPTY_THREADS}
              drafts={state.draftsByPath.get(file.path) ?? EMPTY_DRAFTS}
              threadCounts={state.threadCounts.get(file.path)}
              composer={state.composer?.path === file.path ? state.composer.target : null}
              selection={
                state.selection?.path === file.path
                  ? { range: state.selection.range, final: state.selection.final }
                  : null
              }
              expansionBlocked={state.expansionBlocked.has(file.renderKey)}
              settings={settings}
              actionsRef={actionsRef}
            />
          );
        })}
      </Virtualizer>
    </div>
  );
}

/**
 * Files on a host whose provider cannot produce the change request's diff
 * here: say so once and send the reader to the host (no tools, no reads).
 */
export function DiffUnavailable(props: {
  readonly hostName: string;
  readonly url: string | null;
  readonly className?: string | undefined;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  return (
    <DiffNotice
      className={props.className}
      title={t("stream.unavailable.title")}
      detail={t("stream.unavailable.detail", { host: props.hostName })}
    >
      {props.url ? <OpenOnHostButton url={props.url} hostName={props.hostName} /> : null}
    </DiffNotice>
  );
}

function DiffNotice(props: {
  readonly title: string;
  readonly detail: string;
  readonly className?: string | undefined;
  readonly children?: ReactNode;
}) {
  return (
    <div
      className={cn("flex min-h-0 flex-1 items-start justify-center px-6 pt-24", props.className)}
    >
      <div className="max-w-sm space-y-3 text-center">
        <p className="text-[13px] font-medium text-foreground">{props.title}</p>
        <p className="text-xs text-muted-foreground">{props.detail}</p>
        <div className="flex items-center justify-center gap-2 pt-1 empty:hidden">
          {props.children}
        </div>
      </div>
    </div>
  );
}

function OpenOnHostButton(props: { readonly url: string; readonly hostName: string }) {
  const t = useTranslation(pullRequestsChangesMessages);
  return (
    <Button
      size="sm"
      variant="outline"
      onClick={() => openExternalLink(props.url, t("stream.openFailed"))}
    >
      <ExternalLinkIcon className="size-3.5" />
      {t("stream.openOnHost", { host: props.hostName })}
    </Button>
  );
}
