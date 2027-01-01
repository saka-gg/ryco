// FILE: MarkdownTable.tsx
// Purpose: A table in a message: columns sized by what they hold, in a scroller of its own, with
//          its copy formats and a way to open it over the chat.
// Layer: Chat Markdown
// Exports: MarkdownTable, TableCopyMenu

import { CheckIcon, CopyIcon, Maximize2Icon } from "lucide-react";
import { use, useEffect, useRef, useState, type ReactNode, type RefObject } from "react";

import { usePresentationTier } from "../../hooks/usePresentationTier";
import type { MarkdownTableCopyFormat, TableHastNode } from "../../lib/markdownTableCopy";
import { writePendingClipboard } from "../../lib/pendingClipboard";
import { Menu, MenuItem, MenuPopup, MenuTrigger } from "../ui/menu";
import { showCopyFailure } from "./copyFailure";
import { MarkdownViewersContext } from "./markdownViewers";

// The table formats and the image renderer load on first use, kept out of the chat's bundle.
const loadMarkdownTableCopy = () => import("../../lib/markdownTableCopy");

const COPIED_MS = 1200;

const TABLE_COPY_ITEMS: ReadonlyArray<{
  readonly format: MarkdownTableCopyFormat;
  readonly label: string;
  /** What `markdownTableClipboardData` writes, known before it loads. */
  readonly types: readonly string[];
}> = [
  { format: "markdown", label: "Copy as Markdown", types: ["text/plain"] },
  { format: "tsv", label: "Copy as TSV", types: ["text/plain"] },
  { format: "text", label: "Copy as aligned text", types: ["text/plain"] },
  { format: "html", label: "Copy as HTML", types: ["text/html", "text/plain"] },
  { format: "png", label: "Copy as PNG", types: ["image/png"] },
];

/**
 * Copies a table as Markdown, tab-separated values, aligned text, an HTML table or a PNG image.
 * It is serialized from its hast node only when the reader copies.
 */
export function TableCopyMenu(props: {
  readonly node: TableHastNode;
  /** Holds the rendered table, which the image is drawn from. */
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly className: string;
  readonly iconClassName: string;
}) {
  const { node, containerRef } = props;
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  useEffect(() => {
    if (copiedAt === null) return;
    const timeout = setTimeout(() => setCopiedAt(null), COPIED_MS);
    return () => clearTimeout(timeout);
  }, [copiedAt]);
  const copyTable = (item: (typeof TABLE_COPY_ITEMS)[number]) => {
    const element = containerRef.current?.querySelector("table") ?? null;
    const data = loadMarkdownTableCopy().then((module) =>
      module.markdownTableClipboardData(item.format, node, element),
    );
    void writePendingClipboard(item.types, data).then(
      () => setCopiedAt(performance.now()),
      (error: unknown) => showCopyFailure("table", error),
    );
  };
  const isCopied = copiedAt !== null;
  const label = isCopied ? "Copied" : "Copy table";
  return (
    <Menu
      onOpenChange={(open) => {
        // Start loading the formats now; a failure is reported by the copy itself.
        if (open) loadMarkdownTableCopy().catch(() => undefined);
      }}
    >
      <MenuTrigger className={props.className} title={label} aria-label={label}>
        {isCopied ? (
          <CheckIcon className={props.iconClassName} />
        ) : (
          <CopyIcon className={props.iconClassName} />
        )}
      </MenuTrigger>
      <MenuPopup align="end">
        {TABLE_COPY_ITEMS.map((item) => (
          <MenuItem key={item.format} onClick={() => copyTable(item)}>
            {item.label}
          </MenuItem>
        ))}
      </MenuPopup>
    </Menu>
  );
}

/** The heading the table stands under, as its name; the table itself has none. */
function tableTitle(container: HTMLElement): string {
  for (let node = container.previousElementSibling; node; node = node.previousElementSibling) {
    if (/^H[1-6]$/.test(node.tagName)) return node.textContent?.trim() || "Table";
  }
  return "Table";
}

export function MarkdownTable({
  node,
  children,
}: {
  readonly node: TableHastNode | undefined;
  readonly children: ReactNode;
}) {
  // The frozen phone tier keeps its tables as they were: no hover to reveal a button.
  const isPhone = usePresentationTier() === "phone";
  const viewers = use(MarkdownViewersContext);
  const containerRef = useRef<HTMLDivElement>(null);
  const expand = () => {
    const from = containerRef.current;
    if (!from || !node || !viewers) return;
    viewers.openTable({
      title: tableTitle(from),
      rowCount: from.querySelectorAll("tbody tr").length,
      table: children,
      node,
      from,
    });
  };

  return (
    // Focusable, so the view it opens hands the keyboard back to it.
    <div className="chat-markdown-table" ref={containerRef} tabIndex={-1}>
      {!isPhone && node ? (
        <div className="chat-markdown-table-actions">
          {viewers ? (
            <button
              type="button"
              className="chat-markdown-copy-button"
              title="Open larger"
              aria-label="Open table larger"
              onClick={expand}
            >
              <Maximize2Icon className="size-3" />
            </button>
          ) : null}
          <TableCopyMenu
            node={node}
            containerRef={containerRef}
            className="chat-markdown-copy-button chat-markdown-table-copy-button"
            iconClassName="size-3"
          />
        </div>
      ) : null}
      {/* Timeline rows clip horizontal overflow, so wide tables need their own
          contained horizontal scroll instead of being silently cut off. */}
      <div className="chat-markdown-table-scroll">{children}</div>
    </div>
  );
}
