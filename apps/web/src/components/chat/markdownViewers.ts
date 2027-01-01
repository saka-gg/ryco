import { createContext, type ReactNode } from "react";

import type { TableHastNode } from "../../lib/markdownTableCopy";
import type { ExpandedImagePreview } from "./ExpandedImagePreview";

/** A table of a message, opened over the chat. */
export interface MarkdownTableView {
  readonly title: string;
  readonly rowCount: number;
  /** The rendered table, as its message shows it. */
  readonly table: ReactNode;
  readonly node: TableHastNode;
  /** The table it was opened from: the view grows out of it, and closes back into it. */
  readonly from: HTMLElement;
}

/** What opens a message's images and tables larger; null where nothing does. */
export interface MarkdownViewers {
  readonly openImage: (preview: ExpandedImagePreview) => void;
  readonly openTable: (view: MarkdownTableView) => void;
}

export const MarkdownViewersContext = createContext<MarkdownViewers | null>(null);

/** Set inside a link: an image there follows the link instead of opening larger. */
export const InsideMarkdownLinkContext = createContext(false);
