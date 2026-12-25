import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import { pullRequestsReviewMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsReview";
import type {
  SourceControlAssigneeCandidate,
  SourceControlChangeRequestDetail,
  SourceControlLabel,
} from "@ryco/contracts";

import type { DetailValue } from "./detailPresentation.ts";
import {
  legacyReviewDraftNote,
  REVIEW_DRAFT_HIDDEN,
  reviewCommentsNote,
} from "./model/pullRequestConfirmations.ts";
import { pullRequestLabelColor } from "./model/pullRequestGlyphModel.ts";
import {
  pullRequestDetailsEdit,
  pullRequestListEdit,
  requestedReviewerLogins,
} from "./model/pullRequestPeopleModel.ts";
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
  return { id, kind, threadId, start, ...start, initial, chosen: initial, query: "" };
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

const PICKER = {
  reviewers: {
    title: "Reviewers",
    placeholder: "Search people",
    empty: "Nobody else can review pull requests in this repository.",
  },
  labels: {
    title: "Labels",
    placeholder: "Search labels",
    empty: "This repository has no labels yet.",
  },
} as const;

const draftWords = pullRequestsChangesMessages.source;
const reviewWords = pullRequestsReviewMessages.source;

/** What the form says and whether its button works. */
export function sheetState(
  sheet: OpenSheet,
  context: {
    readonly control: PullRequestActionsControl;
    readonly draft: PullRequestReviewDraftControl;
    /** What is on screen is being read again: typing goes on, sending waits. */
    readonly rechecking: boolean;
    readonly canReply: boolean;
    readonly picker: PickerAnswer;
    readonly rows: number;
  },
): Sheet {
  const { control, draft, picker } = context;
  const blocked = control.blockedReason !== null;
  const base: Sheet = {
    kind: sheet.kind,
    id: sheet.id,
    title: "",
    submitLabel: "",
    canSubmit: false,
    busy: control.pending !== null,
    notes: control.blockedReason === null || context.rechecking ? [] : [control.blockedReason],
    error: control.error,
    titleText: null,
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
        title: "Review",
        submitLabel: control.pending === "review" ? "Sending…" : "Submit",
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
        bodyPlaceholder:
          draft.event === "approve" ? "Leave a comment (optional)" : "Leave a comment",
        options: (control.review?.options ?? []).map((option) => ({
          id: option.event,
          label: option.label,
          detail: null,
          selected: option.event === draft.event,
          disabled: option.disabled || !editable,
        })),
        adoptLabel:
          draft.access === "legacy" && control.draftTarget && control.pending === null
            ? "Use draft for this review"
            : null,
        discardLabel: draft.discardLocal && editable ? draftWords["transfer.discard"] : null,
      };
    }
    case "merge": {
      const { merge } = control;
      const label = control.pending === "merge" ? "Merging…" : null;
      return {
        ...base,
        title: "Merge",
        submitLabel: label ?? "Merge",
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
            : { label: "Delete the branch after merging", on: control.deleteBranch },
        confirmLabel: label ?? merge?.confirmLabel ?? null,
      };
    }
    case "edit":
      return {
        ...base,
        title: "Edit",
        submitLabel: control.pending === "update" ? "Saving…" : "Save",
        canSubmit:
          free &&
          control.edits.edit &&
          sheet.title.trim().length > 0 &&
          pullRequestDetailsEdit(sheet.start, sheet) !== null,
        titleText: sheet.title,
        bodyText: sheet.body,
        bodyPlaceholder: "Describe the change. Type @ or # to mention.",
      };
    case "comment":
      return {
        ...base,
        title: "Comment",
        submitLabel: control.pending === "comment" ? "Saving…" : "Post",
        canSubmit: free && control.edits.comment && sheet.body.trim().length > 0,
        bodyText: sheet.body,
        bodyPlaceholder: "Write a comment. Type @ or # to mention.",
        editable: control.pending !== "comment",
      };
    case "reply":
      return {
        ...base,
        title: reviewWords["reply.label"],
        submitLabel: control.pending === "thread-reply" ? "Sending…" : reviewWords["reply.submit"],
        canSubmit: free && context.canReply && sheet.body.trim().length > 0,
        bodyText: sheet.body,
        bodyPlaceholder: reviewWords["thread.reply"],
        editable: control.pending !== "thread-reply",
      };
    case "reviewers":
    case "labels": {
      const words = PICKER[sheet.kind];
      return {
        ...base,
        title: words.title,
        submitLabel: control.pending === "update" ? "Saving…" : "Save",
        canSubmit:
          free &&
          control.edits[sheet.kind] &&
          pullRequestListEdit(sheet.initial, sheet.chosen) !== null,
        search: {
          placeholder: words.placeholder,
          message:
            picker.error ??
            (picker.items === null
              ? "Loading…"
              : context.rows > 0
                ? null
                : sheet.query.trim().length > 0
                  ? "Nothing matches the search."
                  : words.empty),
        },
      };
    }
  }
}
