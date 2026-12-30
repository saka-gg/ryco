import { sourceTranslator } from "@ryco/client-runtime/i18n";
import { mobileFileSearchMessages } from "@ryco/client-runtime/i18n/messages/mobileFileSearch";
import {
  groupContentSearchMatches,
  type ContentSearchFileGroup,
  type WorkspaceContentSearchSnapshot,
} from "@ryco/client-runtime/state/files";
import type { ProjectContentMatch, ProjectContentMatchRange } from "@ryco/contracts";

const english = sourceTranslator(mobileFileSearchMessages);

export type Row =
  | { readonly kind: "file"; readonly key: string; readonly group: ContentSearchFileGroup }
  | { readonly kind: "match"; readonly key: string; readonly match: ProjectContentMatch };

/** Keep keys stable across pages, even if a node sends the same line more than once. */
export function searchRows(matches: readonly ProjectContentMatch[]): Row[] {
  const rows: Row[] = [];
  for (const group of groupContentSearchMatches(matches)) {
    rows.push({ kind: "file", key: `f:${group.path}`, group });
    const occurrences = new Map<number, number>();
    for (const match of group.matches) {
      const index = occurrences.get(match.lineNumber) ?? 0;
      occurrences.set(match.lineNumber, index + 1);
      rows.push({
        kind: "match",
        key: `m:${group.path}:${match.lineNumber}:${index}`,
        match,
      });
    }
  }
  return rows;
}

/** Search failures can include private paths and server details. Render the reason only. */
function searchError(snapshot: WorkspaceContentSearchSnapshot | null, t: typeof english) {
  if (snapshot?.status !== "error") return null;
  if (snapshot.error?.reason === "cursor") return t("cursor");
  return t(snapshot.matches.length ? "pageFailed" : "failed");
}

export function searchView(snapshot: WorkspaceContentSearchSnapshot | null, t = english) {
  const count = snapshot?.matches.length ?? 0;
  const ready = snapshot?.status === "ready";
  const canPage = ready && snapshot.hasMore && !snapshot.capped && !snapshot.loadingMore;
  const empty = ready && !snapshot.hasMore && !count;
  const error = searchError(snapshot, t);
  const status =
    snapshot?.status === "searching" || snapshot?.loadingMore
      ? t("searching")
      : ready
        ? t(snapshot.hasMore ? "matchesMore" : "matches", { count })
        : null;
  const footer =
    snapshot?.status === "tooShort"
      ? t("tooShort")
      : snapshot?.partial
        ? t("partial")
        : snapshot?.capped
          ? t("capped", { count })
          : null;
  return {
    title: t("title"),
    matchCase: t("matchCase"),
    wholeWord: t("wholeWord"),
    status,
    footer,
    empty: empty ? t("empty") : null,
    emptyDetail: empty ? t("emptyDetail") : null,
    more: canPage && !snapshot.stoppedEarly ? t("more") : null,
    keepSearching: canPage && snapshot.stoppedEarly ? t("keepSearching") : null,
    error,
    retry: error ? t("retry") : null,
  };
}

export interface PreviewRun {
  readonly text: string;
  readonly match: boolean;
}

/**
 * A match preview split at its highlighted ranges. Ranges are UTF-16 offsets;
 * clamping and sorting them keeps malformed answers from dropping or
 * repeating text. Each run crosses the bridge as its own Unicode string.
 */
export function previewRuns(
  preview: string,
  ranges: ReadonlyArray<ProjectContentMatchRange>,
): PreviewRun[] {
  const sorted = ranges
    .map((range) => ({
      start: Math.max(0, Math.min(range.start, preview.length)),
      end: Math.max(0, Math.min(range.end, preview.length)),
    }))
    .filter((range) => range.end > range.start)
    .toSorted((left, right) => left.start - right.start);
  const runs: PreviewRun[] = [];
  let cursor = 0;
  for (const range of sorted) {
    // Expand a highlight that would split a surrogate pair at either end.
    const left =
      (preview.codePointAt(range.start - 1) ?? 0) > 0xffff ? range.start - 1 : range.start;
    const end = (preview.codePointAt(range.end - 1) ?? 0) > 0xffff ? range.end + 1 : range.end;
    const start = Math.max(left, cursor);
    if (end <= start) continue;
    if (start > cursor) runs.push({ text: preview.slice(cursor, start), match: false });
    runs.push({ text: preview.slice(start, end), match: true });
    cursor = end;
  }
  if (cursor < preview.length) runs.push({ text: preview.slice(cursor), match: false });
  return runs;
}
