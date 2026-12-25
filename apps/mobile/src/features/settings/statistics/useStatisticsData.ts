import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { StatRange } from "@ryco/client-runtime/usage";
import type { InboxEnvironment } from "@ryco/mobile-core/features/chats/model/inboxModel";
import type { StatisticsTab } from "@ryco/mobile-core/features/usage/model/statisticsRoute";
import {
  createNodeStatisticsLoader,
  createStatisticsData,
  deriveStatisticsView,
} from "@ryco/mobile-core/features/usage/statisticsLoader";
import { readRpcClient } from "../../../connection/environmentApi";
import { mobileCliProxyHubReads } from "../../../state/cliProxyHubReads";

const loadNodeStatistics = createNodeStatisticsLoader({
  readClient: readRpcClient,
  hubReads: mobileCliProxyHubReads,
});

export function useStatisticsData(
  environments: readonly InboxEnvironment[],
  tab: StatisticsTab,
  range: StatRange,
) {
  const [data] = useState(() => createStatisticsData(loadNodeStatistics));
  const { answers, revision, saved } = useSyncExternalStore(data.subscribe, data.read, data.read);
  // Only connection/selection changes invalidate a request, not unrelated live config pushes.
  const key = JSON.stringify(
    environments.map(({ environmentId, label, connectionState, role }) => ({
      environmentId,
      label,
      connectionState,
      role,
    })),
  );
  const selected = useMemo(() => JSON.parse(key) as InboxEnvironment[], [key]);
  useEffect(() => data.ask(selected, tab, range), [data, range, selected, tab]);

  const view = useMemo(
    () => deriveStatisticsView(selected, answers, tab, range, revision, saved),
    [answers, range, revision, saved, selected, tab],
  );
  return {
    nodes: view.nodes,
    loading: view.loading,
    refreshing: view.refreshing,
    refresh: data.refresh,
    reload: data.reload,
    usage: view.usage,
  };
}
