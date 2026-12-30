import { splitFilePath, adjacentFilePath } from "@ryco/client-runtime/state/pull-request-review";

import type { TopicValue } from "../../bridge/implement.ts";
import { derived } from "../../bridge/source.ts";
import { diffRanges, showsLine } from "../review/model/diffDocument.ts";
import {
  diffLabels,
  diffProblem,
  diffWords,
  wireDiff,
  type ShownLines,
} from "../review/diffWire.ts";
import { lineWords } from "../review/lineWords.ts";
import type { pullRequestsContract } from "./contract.ts";
import { viewedMark, type FileRules } from "./detailPresentation.ts";
import { createFileComments, hasLines } from "./lineComments.ts";
import type { PullRequestPatchFile } from "./model/pullRequestDiffModel.ts";
import {
  nextUnviewedPath,
  type PullRequestDiffAnchor,
} from "./model/pullRequestFileReviewModel.ts";
import { hostReason, pullRequestText } from "./presentation.ts";
import type { PullRequestDiffReading } from "./pullRequestDiff.ts";

/** What the file topic says for one reading; no reads and no state here. */

export type FileValue = TopicValue<(typeof pullRequestsContract)["topics"]["file"]>;
type FileState = FileValue["state"];

/** A comment, or a link, finds its place in the lines on screen. */
const createAnchorCheck = () =>
  derived(
    ({
      file,
      line,
      side,
    }: {
      readonly file: PullRequestPatchFile;
      readonly line: PullRequestDiffAnchor["line"];
      readonly side: PullRequestDiffAnchor["side"];
    }) =>
      hasLines(file) && diffRanges(file.patch).some((range) => showsLine(range, { line, side })),
  );

/** One screen's lines, built again only for another patch. */
const createFileDocument = () =>
  derived(
    (input: {
      readonly t: ReturnType<typeof diffWords>;
      readonly file: PullRequestPatchFile;
      readonly revision: string;
      readonly hidesWhitespace: boolean;
    }) => {
      // Only the patch is here: what it leaves out cannot be opened.
      const { value, ...shown } = wireDiff(
        input.t,
        input.file,
        { text: input.file.patch, revision: input.revision },
        null,
        input.hidesWhitespace,
      );
      return {
        shown,
        ranges: diffRanges(input.file.patch, input.hidesWhitespace),
        rows: [{ id: "diff", value }],
      };
    },
  );

/** What one file's topic keeps between its readings. */
export const createFileMemo = () => ({
  documentOf: createFileDocument(),
  commentsOf: createFileComments(),
  showsAnchor: createAnchorCheck(),
});
export type FileMemo = ReturnType<typeof createFileMemo>;

function messageOf(input: {
  readonly diff: PullRequestDiffReading;
  readonly file: PullRequestPatchFile | undefined;
  readonly shown: ShownLines | null;
  readonly supported: boolean;
  readonly loadError: string | null;
  readonly commit: string | undefined;
  readonly hostName: string;
  readonly filesUrl: string | null;
}): FileState["message"] {
  const { diff, file, hostName } = input;
  const t = pullRequestText();
  const url = input.filesUrl;
  const open = url === null ? null : { label: t("detail.open", { host: hostName }), url };
  if (input.loadError !== null) {
    return {
      title: t("file.failed"),
      detail: input.loadError,
      retryLabel: t("empty.retry"),
      open: null,
    };
  }
  if (!input.supported) {
    return {
      title: t("file.unsupported"),
      detail: t("file.unsupportedDetail", { host: hostName }),
      retryLabel: null,
      open,
    };
  }
  switch (diff.status) {
    case "waiting":
    case "loading":
      return null;
    case "oversized":
      return {
        title: t("file.oversized"),
        detail: t("file.oversizedDetail", { host: hostName }),
        retryLabel: null,
        open,
      };
    case "error":
      return {
        title: t("file.failed"),
        detail: hostReason(diff.error) ?? "",
        retryLabel: t("empty.retry"),
        open,
      };
    case "ready": {
      if (file === undefined) {
        return {
          title: t("file.missing"),
          detail: t(input.commit === undefined ? "file.missingDetail" : "file.missingCommit"),
          retryLabel: null,
          open: null,
        };
      }
      const problem = diffProblem(
        diffWords(),
        { binary: file.binary, patchChars: file.patch.length },
        input.shown,
      );
      return problem && { ...problem, retryLabel: null, open };
    }
  }
}

