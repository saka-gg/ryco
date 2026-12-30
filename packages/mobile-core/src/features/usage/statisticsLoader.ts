import type { WsRpcClient } from "@ryco/client-runtime/rpc";
import {
  mergeUsageEnvironmentResults,
  SupersedingLoads,
  usageSummaryCache,
  type CliProxyHubRead,
  type CliProxyHubReads,
  type StatRange,
  type UsageEnvironmentResult,
} from "@ryco/client-runtime/usage";
import type { EnvironmentId, ServerProvider, StatisticsSnapshot } from "@ryco/contracts";

import { createCell } from "../../bridge/source.ts";
import type { InboxEnvironment } from "../chats/model/inboxModel.ts";
import {
  loadSavedNodeStatistics,
  savedStatisticsOf,
  savedStatisticsScope,
  saveNodeStatistics,
} from "./model/savedStatistics.ts";
import { statisticsUnavailableKey, statisticsUnavailableReason } from "./model/statisticsAccess.ts";
import type { StatisticsTab } from "./model/statisticsRoute.ts";
import { englishUsage } from "./texts.ts";

export interface NodeStatistics {
  readonly environment: InboxEnvironment;
  readonly activity?: StatisticsSnapshot;
  readonly usage?: UsageEnvironmentResult;
  readonly providers?: readonly ServerProvider[];
  /** The node's CLIProxyAPI hubs, read with its providers for the Limits tab. */
  readonly hubs?: CliProxyHubRead;
  readonly error?: string;
  readonly errorKey?:
    | "error.owner"
    | "error.connect"
    | "error.reconnecting"
    | "error.update"
    | "error.unavailable";
}

export interface NodeStatisticsLoadOptions {
  /** The caller stops waiting when this aborts; an abandoned usage scan is withdrawn. */
  readonly signal?: AbortSignal;
  /** An explicit refresh (see `SharedRequestOptions.fresh`). */
  readonly fresh?: boolean;
}

export type LoadNodeStatistics = ReturnType<typeof createNodeStatisticsLoader>;

/** Asks one device for what a view shows. A device that cannot answer says why; it never rejects. */
export function createNodeStatisticsLoader(deps: {
  readonly readClient: (environmentId: EnvironmentId) => Pick<WsRpcClient, "server"> | null;
  readonly hubReads: Pick<CliProxyHubReads, "read">;
}) {
  return async (
    environment: InboxEnvironment,
    tab: StatisticsTab,
    range: StatRange,
    options: NodeStatisticsLoadOptions = {},
  ): Promise<NodeStatistics> => {
    let errorKey: NodeStatistics["errorKey"] = statisticsUnavailableKey(environment) ?? undefined;
    try {
      if (errorKey) throw new Error(englishUsage.t(errorKey));
      const api = deps.readClient(environment.environmentId);
      if (!api) {
        errorKey = "error.reconnecting";
        throw new Error(englishUsage.t(errorKey));
      }
      if (tab === "activity") return { environment, activity: await api.server.getStatistics() };
      if (tab === "limits") {
        // A hub read never rejects: a failed one is reported beside the providers it came with.
        // An explicit refresh asks the node to bypass its hub caches too.
        const [refreshed, hubs] = await Promise.all([
          api.server.refreshProviders(),
          deps.hubReads.read(environment.environmentId, { refresh: options.fresh }),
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
      errorKey =
        usage.status === "stale-contract"
          ? "error.update"
          : usage.message == null
            ? "error.unavailable"
            : undefined;
      return {
        environment,
        usage,
        ...(errorKey ? { errorKey, error: englishUsage.t(errorKey) } : { error: usage.message! }),
      };
    } catch (cause) {
      const error = cause instanceof Error ? cause.message : String(cause);
      return {
        environment,
        error,
        ...(errorKey ? { errorKey } : {}),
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
  };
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
          ? {
              ...savedNode,
              error: live.error,
              ...(live.errorKey ? { errorKey: live.errorKey } : {}),
            }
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

/** What the devices answered so far, for `deriveStatisticsView`. */
export type StatisticsData = {
  /** Counts the refreshes: a device's answer to an earlier one stays until it answers again. */
  readonly revision: number;
  /** The latest answer per device, tagged with the request it answered. */
  readonly answers: ReadonlyMap<EnvironmentId, NodeAnswer>;
  /** Each device's answer saved on this phone. */
  readonly saved: ReadonlyMap<EnvironmentId, SavedNodeAnswer>;
};

/**
 * Asks the devices a view shows, and keeps what they answered. Devices answer one by one (a slow
 * or hung device never hides the others), and a range switch withdraws the scans it superseded.
 */
export function createStatisticsData(load: LoadNodeStatistics) {
  const data = createCell<StatisticsData>({ revision: 0, answers: new Map(), saved: new Map() });
  const change = (patch: Partial<StatisticsData>) => data.write({ ...data.read(), ...patch });
  const loads = new SupersedingLoads();
  /** The request each device last answered. */
  const answeredRequests = new Map<EnvironmentId, string>();
  let asked: {
    readonly key: string;
    readonly selected: readonly InboxEnvironment[];
    readonly tab: StatisticsTab;
    readonly range: StatRange;
  } | null = null;

  const run = (fresh: boolean) => {
    if (asked === null) return;
    const { selected, tab, range } = asked;
    const { revision } = data.read();
    loads.run(
      // A device whose request already answered (another device changed) is not asked again.
      selected.filter(
        (environment) =>
          answeredRequests.get(environment.environmentId) !==
          nodeRequestKey(nodeScope(environment, tab, range), revision),
      ),
      async (environment, signal) => {
        const node = await load(environment, tab, range, { signal, fresh });
        // Saved under the view and range this load was for, which an answer
        // that lands after a switch no longer matches.
        const kept = savedStatisticsOf(node);
        if (kept !== null) {
          saveNodeStatistics(environment.environmentId, savedStatisticsScope(tab, range), kept);
        }
        return node;
      },
      (environment, node) => {
        const answer = nodeAnswer(environment, tab, range, revision, node);
        answeredRequests.set(environment.environmentId, answer.requestKey);
        change({ answers: new Map(data.read().answers).set(environment.environmentId, answer) });
      },
    );
  };

  /** Each device's answer saved on this phone, looked up once per device and view. */
  const readSaved = () => {
    if (asked === null) return;
    const lookup = asked;
    const scope = savedStatisticsScope(lookup.tab, lookup.range);
    for (const environment of lookup.selected) {
      void loadSavedNodeStatistics(environment, scope).then((node) => {
        if (asked !== lookup || node === null) return;
        change({
          saved: new Map(data.read().saved).set(environment.environmentId, { scope, node }),
        });
      });
    }
  };

  const again = (fresh: boolean) => {
    change({ revision: data.read().revision + 1 });
    run(fresh);
  };

  return {
    read: data.read,
    subscribe: data.subscribe,
    /**
     * Asks these devices for this view. Nothing while they are the ones asked already: only a
     * changed connection, selection, view or range asks again, not an unrelated config push.
     */
    ask: (selected: readonly InboxEnvironment[], tab: StatisticsTab, range: StatRange) => {
      const key = JSON.stringify([
        tab,
        range,
        selected.map(({ environmentId, label, connectionState, role }) => [
          environmentId,
          label,
          connectionState,
          role,
        ]),
      ]);
      if (asked?.key === key) return;
      asked = { key, selected, tab, range };
      run(false);
      readSaved();
    },
    /** Asks every selected device again, bypassing caches: a person asked for it. */
    refresh: () => again(true),
    /** Asks every selected device again on the app's own account, such as on coming back. */
    reload: () => again(false),
  };
}
