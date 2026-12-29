import { TEMPORARY_THREAD_TITLE } from "@ryco/shared/temporaryThreadTitle";

import type { InboxThreadRow } from "./inboxModel.ts";

/** What an inbox row says beyond its own fields. */
export interface InboxRowText {
  /** The delegating chat a child names while it is listed on its own. */
  readonly parentTitle: string | null;
  /** The state in words; an idle or settled row's section says it already. */
  readonly status: string | null;
  /** "Until Mon, 9:00 AM", on a snoozed row. */
  readonly snoozed: string | null;
  readonly accessibilityLabel: string;
}

export function inboxRowText(
  row: InboxThreadRow,
  /** Inside its parent's open group a child does not name the parent again. */
  { showParent }: { readonly showParent: boolean },
): InboxRowText {
  const parentTitle = showParent ? (row.parentTitle ?? null) : null;
  return {
    parentTitle,
    status: row.state !== "idle" && row.state !== "settled" ? row.statusLabel : null,
    snoozed: row.snoozedUntil
      ? `Until ${new Date(row.snoozedUntil).toLocaleString(undefined, {
          weekday: "short",
          hour: "numeric",
          minute: "2-digit",
        })}`
      : null,
    accessibilityLabel: [
      row.title,
      parentTitle ? `Delegated from ${parentTitle}` : null,
      row.contextLabel,
      row.isChat ? null : row.isWorktree ? "Worktree" : "Original directory",
      row.woke === true ? "Woke from snooze" : row.statusLabel,
      row.roleLabel,
      row.temporary ? TEMPORARY_THREAD_TITLE : null,
      // The queue's sentence, not its short mark: "2 queued follow-ups: Paused after an error".
      row.followUpQueue?.title,
      row.changeRequest?.accessibilityLabel,
      row.providerLabel ? `Provider: ${row.providerLabel}` : null,
      row.messageMatch ? `Message match: ${row.messageMatch.snippet}` : null,
    ]
      .filter(Boolean)
      .join(", "),
  };
}