function advanceOf(
  path: string,
  paths: ReadonlyArray<string>,
  rules: Pick<FileRules, "progress" | "canMark">,
): FileState["advance"] {
  const { progress } = rules;
  if (progress === null || !paths.includes(path)) return null;
  const t = pullRequestText();
  const next = nextUnviewedPath(paths, progress.stateByPath, path);
  const marks = rules.canMark && progress.stateByPath.get(path) !== "viewed";
  return {
    label: marks
      ? t(next === null ? "file.viewedFinish" : "file.viewedNext")
      : t(next === null ? "file.finish" : "file.nextUnviewed"),
    marks,
    path: next,
  };
}

export function fileValue(input: {
  readonly documentOf: FileMemo["documentOf"];
  readonly title: string;
  readonly path: string;
  readonly diff: PullRequestDiffReading;
  /** Which patch this is; another one starts the lines over. */
  readonly revision: string;
  readonly hidesWhitespace: boolean;
  readonly blocked: FileState["blocked"];
  /** The host shares changes, as far as is known. */
  readonly supported: boolean;
  readonly loadError: string | null;
  readonly commit: string | undefined;
  readonly hostName: string;
  readonly filesUrl: string | null;
  readonly anchor: PullRequestDiffAnchor | null;
  readonly rules: Pick<FileRules, "progress" | "canMark" | "marking">;
  readonly canCopyWebLink: boolean;
  readonly commentsOf: (ranges: ReturnType<typeof diffRanges>) => FileValue["lists"]["comments"];
  readonly canComment: boolean;
  /** "Review · 2"; null without comments to send. */
  readonly reviewLabel: string | null;
}): FileValue {
  const { path, diff, blocked } = input;
  const t = pullRequestText();
  const words = diffWords();
  const paths = diff.files?.map((entry) => entry.path) ?? [];
  const at = paths.indexOf(path);
  const file = diff.files?.[at];
  const readable = blocked === null && file !== undefined && hasLines(file);
  const built = readable
    ? input.documentOf({
        t: words,
        file,
        revision: input.revision,
        hidesWhitespace: input.hidesWhitespace,
      })
    : null;
  const comments = built === null ? [] : input.commentsOf(built.ranges);
  const message = messageOf({ ...input, file, shown: built?.shown ?? null });
  return {
    state: {
      title: input.title,
      name: splitFilePath(path).name,
      path,
      detail: [
        file && words("file.position", { position: at + 1, count: paths.length }),
        input.commit && t("file.commit", { commit: input.commit.slice(0, 8) }),
        file?.previousPath && words("file.renamedFrom", { path: file.previousPath }),
      ]
        .filter(Boolean)
        .join(" · "),
      additions: file === undefined || file.binary ? null : file.additions,
      deletions: file === undefined || file.binary ? null : file.deletions,
      previousFile: at < 0 ? null : adjacentFilePath(paths, path, -1),
      nextFile: at < 0 ? null : adjacentFilePath(paths, path, 1),
      loading: blocked === null && message === null && built === null,
      blocked,
      message: blocked === null ? message : null,
      canShare: file !== undefined && file.patch !== "",
      labels: diffLabels(words),
      viewed: file === undefined ? null : viewedMark(path, input.rules),
      advance: advanceOf(path, paths, input.rules),
      linked: input.anchor,
      commenting: input.canComment && message === null && built !== null ? lineWords() : null,
      comments:
        comments.length === 0
          ? null
          : {
              count: comments.length,
              label: t("file.nextComment", { count: comments.length }),
            },
      reviewLabel: input.reviewLabel,
      webLinkLabel: input.canCopyWebLink && file !== undefined ? t("detail.webLink") : null,
    },
    lists:
      blocked === null && message === null && built !== null
        ? { diff: built.rows, comments }
        : { diff: [], comments: [] },
  };
}
