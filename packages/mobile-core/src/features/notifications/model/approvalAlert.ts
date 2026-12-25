import { pendingApprovalReason, type PendingApproval } from "@ryco/client-runtime/state/session";
import { THREAD_ALERT_COPY } from "@ryco/client-runtime/state/settings";

/**
 * Approving from an alert is approving what the alert said. The machine may have cut a command
 * short to fit it in, or left its reason out, and iOS hides the text altogether where previews
 * are off. So an alert offers Approve only with the whole request in its text, and the core
 * approves only when that text is the whole request it knows from the machine.
 *
 * `ThreadAlert.swift` builds the text; `approvalAlert.vectors.json` holds both to the same.
 */

/** What stood on the alert when a person answered it. */
export interface ShownAlert {
  readonly title: string;
  readonly body: string;
  /** iOS shows an alert's text wherever it appears, also while the phone is locked. */
  readonly previewsAlways: boolean;
}

/** The words for each request; the approval card uses the same. */
export const APPROVAL_KIND_LABEL: Record<PendingApproval["requestKind"], string> = {
  command: "Run command",
  "file-read": "Read file",
  "file-change": "Change file",
};

/** Where a machine cuts what it asks about (`truncateDetail` in `apps/server`). */
const DETAIL_LIMIT = 180;
/** An opened alert on the smallest iPhone shows this much without scrolling. */
const MAX_LENGTH = 200;
const MAX_LINES = 4;
/** Text that shows nothing, or changes how the text around it reads. */
const DECEPTIVE = /[\p{Cc}\p{Cf}\p{Cn}\p{Co}\p{Cs}\p{Zl}\p{Zp}]/u;
/** Letters and marks that show nothing, and every space but the plain one. */
const BLANK =
  /[\u00a0\u115f\u1160\u1680\u2000-\u200a\u202f\u205f\u2800\u3000\u3164\uffa0]|\u034f|[\u17b4-\u17b5]|[\u180b-\u180f]|[\ufe00-\ufe0f]|[\u{e0100}-\u{e01ef}]/u;

/** The machine sent only the start of what it asks about. */
export const isDetailCut = (detail: string | undefined): boolean =>
  detail !== undefined && detail.length === DETAIL_LIMIT && detail.endsWith("...");

/** The text of an alert that shows the whole request, or null when no alert can. */
export function wholeApprovalText(
  approval: Pick<PendingApproval, "requestKind" | "detail" | "reason">,
): string | null {
  const detail = approval.detail?.trim() ?? "";
  if (detail === "" || isDetailCut(approval.detail) || isDetailCut(detail)) return null;
  const reason = pendingApprovalReason(approval);
  if (detail.endsWith("…") || reason?.endsWith("…")) return null;
  const text = `${APPROVAL_KIND_LABEL[approval.requestKind]}: ${detail}${
    reason === null ? "" : `\nReason: ${reason}`
  }`;
  const lines = text.split("\n");
  if (text.length > MAX_LENGTH || lines.length > MAX_LINES) return null;
  return lines.some((line) => DECEPTIVE.test(line) || BLANK.test(line)) ? null : text;
}

/** Whether the alert a person approved from showed all of this request. */
export function alertShowsWholeApproval(
  shown: ShownAlert,
  approval: Pick<PendingApproval, "requestKind" | "detail" | "reason">,
): boolean {
  const text = wholeApprovalText(approval);
  return (
    shown.previewsAlways &&
    text !== null &&
    shown.title === THREAD_ALERT_COPY.approval.title &&
    shown.body === text
  );
}
