import { pullRequestsChangesMessages } from "@ryco/client-runtime/i18n/messages/pullRequestsChanges";
import {
  GUIDE_SECTIONS,
  type GuideRevision,
  type GuideStop,
} from "@ryco/client-runtime/state/pull-request-review";
import { BookOpenIcon, ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "~/i18n";
import {
  buildReviewGuide,
  reviewGuideMatches,
  type ReviewGuideSnapshot,
} from "./reviewGuide.logic";
import type { PullRequestDiffFiles } from "./usePullRequestDiffFiles";

const PAGE_SIZE = 12;

/** Built only on demand from the patch already in the reader. */
export function ReviewGuide({
  revision,
  files,
  onSelect,
}: {
  readonly revision: GuideRevision | null;
  readonly files: PullRequestDiffFiles;
  readonly onSelect: (stop: GuideStop) => void;
}) {
  const t = useTranslation(pullRequestsChangesMessages);
  const [snapshot, setSnapshot] = useState<ReviewGuideSnapshot | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const ready =
    revision &&
    files.status === "ready" &&
    files.headSha === revision.head &&
    !files.isFetching &&
    !files.error;
  const matches = useMemo(
    () => snapshot && revision && reviewGuideMatches(snapshot, revision, files.files),
    [snapshot, revision, files.files],
  );
  const generate = () => {
    if (!ready || !revision) return;
    setSnapshot(buildReviewGuide(revision, files.files));
    setLimit(PAGE_SIZE);
    setExpanded(true);
  };
  if (!snapshot && !ready) return null;
  const Chevron = expanded ? ChevronDownIcon : ChevronRightIcon;
  const rev = snapshot?.revision;
  return (
    <div className="max-h-[45%] shrink-0 overflow-auto border-y border-border/60 px-3 py-1 text-xs">
      <button
        type="button"
        className="flex w-full items-center gap-2 rounded py-1.5 text-left hover:text-primary focus-visible:ring-2 focus-visible:ring-ring"
        aria-expanded={expanded}
        onClick={() => (snapshot ? setExpanded(!expanded) : generate())}
      >
        <BookOpenIcon aria-hidden className="size-3.5" />
        {t("guide.title")}
        {snapshot && !matches && <span className="text-warning">{t("guide.outdated")}</span>}
        <Chevron aria-hidden className="ml-auto size-3.5" />
      </button>
      {expanded && snapshot && rev ? (
        <div className="space-y-2 pb-2">
          <div
            className="truncate font-mono text-[11px] text-muted-foreground"
            title={rev.target ?? undefined}
          >
            {rev.base?.slice(0, 8) ?? rev.target ?? "…"} → {rev.head.slice(0, 8)}
            {rev.commit ? " · " + rev.commit.slice(0, 8) : null}
          </div>
          {!ready ? (
            <p role="status">{t("guide.wait")}</p>
          ) : !matches ? (
            <div role="status">
              <p>{t("guide.changed")}</p>
              <button
                type="button"
                className="mt-1 font-medium text-primary underline"
                onClick={generate}
              >
                {t("guide.rebuild")}
              </button>
            </div>
          ) : (
            <>
              <p className="text-[11px] leading-4 text-muted-foreground">{t("guide.help")}</p>
              {GUIDE_SECTIONS.map((section) => {
                const stops = snapshot.sections.get(section);
                if (!stops) return null;
                return (
                  <section key={section}>
                    <h4 className="mb-1 font-medium">
                      {t(`guide.${section}`)} · {stops.length}
                    </h4>
                    {stops.slice(0, limit).map((stop) => (
                      <button
                        key={stop.path}
                        type="button"
                        title={stop.path}
                        onClick={() => onSelect(stop)}
                        className="flex w-full items-center gap-1 rounded px-1 py-1 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
                      >
                        <span
                          className="min-w-0 flex-1 truncate text-right font-mono text-[11px]"
                          dir="rtl"
                        >
                          <bdi>{stop.path}</bdi>
                        </span>
                        {stop.line !== undefined ? (
                          <span className="text-muted-foreground tabular-nums">L{stop.line}</span>
                        ) : null}
                        <span className="text-[10px] text-muted-foreground tabular-nums">
                          +{stop.additions} −{stop.deletions}
                        </span>
                      </button>
                    ))}
                  </section>
                );
              })}
              {GUIDE_SECTIONS.some(
                (section) => (snapshot.sections.get(section)?.length ?? 0) > limit,
              ) ? (
                <button
                  type="button"
                  className="text-primary underline"
                  onClick={() => setLimit(limit + PAGE_SIZE)}
                >
                  {t("guide.more")}
                </button>
              ) : null}
            </>
          )}
        </div>
      ) : null}
    </div>
  );
}
