import { useEffect, useMemo, useRef, useState } from "react";
import type { EnvironmentId, ServerProvider, StatisticsSnapshot } from "@ryco/contracts";
import {
  mergeUsageEnvironmentResults,
  SupersedingLoads,
  USAGE_UPDATE_MESSAGE,
  usageSummaryCache,
  type CliProxyHubRead,
  type UsageEnvironmentResult,
  type StatRange,
} from "@ryco/client-runtime/usage";
import { readRpcClient } from "../../../connection/environmentApi";
import { mobileCliProxyHubReads } from "../../../state/cliProxyHubReads";
import type { InboxEnvironment } from "@ryco/mobile-core/features/chats/model/inboxModel";
import {
  loadSavedNodeStatistics,
  saveNodeStatistics,
  savedStatisticsOf,
  savedStatisticsScope,
} from "./savedStatistics";
import { statisticsUnavailableReason } from "./statisticsAccess";
import type { StatisticsTab } from "./statisticsRoute";

export type { StatisticsTab } from "./statisticsRoute";
export interface NodeStatistics {
  readonly environment: InboxEnvironment;
  readonly activity?: StatisticsSnapshot;
  readonly usage?: UsageEnvironmentResult;
  readonly providers?: readonly ServerProvider[];
  /** The node's CLIProxyAPI hubs, read with its providers for the Limits tab. */
  readonly hubs?: CliProxyHubRead;
  readonly error?: string;
}

export interface NodeStatisticsLoadOptions {
  /** The caller stops waiting when this aborts; an abandoned usage scan is withdrawn. */
  readonly signal?: AbortSignal;
  /** An explicit refresh (see `SharedRequestOptions.fresh`). */
  readonly fresh?: boolean;
}

export async function loadNodeStatistics(
  environment: InboxEnvironment,
  tab: StatisticsTab,
  range: StatRange,
  options: NodeStatisticsLoadOptions = {},
): Promise<NodeStatistics> {
  try {
    const unavailable = statisticsUnavailableReason(environment);
    if (unavailable !== null) throw new Error(unavailable);
    const api = readRpcClient(environment.environmentId);
    if (!api) throw new Error("This device is reconnecting. Try again when it is connected.");
    if (tab === "activity") return { environment, activity: await api.server.getStatistics() };
    if (tab === "limits") {
      // A hub read never rejects: a failed one is reported beside the providers it came with.
      // An explicit refresh asks the node to bypass its hub caches too.
      const [refreshed, hubs] = await Promise.all([
        api.server.refreshProviders(),
        mobileCliProxyHubReads.read(environment.environmentId, { refresh: options.fresh }),
      ]);
      return { environment, providers: refreshed.providers, hubs };
    }
    // The shared cache classifies the answer, joins an identical request already
    // in flight, and keeps the last usable summary for the next visit.
    const usage = await usageSummaryCache.load(
      {
        environmentId: environment.environmentId,
        label: environment.label,
        getUsageSummary: (request, requestOptions) =>
          api.server.getUsageSummary(request, requestOptions),
      },
      range,
      usageTimeZone(),
      { signal: options.signal, fresh: options.fresh },
    );
    if (usage.status === "complete" || usage.status === "partial") return { environment, usage };
    return {
      environment,
      usage,
      error:
        usage.status === "stale-contract"
          ? USAGE_UPDATE_MESSAGE
          : (usage.message ?? "Usage could not be loaded from this device."),
    };
  } catch (cause) {
    const error = cause instanceof Error ? cause.message : String(cause);
    return {
      environment,
      error,
      ...(tab === "usage"
        ? {
            usage: {
              environmentId: environment.environmentId,
              label: environment.label,
              status: "failed" as const,
              message: error,
            },
          }
        : {}),
    };
  }
}

/**
 * Each device's last usable usage summary for this range, under its current
 * label. A device that will not be asked (offline, or without owner access)
 * shows none: its answer is about to be that error, not the old summary.
 */
export function cachedNodeUsage(
  environments: readonly InboxEnvironment[],
  range: StatRange,
  timeZone = usageTimeZone(),
): UsageEnvironmentResult[] {
  return environments.flatMap((environment) => {
    if (statisticsUnavailableReason(environment) !== null) return [];
    const cached = usageSummaryCache.peek(environment.environmentId, range, timeZone);
    return cached === undefined ? [] : [{ ...cached, label: environment.label }];
  });
}

function usageTimeZone(): string {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
}

/** What one device's answer is for: a change to any part asks that device again. */
function nodeScope(environment: InboxEnvironment, tab: StatisticsTab, range: StatRange): string {
  // Activity snapshots and provider limits do not depend on the date range.
  const view = tab === "usage" ? `${tab}:${range}` : tab;
  return JSON.stringify([
    view,
    environment.environmentId,
    environment.label,
    environment.connectionState,
    environment.role,
  ]);
}

/** One device's answer, tagged with what it answered. */
export interface NodeAnswer {
  readonly scope: string;
  readonly requestKey: string;
  readonly node: NodeStatistics;
}

export function nodeAnswer(
  environment: InboxEnvironment,
  tab: StatisticsTab,
  range: StatRange,
  revision: number,
  node: NodeStatistics,
): NodeAnswer {
  const scope = nodeScope(environment, tab, range);
  return { scope, requestKey: nodeRequestKey(scope, revision), node };
}

function nodeRequestKey(scope: string, revision: number): string {
  return `${scope}:${revision}`;
}

