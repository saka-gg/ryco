import { useState } from "react";
import { isHostedHubMode } from "~/env";
import { preloadableLazy, useLazyComponentReady } from "~/lib/preloadableLazy";
import type { PullRequestDiffFiles } from "../files/usePullRequestDiffFiles";

const Library = preloadableLazy(() => import("./SavedReviewLibrary").then((m) => m.default));
const Actions = preloadableLazy(() => import("./OfflineReviewActions").then((m) => m.default));

/** Direct browsers have no account-scoped persistent cache. */
export function OfflineReviews(props: { files?: PullRequestDiffFiles }) {
  const available = isHostedHubMode() || !!window.desktopBridge?.getDesktopOfflineReviews;
  const [failure, setFailure] = useState<{ retry: () => void } | null>(null);
  const ready = useLazyComponentReady(props.files ? Actions : Library, available, {
    onLoadError: (_, retry) => setFailure({ retry }),
  });
  if (!available) return null;
  if (ready) return props.files ? <Actions files={props.files} /> : <Library />;
  return failure ? (
    <button
      className="px-3 py-2 text-xs"
      type="button"
      onClick={() => {
        setFailure(null);
        failure.retry();
      }}
    >
      Retry saved reviews
    </button>
  ) : null;
}
