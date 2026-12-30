import { i18n } from "@ryco/client-runtime/i18n";
import { mobileGitMessages } from "@ryco/client-runtime/i18n/messages/mobileGit";
import type { GitPatchFileStatus } from "@ryco/shared/gitPatchFiles";

import type { Diff, DiffLabels } from "./diffSchema.ts";
import {
  buildDiffDocument,
  diffLanguage,
  isOnlyWhitespace,
  MAX_DIFF_LINES,
  MAX_DIFF_PATCH_CHARS,
} from "./model/diffDocument.ts";

// What any of the screens says of one file's diff.

export const diffWords = () => i18n.translator(i18n.getSnapshot(), mobileGitMessages);
export type DiffWords = ReturnType<typeof diffWords>;

/** What is open in one diff: the file as it was read, and which hidden stretches show. */
export interface Expansion {
  readonly source: ReadonlyArray<string>;
  readonly gaps: ReadonlySet<string>;
}

/** What of a patch is on screen. */
export const documentOptions = (
  file: { readonly status: GitPatchFileStatus },
  open: Expansion | null | undefined,
  hidesWhitespace: boolean,
) => ({
  source: open?.source ?? null,
  ...(open ? { expanded: open.gaps } : {}),
  whole: file.status === "added" || file.status === "deleted",
  hidesWhitespace,
});

/** How much there is to show of a patch, counted once with its lines. */
export interface ShownLines {
  readonly lineCount: number;
  /** Nothing, because all that changed is whitespace, which is hidden. */
  readonly onlyWhitespace: boolean;
}

export function wireDiff(
  t: DiffWords,
  file: { readonly path: string; readonly status: GitPatchFileStatus },
  patch: { readonly text: string; readonly revision: string },
  /** Null where the file cannot be read for what the patch leaves out. */
  open: Expansion | null | undefined,
  hidesWhitespace: boolean,
): ShownLines & { readonly value: (typeof Diff)["Type"] } {
  const { lineCount, sections, ...rest } = buildDiffDocument(patch.text, {
    ...documentOptions(file, open, hidesWhitespace),
    noNewline: t("file.noNewline"),
  });
  return {
    lineCount,
    onlyWhitespace: lineCount === 0 && isOnlyWhitespace(patch.text),
    value: {
      ...rest,
      revision: JSON.stringify([patch.revision, open ? [...open.gaps] : [], hidesWhitespace]),
      language: diffLanguage(file.path),
      sections: sections.map(({ hidden, ...section }) => ({
        ...section,
        gap: open === null ? null : section.gap,
        label:
          section.gap === null
            ? ""
            : hidden === null
              ? t(open === null ? "file.unchangedRest" : "file.unchangedEnd")
              : t("file.unchanged", { count: hidden }),
      })),
    },
  };
}

/** Why there are no lines to show though the file is known; null when there are. */
export function diffProblem(
  t: DiffWords,
  file: { readonly binary: boolean; readonly patchChars: number },
  shown: ShownLines | null,
): { readonly title: string; readonly detail: string } | null {
  if (file.binary) return { title: t("file.binaryTitle"), detail: t("file.binaryDetail") };
  if (file.patchChars > MAX_DIFF_PATCH_CHARS) {
    return { title: t("file.largeTitle"), detail: t("file.largeUnread") };
  }
  if (shown === null) return null;
  const { lineCount } = shown;
  if (shown.onlyWhitespace) {
    return { title: t("file.onlyWhitespaceTitle"), detail: t("file.onlyWhitespaceDetail") };
  }
  if (lineCount === 0) return { title: t("file.emptyTitle"), detail: t("file.emptyDetail") };
  if (lineCount > MAX_DIFF_LINES) {
    return { title: t("file.largeTitle"), detail: t("file.largeDetail", { count: lineCount }) };
  }
  return null;
}

export const diffLabels = (t: DiffWords): (typeof DiffLabels)["Type"] => ({
  previous: t("file.previous"),
  next: t("file.next"),
  wrap: t("file.wrap"),
  hideWhitespace: t("file.hideWhitespace"),
  find: t("file.find"),
  share: t("file.share"),
  shareFailed: t("file.shareFailed"),
  copyPath: t("file.copyPath"),
  copyLine: t("file.copyLine"),
  copyBlock: t("file.copyBlock"),
  more: t("file.more"),
  expandHint: t("file.expandHint"),
});