/** A device's answer saved on this phone, tagged with what it answered (`savedStatisticsScope`). */
export interface SavedNodeAnswer {
  readonly scope: string;
  readonly node: NodeStatistics;
}

/**
 * What the screen shows for the selected devices: every device that answered
 * this request (or an earlier refresh of it, while it reloads), and for usage
 * the last usable summary of the devices that have not answered yet. A device
 * with nothing in memory shows its answer saved on this phone while it is
 * asked again; one that answers with an error keeps showing it, with the error.
 */
export function deriveStatisticsView(
  selected: readonly InboxEnvironment[],
  answers: ReadonlyMap<EnvironmentId, NodeAnswer>,
  tab: StatisticsTab,
  range: StatRange,
  revision: number,
  saved: ReadonlyMap<EnvironmentId, SavedNodeAnswer> = new Map(),
) {
  const nodes: NodeStatistics[] = [];
  const usageResults: UsageEnvironmentResult[] = [];
  let pending = 0;
  let refreshing = false;
  for (const environment of selected) {
    const scope = nodeScope(environment, tab, range);
    const answer = answers.get(environment.environmentId);
    // An earlier refresh of the same request stays on screen while it reloads.
    const live = answer?.scope === scope ? answer.node : undefined;
    const savedAnswer = saved.get(environment.environmentId);
    const savedNode =
      savedAnswer?.scope === savedStatisticsScope(tab, range) ? savedAnswer.node : undefined;
    const visible =
      live === undefined
        ? savedNode
        : savedNode !== undefined && live.error !== undefined && savedStatisticsOf(live) === null
          ? { ...savedNode, error: live.error }
          : live;
    const answered = answer?.requestKey === nodeRequestKey(scope, revision);
    if (!answered) pending++;
    if (!answered && visible !== undefined) refreshing = true;
    if (visible !== undefined) nodes.push(visible);
    if (tab !== "usage") continue;
    if (visible?.usage !== undefined) {
      usageResults.push(visible.usage);
    } else if (visible === undefined) {
      // Until this range answers, show its last usable summary (stale while
      // revalidating) instead of an empty screen.
      usageResults.push(...cachedNodeUsage([environment], range));
    }
  }
  return {
    nodes,
    usage: tab === "usage" ? mergeUsageEnvironmentResults(usageResults) : null,
    loading: pending > 0,
    refreshing,
  };
}

export function useStatisticsData(
  environments: readonly InboxEnvironment[],
  tab: StatisticsTab,
  range: StatRange,
) {
  // A refresh asks again; an explicit one (`fresh`) also bypasses the nodes' caches.
  const [request, setRequest] = useState({ revision: 0, fresh: false });
  const revision = request.revision;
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
  // The latest answer per device, tagged with the request it answered.
  const [answers, setAnswers] = useState<ReadonlyMap<EnvironmentId, NodeAnswer>>(() => new Map());
  // The request each device last answered, for the effect (state stays the render source).
  const answeredRequests = useRef(new Map<EnvironmentId, string>());
  // Devices answer one by one (a slow or hung device never hides the others),
  // and a range switch withdraws the scans it superseded.
  const loads = useRef(new SupersedingLoads());
  const handledRevision = useRef(revision);
  useEffect(() => {
    const fresh = request.fresh && revision !== handledRevision.current;
    handledRevision.current = revision;
    loads.current.run(
      // A device whose request already answered (another device changed) is not asked again.
      selected.filter(
        (environment) =>
          answeredRequests.current.get(environment.environmentId) !==
          nodeRequestKey(nodeScope(environment, tab, range), revision),
      ),
      (environment, signal) =>
        // Saved under the view and range this load was for, which an answer
        // that lands after a switch no longer matches.
        loadNodeStatistics(environment, tab, range, { signal, fresh }).then((node) => {
          const kept = savedStatisticsOf(node);
          if (kept !== null) {
            saveNodeStatistics(environment.environmentId, savedStatisticsScope(tab, range), kept);
          }
          return node;
        }),
      (environment, node) => {
        const answer = nodeAnswer(environment, tab, range, revision, node);
        answeredRequests.current.set(environment.environmentId, answer.requestKey);
        setAnswers((previous) => new Map(previous).set(environment.environmentId, answer));
      },
    );
  }, [range, request.fresh, revision, selected, tab]);

  // Each device's answer saved on this phone, looked up once per device and view.
  const [saved, setSaved] = useState<ReadonlyMap<EnvironmentId, SavedNodeAnswer>>(() => new Map());
  useEffect(() => {
    const scope = savedStatisticsScope(tab, range);
    let cancelled = false;
    for (const environment of selected) {
      void loadSavedNodeStatistics(environment, scope).then((node) => {
        if (cancelled || node === null) return;
        setSaved((previous) => new Map(previous).set(environment.environmentId, { scope, node }));
      });
    }
    return () => {
      cancelled = true;
    };
  }, [range, selected, tab]);

  const view = useMemo(
    () => deriveStatisticsView(selected, answers, tab, range, revision, saved),
    [answers, range, revision, saved, selected, tab],
  );
  return {
    nodes: view.nodes,
    loading: view.loading,
    refreshing: view.refreshing,
    /** Ask every selected device again, bypassing caches: a person asked for it. */
    refresh: () => setRequest((previous) => ({ revision: previous.revision + 1, fresh: true })),
    /** Ask every selected device again on the app's own account, such as on coming back. */
    reload: () => setRequest((previous) => ({ revision: previous.revision + 1, fresh: false })),
    usage: view.usage,
  };
}
