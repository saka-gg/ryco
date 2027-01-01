// FILE: ChangedFilesLine.tsx
// Purpose: The files a turn changed, as one line under its answer that opens onto the list.
// Layer: Web chat timeline
// Exports: ChangedFilesLine

import type { TurnId } from "@ryco/contracts";
import { memo, useState } from "react";

import { summarizeTurnDiffStats } from "../../lib/turnDiffTree";
import type { TurnDiffSummary } from "../../types";
import { usePresentationTier } from "~/hooks/usePresentationTier";
import { cn } from "~/lib/utils";
import { useUiStateStore } from "~/uiStateStore";
import { DisclosureChevron, DisclosureRegion } from "../ui/Disclosure";
import { MAX_VISIBLE_CHANGED_FILES } from "./MessagesTimeline.logic";
import { WINDOW_FILE_ROWS_AFTER, WindowedRows } from "./WindowedRows";
import { DiffStat } from "./workStepParts";

interface ChangedFilesLineProps {
  turnSummary: TurnDiffSummary | undefined;
  undoTurnCount: number | undefined;
  undoDisabled: boolean;
  routeThreadKey: string;
  openDiffTurnId: TurnId | null;
  /** The turn finished just now: the line rises in. */
  entering: boolean;
  onOpenTurnDiff: (turnId: TurnId, filePath?: string) => void;
  onCloseDiff: () => void;
  onUndoTurn: (turnCount: number) => void;
}

type ChangedFile = TurnDiffSummary["files"][number];

const FILE_ROW_HEIGHT_CLASS_NAME = "h-7";
const FILE_LINE_CLASS_NAME = cn(
  FILE_ROW_HEIGHT_CLASS_NAME,
  "flex w-full cursor-pointer items-center gap-2 pl-5 text-left text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70",
);
const ACTION_CLASS_NAME =
  "cursor-pointer text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:underline disabled:cursor-not-allowed disabled:opacity-50";
const fileKey = (file: ChangedFile) => file.path;

export const ChangedFilesLine = memo(function ChangedFilesLine(props: ChangedFilesLineProps) {
  const { turnSummary } = props;
  if (!turnSummary || turnSummary.files.length === 0) return null;
  return <ChangedFiles {...props} turnSummary={turnSummary} />;
});

/** Mounts only with files, so the store is read (and written) for turns that have some. */
function ChangedFiles(props: ChangedFilesLineProps & { turnSummary: TurnDiffSummary }) {
  const { turnSummary, undoTurnCount, routeThreadKey, onOpenTurnDiff } = props;
  const { files, turnId } = turnSummary;
  // The frozen phone tier keeps its open list.
  const isPhoneTier = usePresentationTier() === "phone";
  const expanded = useUiStateStore(
    (store) => store.threadChangedFilesExpandedById[routeThreadKey]?.[turnId] ?? isPhoneTier,
  );
  const setExpanded = useUiStateStore((store) => store.setThreadChangedFilesExpanded);
  const [listsAll, setListsAll] = useState(false);

  const total = summarizeTurnDiffStats(files);
  const diffOpen = props.openDiffTurnId === turnId;
  const visibleFiles = listsAll ? files : files.slice(0, MAX_VISIBLE_CHANGED_FILES);
  const hiddenCount = files.length - visibleFiles.length;
  const openFile = (file: ChangedFile) => onOpenTurnDiff(turnId, file.path);

  return (
    <div
      className={cn(
        "@container mt-[14px] text-[13px]",
        isPhoneTier && "chat-final-diff-section",
        props.entering && "timeline-rise",
      )}
      data-changed-files={turnId}
    >
      <div className="flex h-9 items-center gap-2 border-t border-border">
        <button
          type="button"
          data-scroll-anchor-ignore
          aria-expanded={expanded}
          className="flex h-full min-w-0 flex-1 cursor-pointer items-center gap-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring/70"
          onClick={() => setExpanded(routeThreadKey, turnId, !expanded)}
        >
          <DisclosureChevron open={expanded} className="size-3" />
          <span className="min-w-0 truncate">
            {`${files.length} ${files.length === 1 ? "file" : "files"} changed`}
          </span>
          <DiffStat additions={total.additions} deletions={total.deletions} />
        </button>
        <div className="flex shrink-0 items-center gap-[14px] @max-[480px]:gap-2.5">
          {undoTurnCount === undefined ? null : (
            <button
              type="button"
              data-changed-files-undo="true"
              disabled={props.undoDisabled}
              className={ACTION_CLASS_NAME}
              onClick={() => props.onUndoTurn(undoTurnCount)}
            >
              Undo
            </button>
          )}
          <button
            type="button"
            aria-label={diffOpen ? "Close diff" : "Review changes"}
            className={ACTION_CLASS_NAME}
            onClick={() =>
              diffOpen ? props.onCloseDiff() : onOpenTurnDiff(turnId, files[0]?.path)
            }
          >
            {diffOpen ? "Close" : "Review"}
          </button>
        </div>
      </div>
      <DisclosureRegion open={expanded} still>
        {visibleFiles.length > WINDOW_FILE_ROWS_AFTER ? (
          // "Show more" on a huge checkpoint renders only the rows in view.
          <WindowedRows
            rows={visibleFiles}
            rowKey={fileKey}
            renderRow={(file) => <ChangedFileRow file={file} onOpen={openFile} />}
            virtualized
            rowStrideClassName={FILE_ROW_HEIGHT_CLASS_NAME}
          />
        ) : (
          visibleFiles.map((file) => (
            <ChangedFileRow key={file.path} file={file} onOpen={openFile} />
          ))
        )}
        {hiddenCount > 0 || listsAll ? (
          <button
            type="button"
            data-scroll-anchor-ignore
            aria-expanded={listsAll}
            className={FILE_LINE_CLASS_NAME}
            onClick={() => setListsAll(!listsAll)}
          >
            {listsAll
              ? "Show less"
              : `Show ${hiddenCount} more ${hiddenCount === 1 ? "file" : "files"}`}
          </button>
        ) : null}
      </DisclosureRegion>
    </div>
  );
}

function ChangedFileRow(props: { file: ChangedFile; onOpen: (file: ChangedFile) => void }) {
  const { file } = props;
  return (
    <button
      type="button"
      data-changed-file-row="true"
      title={file.path}
      className={FILE_LINE_CLASS_NAME}
      onClick={() => props.onOpen(file)}
    >
      <span className="min-w-0 truncate">{file.path}</span>
      <span className="ml-auto shrink-0">
        <DiffStat additions={file.additions ?? 0} deletions={file.deletions ?? 0} />
      </span>
    </button>
  );
}
