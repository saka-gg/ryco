// FILE: WatchFeed.tsx
// Purpose: Reads a watched pull request's title and checks for the deck. It shows nothing itself:
//          one stands beside the deck per pull request, on the same query Overview uses.
// Layer: Composer
// Exports: WatchFeed

import type { EnvironmentId, ThreadPullRequestWatchSummary } from "@ryco/contracts";
import { useEffect, useRef } from "react";

import { changeRequestDetailBinding } from "../../rpc/sourceControlAtoms";
import { useOverviewPullRequestDetail } from "../../rpc/useOverview";
import { summarizeCheckRollup, type PrCheckStatusKind } from "../projectExplorer/prCheckStatus";
import type { BarState } from "./deck.logic";
import type { WatchedPullRequest } from "./DeckPanels";

const BAR_OF: Partial<Record<PrCheckStatusKind, BarState>> = {
  passed: "ok",
  failed: "bad",
  running: "run",
  "api-error": "bad",
};

export function WatchFeed(props: {
  readonly environmentId: EnvironmentId;
  readonly cwd: string | null;
  readonly watch: ThreadPullRequestWatchSummary;
  readonly onRead: (watchId: string, pullRequest: WatchedPullRequest) => void;
}) {
  const { cwd, environmentId, onRead, watch } = props;
  const { watchId, failingChecks, passed, headSha } = watch;
  const reference = String(watch.number);
  const { data } = useOverviewPullRequestDetail({
    environmentId,
    cwd,
    reference,
    enabled: cwd !== null,
  });
  // The node saw the checks change before this client's next look at them.
  const seen = `${headSha} ${failingChecks} ${passed}`;
  const read = useRef(seen);
  useEffect(() => {
    if (read.current === seen) return;
    read.current = seen;
    if (cwd === null) return;
    changeRequestDetailBinding.refresh({ environmentId, cwd, reference });
  }, [cwd, environmentId, reference, seen]);
  useEffect(() => {
    if (data === null) return;
    const items = summarizeCheckRollup(data)?.items ?? [];
    onRead(watchId, {
      title: data.title,
      states: items.map((item) => BAR_OF[item.kind] ?? "wait"),
    });
  }, [data, onRead, watchId]);
  return null;
}
