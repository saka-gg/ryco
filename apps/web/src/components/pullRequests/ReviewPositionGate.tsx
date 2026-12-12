import { pullRequestsMessages } from "@ryco/client-runtime/i18n/messages/pullRequests";
import { reviewRevisionStatus } from "@ryco/client-runtime/state/pull-request-review";
import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "~/i18n";
import { changeRequestDetailBinding } from "../../rpc/sourceControlAtoms";
import { Button } from "../ui/button";
import { usePullRequestSelection, usePullRequestsPage } from "./PullRequestsPageContext";

/**
 * Entering a shared position waits for the selected checkout's actual detail,
 * even when a warm list or a cached detail still describes the old revision.
 * A later push or retarget invalidates the position while it is on screen.
 */
export function ReviewPositionGate({ children }: { readonly children: ReactNode }) {
  const { nav, model, repository } = usePullRequestsPage();
  const { reference, number, detail } = usePullRequestSelection();
  const { environmentId, cwd } = model;
  const t = useTranslation(pullRequestsMessages);
  const search = nav.search;
  const rev = reviewRevisionStatus(search, detail.data);
  const linked = rev !== "none";
  const scoped =
    repository &&
    search.env === repository.environmentId &&
    search.project === repository.projectId;
  const [attempt, setAttempt] = useState(0);
  const identity =
    linked && scoped
      ? JSON.stringify([
          environmentId,
          search.project,
          cwd,
          reference,
          search.reviewHead,
          search.reviewBase,
          search.reviewTarget,
          attempt,
        ])
      : null;
  const [checked, setChecked] = useState<{ key: string; ok: boolean } | null>(null);
  // History can leave and return to the same pinned revision without
  // unmounting this PR. Never reuse the previous visit's verification.
  if (checked && checked.key !== identity) setChecked(null);
  useEffect(() => {
    if (identity === null || !environmentId || !cwd) return;
    let active = true;
    // The page owns this watch. Let its effect install the watch first, then
    // join any active request, including a cold link's first detail read.
    void Promise.resolve()
      .then(async () => {
        if (!active) return;
        const result = await changeRequestDetailBinding.refreshAsync({
          environmentId,
          cwd,
          reference,
          fullContent: true,
        });
        if (active)
          setChecked({ key: identity, ok: result.data?.number === number && !result.error });
      })
      .catch(() => {
        if (active) setChecked({ key: identity, ok: false });
      });
    return () => {
      active = false;
    };
  }, [identity, environmentId, cwd, reference, number]);

  if (!linked) return children;
  const checking = scoped && checked?.key !== identity;
  const matchingDetail = scoped && detail.data?.number === number;
  const verified = matchingDetail && checked?.key === identity && checked?.ok && !detail.error;
  const commitMatches =
    !search.commit ||
    (model.capabilities.commitDiffs &&
      detail.data?.commits?.some((commit) => commit.oid === search.commit));
  if (verified && rev === "current" && commitMatches) return children;
  const changed = verified && (rev === "changed" || !commitMatches);
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto p-6">
      <div className="max-w-sm space-y-3">
        <p role="status" className="font-medium">
          {checking
            ? t("position.checking")
            : changed
              ? t("position.changed")
              : t("position.unverified")}
        </p>
        {!checking && (
          <>
            <p className="text-sm text-muted-foreground">{t("position.explain")}</p>
            <div className="flex flex-wrap gap-2">
              {matchingDetail && (
                <Button
                  size="sm"
                  onClick={() =>
                    nav.setSearch({
                      reviewHead: undefined,
                      reviewBase: undefined,
                      reviewTarget: undefined,
                      file: undefined,
                      thread: undefined,
                      line: undefined,
                      side: undefined,
                      commit: undefined,
                      job: undefined,
                    })
                  }
                >
                  {t("position.current")}
                </Button>
              )}
              {!changed && scoped && (
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => setAttempt((value) => value + 1)}
                >
                  {t("position.retry")}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => nav.selectPullRequest(undefined)}>
                {t("position.back")}
              </Button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
