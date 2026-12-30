import { i18n } from "@ryco/client-runtime/i18n";
import { pullRequestsReviewMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsReview";
import {
  isReviewDraftCommentOutdated,
  type ReviewDraft,
  type ReviewDraftComment,
} from "@ryco/client-runtime/state/pull-request-review";
import type { ChangeRequestReviewEvent, ChangeRequestReviewThread } from "@ryco/contracts";

import type { TopicValue } from "../../bridge/implement.ts";
import { derived } from "../../bridge/source.ts";
import {
  MAX_DIFF_PATCH_CHARS,
  diffExcerpt,
  showsLine,
  type DiffAnchor,
  type DiffExcerpt,
  type DiffRange,
} from "../review/model/diffDocument.ts";
import type { pullRequestsContract } from "./contract.ts";
import { threadOf, type ThreadRules } from "./detailPresentation.ts";
import type { PullRequestConfirmation } from "./model/pullRequestConfirmations.ts";
import { threadModel } from "./model/pullRequestDetailModel.ts";
import type { PullRequestPatchFile } from "./model/pullRequestDiffModel.ts";
import { pullRequestText } from "./presentation.ts";

/** Comments on the lines of a file: the host's threads, and the reader's own not sent yet. */

type FileComment = TopicValue<
  (typeof pullRequestsContract)["topics"]["file"]
>["lists"]["comments"][number];

/** What a form writes about: lines of the head it was opened on, or a comment written before. */
export interface LineTarget {
  /** The comment that is edited; null for a new one. */
  readonly commentId: string | null;
  readonly path: string;
  readonly label: string;
  readonly from: DiffAnchor;
  readonly to: DiffAnchor;
  readonly headSha: string;
  /** Null for a comment on lines that are not shown any more. */
  readonly quote: DiffExcerpt | null;
}

/** "Line 24", "Old lines 3–5", or both ends where they are on two sides. */
export function linesLabel(from: DiffAnchor, to: DiffAnchor): string {
  const t = pullRequestText();
  const one = ({ side, line }: DiffAnchor) =>
    t(side === "left" ? "line.oldOne" : "line.one", { line: String(line) });
  if (from.side !== to.side) return `${one(from)} – ${one(to)}`;
  if (from.line === to.line) return one(from);
  return t(from.side === "left" ? "line.oldMany" : "line.many", {
    from: String(from.line),
    to: String(to.line),
  });
}

/** The same words with their places left open, for a selection the core does not hear of. */
export function lineWords() {
  const t = pullRequestText();
  const range = { from: "{from}", to: "{to}" };
  return {
    line: t("line.one", { line: "{line}" }),
    lines: t("line.many", range),
    oldLine: t("line.oldOne", { line: "{line}" }),
    oldLines: t("line.oldMany", range),
    comment: t("comment"),
    clear: t("line.clear"),
    hint: t("line.hint"),
  };
}

const draftOf = (comment: ReviewDraftComment, detail: string, canEdit: boolean) => ({
  kind: "draft" as const,
  value: {
    commentId: comment.id,
    label: pullRequestText()("draft"),
    detail,
    body: comment.body,
    editLabel: canEdit ? pullRequestText()("line.edit") : null,
  },
});

/** The comments whose file left the changes, or shows no lines any more, for the list of files. */
export const createStrayDrafts = () =>
  derived(
    (input: {
      readonly drafts: ReviewDraft["comments"];
      readonly files: ReadonlyArray<PullRequestPatchFile> | null;
      readonly canEdit: boolean;
      readonly language: unknown;
    }) => {
      const { drafts, files, canEdit } = input;
      if (files === null || drafts.length === 0) return [];
      const readable = new Set(files.filter(hasLines).map((file) => file.path));
      const stray = drafts.filter((comment) => !readable.has(comment.path));
      if (stray.length === 0) return [];
      return [
        {
          id: "drafts",
          content: {
            kind: "section" as const,
            title: pullRequestText()("files.strayDrafts"),
            detail: null,
          },
        },
        ...stray.map((comment) => ({
          id: `draft:${comment.id}`,
          content: draftOf(comment, comment.path, canEdit),
        })),
      ];
    },
  );

type Anchored = Pick<ReviewDraftComment, "line" | "side" | "startLine" | "startSide">;

function anchorsOf(
  comment: Anchored,
): { readonly from: DiffAnchor; readonly to: DiffAnchor } | null {
  if (comment.line === undefined) return null;
  const to = { line: comment.line, side: comment.side ?? "right" };
  const from = {
    line: comment.startLine ?? to.line,
    side: comment.startSide ?? to.side,
  };
  return { from, to };
}

const threadAnchors = (thread: ChangeRequestReviewThread) =>
  thread.subjectType === "file" || thread.line === null || thread.isOutdated
    ? null
    : anchorsOf({
        line: thread.line,
        side: thread.side,
        ...(thread.startLine == null ? {} : { startLine: thread.startLine }),
        ...(thread.startSide == null ? {} : { startSide: thread.startSide }),
      });

/** The file is one whose lines can be read here. */
export const hasLines = (file: Pick<PullRequestPatchFile, "patch" | "binary">) =>
  !file.binary && file.patch.length <= MAX_DIFF_PATCH_CHARS;

/** The text of a comment written before, with the lines it is about where they still show. */
export function draftTarget(
  comment: ReviewDraftComment,
  file: PullRequestPatchFile | undefined,
  headSha: string | null,
): LineTarget {
  const anchors = anchorsOf(comment);
  const isShown =
    anchors !== null && file !== undefined && !isReviewDraftCommentOutdated(comment, headSha);
  return {
    commentId: comment.id,
    path: comment.path,
    label: anchors === null ? "" : linesLabel(anchors.from, anchors.to),
    from: anchors?.from ?? { line: 0, side: "right" },
    to: anchors?.to ?? { line: 0, side: "right" },
    headSha: comment.headSha,
    quote: isShown ? diffExcerpt(file.patch, anchors.from, anchors.to) : null,
  };
}

/**
 * One file's comments, each with its place among the lines: under the line it ends on, above them
 * all when it is about the file, and below them when its line is not shown or was written on
 * another head, whose numbers would put it under the wrong one.
 */
export const createFileComments = () =>
  derived(
    ({
      path,
      ranges,
      drafts,
      headSha,
      canEdit,
      ...rules
    }: Pick<ThreadRules, keyof ThreadRules> & {
      readonly path: string;
      readonly ranges: ReadonlyArray<DiffRange>;
      readonly drafts: ReviewDraft["comments"];
      readonly headSha: string | null;
      readonly canEdit: boolean;
      readonly nowMs: number;
      readonly language: unknown;
    }): ReadonlyArray<FileComment> => {
      const t = pullRequestText();
      const placeOf = (to: DiffAnchor | undefined, isAboutFile: boolean) => {
        if (isAboutFile) return { place: "top" as const, anchor: null };
        return to !== undefined && ranges.some((range) => showsLine(range, to))
          ? { place: "line" as const, anchor: { line: to.line, side: to.side } }
          : { place: "end" as const, anchor: null };
      };
      return [
        ...rules.threads
          .filter((thread) => thread.path === path)
          .map((thread) => {
            const anchors = threadAnchors(thread);
            return {
              id: `thread:${thread.id}`,
              ...placeOf(anchors?.to, thread.subjectType === "file" && !thread.isOutdated),
              content: {
                kind: "thread" as const,
                value: {
                  ...threadOf(threadModel(thread), rules),
                  location: anchors === null ? "" : linesLabel(anchors.from, anchors.to),
                  opens: null,
                },
              },
            };
          }),
        ...drafts
          .filter((comment) => comment.path === path)
          .map((comment) => {
            const isOutdated = isReviewDraftCommentOutdated(comment, headSha);
            const anchors = isOutdated ? null : anchorsOf(comment);
            return {
              id: `draft:${comment.id}`,
              ...placeOf(anchors?.to, comment.subjectType === "file" && !isOutdated),
              content: draftOf(
                comment,
                isOutdated
                  ? t("draft.outdated")
                  : anchors === null
                    ? ""
                    : linesLabel(anchors.from, anchors.to),
                canEdit,
              ),
            };
          }),
      ];
    },
  );

/** "2 comments · 1 in your review", for every file that has one. */
export const createCommentCounts = () =>
  derived(
    (input: {
      readonly threads: ReadonlyArray<ChangeRequestReviewThread>;
      readonly drafts: ReviewDraft["comments"];
      readonly language: unknown;
    }): ReadonlyMap<string, string> => {
      const words = i18n.translator(i18n.getSnapshot(), pullRequestsReviewMessages);
      const t = pullRequestText();
      const count = (entries: ReadonlyArray<{ readonly path: string }>, path: string) =>
        entries.filter((entry) => entry.path === path).length;
      const open = input.threads.filter((thread) => !thread.isResolved);
      const paths = new Set([...open, ...input.drafts].map((entry) => entry.path));
      return new Map(
        [...paths].map((path) => {
          const [threads, drafts] = [count(open, path), count(input.drafts, path)];
          return [
            path,
            [
              threads > 0 && words("thread.comments", { count: threads }),
              drafts > 0 && t("files.drafts", { count: drafts }),
            ]
              .filter(Boolean)
              .join(" · "),
          ];
        }),
      );
    },
  );

/** Asked before a review goes out: other people read it, and it cannot be taken back. */
export function reviewConfirmation(input: {
  readonly number: number;
  readonly event: ChangeRequestReviewEvent;
  readonly comments: number;
  readonly outdatedNote: string | null;
  readonly summary: string;
}): PullRequestConfirmation {
  const t = pullRequestText();
  const { event, comments } = input;
  return {
    title: t(`review.ask.${event}`, { number: input.number }),
    message: [
      t(`review.sends.${event}`),
      comments > 0 ? t("review.withComments", { count: comments }) : null,
      input.summary.trim() ? t("review.withSummary") : null,
      input.outdatedNote,
    ]
      .filter((line) => line !== null)
      .join(" "),
    confirm: t(`review.confirm.${event}`),
  };
}
