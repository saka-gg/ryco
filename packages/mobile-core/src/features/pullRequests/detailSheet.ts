import { i18n } from "@ryco/client-runtime/i18n";
import { pullRequestsReviewMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsReview";
import type {
  SourceControlAssigneeCandidate,
  SourceControlChangeRequestDetail,
  SourceControlLabel,
} from "@ryco/contracts";

import { splitFilePath } from "@ryco/client-runtime/state/pull-request-review";

import type { DetailValue } from "./detailPresentation.ts";
import {
  legacyReviewDraftNote,
  REVIEW_DRAFT_HIDDEN,
  reviewCommentsNote,
} from "./model/pullRequestConfirmations.ts";
import type { LineTarget } from "./lineComments.ts";
import { pullRequestLabelColor } from "./model/pullRequestGlyphModel.ts";
import {
  pullRequestDetailsEdit,
  pullRequestListEdit,
  requestedReviewerLogins,
} from "./model/pullRequestPeopleModel.ts";
import { hostReason, pullRequestText } from "./presentation.ts";
import type {
  PullRequestActionsControl,
  PullRequestReviewDraftControl,
} from "./pullRequestActions.ts";

type Sheet = NonNullable<DetailValue["state"]["sheet"]>;
type PickerRow = DetailValue["lists"]["picker"][number];
export type SheetKind = Sheet["kind"];

/**
 * The form the reader opened. It edits from the values it opened with, not the
 * latest read: the pull request is read again while it is open, and diffing
 * against a fresh read would send back someone else's change undone.
 */
export interface OpenSheet {
  readonly id: number;
  readonly kind: SheetKind;
  /** The review thread a reply answers. */
  readonly threadId: string | null;
  readonly start: { readonly title: string; readonly body: string };
  readonly title: string;
  readonly body: string;
  /** The requested reviewers or the labels when it opened, and the ones picked now. */
  readonly initial: ReadonlyArray<string>;
  readonly chosen: ReadonlyArray<string>;
  readonly query: string;
  /** What a comment on lines is about. */
  readonly target: LineTarget | null;
}

export function openSheetFor(
  id: number,
  kind: SheetKind,
  threadId: string | null,
  detail: SourceControlChangeRequestDetail,
): OpenSheet {
  const start =
    kind === "edit" ? { title: detail.title, body: detail.body } : { title: "", body: "" };
  const initial =
    kind === "reviewers"
      ? requestedReviewerLogins(detail)
      : kind === "labels"
        ? (detail.labels ?? []).map((label) => label.name)
        : [];
  return { id, kind, threadId, start, ...start, initial, chosen: initial, query: "", target: null };
}

export interface PickerAnswer {
  readonly items: ReadonlyArray<Omit<PickerRow, "selected">> | null;
  readonly error: string | null;
}

export const personItem = (person: SourceControlAssigneeCandidate) => ({
  id: person.login,
  title: person.login,
  detail: person.displayName ?? null,
  color: null,
});

export const labelItem = (label: SourceControlLabel) => ({
  id: label.name,
  title: label.name,
  detail: label.description ?? null,
  color: pullRequestLabelColor(label.color),
});

/** The rows that match the search, chosen ones the host's list leaves out included. */
export function pickerRows(sheet: OpenSheet, answer: PickerAnswer): ReadonlyArray<PickerRow> {
  const needle = sheet.query.trim().toLowerCase();
  const known = new Set((answer.items ?? []).map((item) => item.id));
  const chosen = new Set(sheet.chosen);
  return [
    ...sheet.initial
      .filter((id) => !known.has(id))
      .map((id) => ({ id, title: id, detail: null, color: null })),
    ...(answer.items ?? []),
  ]
    .filter(
      (item) =>
        needle.length === 0 ||
        item.title.toLowerCase().includes(needle) ||
        (item.detail?.toLowerCase().includes(needle) ?? false),
    )
    .map((item) => ({ ...item, selected: chosen.has(item.id) }));
}

const reviewText = () => i18n.translator(i18n.getSnapshot(), pullRequestsReviewMessages);

/** What the form says and whether its button works. */
export function sheetState(
  sheet: OpenSheet,
  context: {
    readonly control: PullRequestActionsControl;
    readonly draft: PullRequestReviewDraftControl;
    /** What is on screen is being read again: typing goes on, sending waits. */
    readonly rechecking: boolean;
    readonly canReply: boolean;
    /** The review on this phone takes comments now. */
    readonly canWrite: boolean;
    readonly picker: PickerAnswer;
    readonly rows: number;
  },
): Sheet {
  const { control, draft, picker } = context;
  const t = pullRequestText();
  const blocked = control.blockedReason !== null;
  const base: Sheet = {
    kind: sheet.kind,
    id: sheet.id,
    title: "",
    submitLabel: "",
    canSubmit: false,
    busy: control.pending !== null,
    notes: control.blockedReason === null || context.rechecking ? [] : [control.blockedReason],
    error: hostReason(control.error),
    quote: null,
    titleText: null,
    titleLabel: t("edit.titleField"),
    bodyText: null,
    bodyPlaceholder: "",
    editable: true,
    options: [],
    deleteBranch: null,
    confirmLabel: null,
    adoptLabel: null,
    discardLabel: null,
    search: null,
  };
  const free = !blocked && control.pending === null;
  switch (sheet.kind) {
    case "review": {
      const editable = free && draft.access === "ready";
      return {
        ...base,
        title: t("review"),
        submitLabel: control.pending === "review" ? t("sending") : t("review.submit"),
        canSubmit: editable && control.review !== null,
        editable: editable || (context.rechecking && control.pending === null),
        notes: [
          ...base.notes,
          ...[
            draft.access === "hidden" && !blocked ? REVIEW_DRAFT_HIDDEN : null,
            draft.access === "legacy" && control.draftTarget
              ? legacyReviewDraftNote(control.draftTarget)
              : null,
            reviewCommentsNote(draft.comments),
            draft.outdatedNote,
            control.review?.authorNote ?? null,
          ].filter((note) => note !== null),
        ],
        bodyText: draft.summary,
        bodyPlaceholder: t(draft.event === "approve" ? "review.commentOptional" : "review.comment"),
        options: (control.review?.options ?? []).map((option) => ({
          id: option.event,
          label: option.label,
          detail: null,
          selected: option.event === draft.event,
          disabled: option.disabled || !editable,
        })),
        adoptLabel:
          draft.access === "legacy" && control.draftTarget && control.pending === null
            ? t("review.adopt")
            : null,
        discardLabel: draft.discardLocal && editable ? t("review.discard") : null,
      };
    }
    case "merge": {
      const { merge } = control;
      const label = control.pending === "merge" ? t("merge.busy") : null;
      return {
        ...base,
        title: t("merge"),
        submitLabel: label ?? t("merge"),
        canSubmit: free && merge !== null,
        options: (merge?.methods ?? []).map((option) => ({
          id: option.method,
          label: option.label,
          detail: option.disabledReason,
          selected: option.method === merge?.method,
          disabled: option.disabledReason !== null || control.pending !== null,
        })),
        deleteBranch:
          control.deleteBranch === null
            ? null
            : { label: t("merge.deleteBranch"), on: control.deleteBranch },
        confirmLabel: label ?? merge?.confirmLabel ?? null,
      };
    }
    case "edit":
      return {
        ...base,
        title: t("edit"),
        submitLabel: control.pending === "update" ? t("saving") : t("save"),
        canSubmit:
          free &&
          control.edits.edit &&
          sheet.title.trim().length > 0 &&
          pullRequestDetailsEdit(sheet.start, sheet) !== null,
        titleText: sheet.title,
        bodyText: sheet.body,
        bodyPlaceholder: t("edit.body"),
      };
    case "comment":
      return {
        ...base,
        title: t("comment"),
        submitLabel: control.pending === "comment" ? t("saving") : t("comment.post"),
        canSubmit: free && control.edits.comment && sheet.body.trim().length > 0,
        bodyText: sheet.body,
        bodyPlaceholder: t("comment.body"),
        editable: control.pending !== "comment",
      };
    case "reply":
      return {
        ...base,
        title: reviewText()("reply.label"),
        submitLabel:
          control.pending === "thread-reply" ? t("sending") : reviewText()("reply.submit"),
        canSubmit: free && context.canReply && sheet.body.trim().length > 0,
        bodyText: sheet.body,
        bodyPlaceholder: reviewText()("thread.reply"),
        editable: control.pending !== "thread-reply",
      };
    case "line-comment": {
      const { target } = sheet;
      if (target === null) return base;
      const isNew = target.commentId === null;
      const isWritten = sheet.body.trim() !== "" && (isNew || sheet.body !== sheet.start.body);
      return {
        ...base,
        title: t(isNew ? "comment" : "line.edit"),
        submitLabel: t(isNew ? "line.add" : "save"),
        // Nothing is sent, so nothing on its way is in the way.
        busy: false,
        error: context.canWrite ? null : hostReason(control.blockedReason),
        canSubmit: context.canWrite && isWritten,
        notes: [t("line.note")],
        quote: {
          label: [splitFilePath(target.path).name, target.label].filter(Boolean).join(" · "),
          kinds: target.quote?.kinds ?? "",
          text: target.quote?.text ?? "",
        },
        bodyText: sheet.body,
        bodyPlaceholder: t("line.prompt"),
        discardLabel: isNew || !context.canWrite ? null : t("line.delete"),
      };
    }
    case "reviewers":
    case "labels": {
      return {
        ...base,
        title: t(sheet.kind),
        submitLabel: control.pending === "update" ? t("saving") : t("save"),
        canSubmit:
          free &&
          control.edits[sheet.kind] &&
          pullRequestListEdit(sheet.initial, sheet.chosen) !== null,
        search: {
          placeholder: t(`${sheet.kind}.search`),
          message:
            picker.error ??
            (picker.items === null
              ? t("picker.loading")
              : context.rows > 0
                ? null
                : sheet.query.trim().length > 0
                  ? t("picker.noMatch")
                  : t(`${sheet.kind}.empty`)),
        },
      };
    }
  }
}
