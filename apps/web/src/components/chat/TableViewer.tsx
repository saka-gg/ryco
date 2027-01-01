// FILE: TableViewer.tsx
// Purpose: A message's table over the chat, at the chat's full width: its headings stay in view
//          while the rows scroll, and its first column while the columns do.
// Layer: Web chat surface (lazy)
// Exports: TableViewer

import { useRef } from "react";

import { useGrowingView } from "../../lib/growFrom";
import { TableCopyMenu } from "./MarkdownTable";
import type { MarkdownTableView } from "./markdownViewers";
import { VIEWER_ICON_BUTTON_CLASS_NAME, VIEWER_ICON_CLASS_NAME } from "./viewerBar";
import { ViewerSheet } from "./ViewerSheet";

export function TableViewer(props: {
  readonly view: MarkdownTableView;
  readonly onClose: () => void;
}) {
  const { view } = props;
  const [viewRef, close] = useGrowingView(view.from, props.onClose);
  const tableRef = useRef<HTMLDivElement>(null);
  return (
    <ViewerSheet
      viewRef={viewRef}
      onClose={close}
      label={view.title}
      closeLabel="Close table"
      title={
        <>
          <span className="min-w-0 truncate" title={view.title}>
            {view.title}
          </span>
          <span className="shrink-0 text-muted-foreground tabular-nums">
            {view.rowCount === 1 ? "1 row" : `${view.rowCount} rows`}
          </span>
        </>
      }
      actions={
        <TableCopyMenu
          node={view.node}
          containerRef={tableRef}
          className={`grid cursor-pointer place-items-center outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/70 ${VIEWER_ICON_BUTTON_CLASS_NAME}`}
          iconClassName={VIEWER_ICON_CLASS_NAME}
        />
      }
    >
      <div
        ref={tableRef}
        className="chat-markdown chat-markdown-table-view min-h-0 flex-1 overflow-auto text-foreground/85"
      >
        {view.table}
      </div>
    </ViewerSheet>
  );
}
