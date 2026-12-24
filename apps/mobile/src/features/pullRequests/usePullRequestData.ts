import { scopeProjectRef } from "@ryco/client-runtime/scoped";
import {
  derivePullRequestsCapabilities,
  derivePullRequestSelectionChecks,
  derivePullRequestSelectionNextAction,
  isOversizedDiffError,
  type ChangeRequestChecksSummary,
  type ChangeRequestNextAction,
  type PullRequestListFilters,
} from "@ryco/client-runtime/state/pull-request-review";
import type { ChangeRequestHostCapabilities } from "@ryco/shared/changeRequestHostCapabilities";
import type {
  ChangeRequestActivity,
  EnvironmentId,
  ProjectId,
  SourceControlChangeRequestDetail,
  SourceControlProviderInfo,
} from "@ryco/contracts";
import { useEffect, useMemo, useRef, useState } from "react";
import { offlineReviewStore } from "../../persistence/offlineReviews";

import { useEnvironmentApi } from "../../connection/useEnvironmentApi";
import { mobileHostedConnectionScopes } from "@ryco/mobile-core/connection/hostedConnectionScopes";
import {
  pullRequestActivityQuery,
  pullRequestDetailQuery,
  requestFreshPullRequestDetail,
  requestFreshPullRequestList,
  pullRequestDiffQuery,
  pullRequestListQuery,
  pullRequestReadsStillCurrent,
  pullRequestPatchStillCurrent,
} from "../../rpc/pullRequestAtoms";
import {
  sourceControlProviderMirror,
  type SourceControlProviderAnswer,
} from "../../rpc/sourceControlAtoms";
import { useMobileQuery, useSavedMirror, type MobileQueryResult } from "../../rpc/useMobileQuery";
import { selectProjectByRef, useStore } from "../../state/threadsRuntime";
import {
  derivePullRequestDetailItems,
  derivePullRequestHeader,
  type PullRequestDetailItem,
  type PullRequestDetailTab,
  type PullRequestDiffReadStatus,
} from "./pullRequestDetailModel";
import { usePullRequestLiveChecks } from "./usePullRequestLiveChecks";
import {
  oldestSavedAt,
  pullRequestFreshness,
  type PullRequestFreshness,
} from "./pullRequestFreshness";
import { splitPullRequestPatch, type PullRequestPatchFile } from "./pullRequestDiffModel";
import {
  derivePullRequestListScreen,
  pullRequestListReadInputs,
  type PullRequestListRead,
  type PullRequestListScreen,
} from "./pullRequestListModel";

/**
 * The phone's pull request reads, as hooks over the bounded pull request cache
 * (`rpc/pullRequestAtoms`). The rules live in the React-free models beside
 * this file; these only wire reads to them.
 */

export interface PullRequestCheckout {
  /** The project's checkout on the node; null until the node has published it. */
  readonly cwd: string | null;
}

export function usePullRequestCheckout(
  environmentId: EnvironmentId | null,
  projectId: ProjectId | null,
): PullRequestCheckout {
  const project = useStore((state) =>
    environmentId !== null && projectId !== null
      ? selectProjectByRef(state, scopeProjectRef(environmentId, projectId))
      : undefined,
  );
  return { cwd: project?.cwd ?? null };
}

/** Every git status push is a new object; keep the provider's identity while it says the same. */
function sameProvider(
  left: SourceControlProviderInfo | null,
  right: SourceControlProviderInfo | null,
): boolean {
  if (left === null || right === null) return left === right;
  return left.kind === right.kind && left.name === right.name && left.baseUrl === right.baseUrl;
}

/**
 * The checkout's hosting provider, from the node's git status summary (no
 * fetch): it decides which reads the host can serve. The last answer is kept
 * on this device, so the pull request screens can show their saved reads
 * before the node answers. Held while mounted, like every other mounted
 * source-control surface (`vcs-status` scope).
 */
export function useSourceControlProvider(
  environmentId: EnvironmentId | null,
  cwd: string | null,
): SourceControlProviderInfo | null {
  const api = useEnvironmentApi(environmentId);
  // Tagged with its checkout, so an answer for the previous one is never shown or saved for this one.
  const checkoutKey = `${environmentId}\u0000${cwd}`;
  const [live, setLive] = useState<{
    readonly key: string;
    readonly answer: SourceControlProviderAnswer;
  } | null>(null);
  useEffect(() => {
    if (environmentId === null || cwd === null) return;
    const release = mobileHostedConnectionScopes.retain(environmentId, { type: "vcs-status", cwd });
    if (api === undefined) return release;
    const unsubscribe = api.vcs.onStatus({ cwd, view: "summary" }, (status) => {
      const next = status.sourceControlProvider ?? null;
      setLive((current) =>
        current !== null &&
        current.key === checkoutKey &&
        sameProvider(current.answer.provider, next)
          ? current
          : { key: checkoutKey, answer: { provider: next } },
      );
    });
    return () => {
      unsubscribe();
      release();
    };
  }, [api, checkoutKey, cwd, environmentId]);
  const answer = useSavedMirror(
    sourceControlProviderMirror,
    { environmentId, cwd },
    live !== null && live.key === checkoutKey ? live.answer : null,
  );
  return answer.data?.provider ?? null;
}

export interface PullRequestListData {
  readonly screen: PullRequestListScreen;
  readonly savedAt: number | null;
  readonly refreshNotice: string | null;
  readonly refreshing: boolean;
  readonly refresh: () => void;
}

// Query result wrappers change on every render, including background status
// updates. Only the data and read outcome affect ranking and row contents.
function useListRead({ data, error, isLoading }: PullRequestListRead): PullRequestListRead {
  return useMemo(() => ({ data, error, isLoading }), [data, error, isLoading]);
}

export function usePullRequestList(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly provider: SourceControlProviderInfo | null;
  readonly filters: PullRequestListFilters;
  readonly failingOnly?: boolean | undefined;
  readonly hideDrafts?: boolean | undefined;
}): PullRequestListData {
  const { environmentId, cwd, provider, filters } = input;
  const failingOnly = input.failingOnly === true;
  const hideDrafts = input.hideDrafts === true;
  const reads = pullRequestListReadInputs({
    checkoutKnown: environmentId !== null && cwd !== null,
    provider,
    filters,
  });
  const stateInput = { environmentId, cwd, ...reads.state };
  const authoredInput = { environmentId, cwd, ...reads.authored };
  const reviewRequestedInput = { environmentId, cwd, ...reads.reviewRequested };
  const state = useMobileQuery(pullRequestListQuery, stateInput, environmentId);
  const authored = useMobileQuery(pullRequestListQuery, authoredInput, environmentId);
  const reviewRequested = useMobileQuery(pullRequestListQuery, reviewRequestedInput, environmentId);
  const stateRead = useListRead(state);
  const authoredRead = useListRead(authored);
  const requestedRead = useListRead(reviewRequested);
  const kind = provider?.kind;
  const { state: stateFilter, q, only, label, sort } = filters;
  const screen = useMemo(
    () =>
      derivePullRequestListScreen({
        reads: { state: stateRead, authored: authoredRead, reviewRequested: requestedRead },
        provider: kind ? { kind } : null,
        filters: { state: stateFilter, q, only, label, sort },
        narrow: { failingOnly, hideDrafts },
      }),
    [
      authoredRead,
      failingOnly,
      stateFilter,
      q,
      only,
      label,
      sort,
      hideDrafts,
      kind,
      requestedRead,
      stateRead,
    ],
  );
  const answers = [state, authored, reviewRequested];
  const refreshing = answers.some((read) => read.isFetching && read.data !== null);
  const stale = answers.some(
    (read) =>
      read.data !== null &&
      (!read.fromCurrentSession || read.savedAt !== null || read.error !== null),
  );
  return {
    screen,
    savedAt: oldestSavedAt(...answers),
    refreshNotice: stale
      ? refreshing
        ? "Checking for newer pull requests…"
        : (screen.error ?? "Couldn’t refresh every pull request list.")
      : null,
    refreshing,
    refresh: () => {
      requestFreshPullRequestList(stateInput);
      if (reads.authored.enabled) requestFreshPullRequestList(authoredInput);
      if (reads.reviewRequested.enabled) requestFreshPullRequestList(reviewRequestedInput);
    },
  };
}

export interface PullRequestReadInput {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly provider: SourceControlProviderInfo | null;
}

export interface PullRequestDetailData {
  readonly capabilities: ChangeRequestHostCapabilities;
  readonly detail: MobileQueryResult<SourceControlChangeRequestDetail>;
}

/** The pull request's detail alone, for a screen that shows none of its activity. */
export function usePullRequestDetail(input: PullRequestReadInput): PullRequestDetailData {
  const { environmentId, cwd, number, provider } = input;
  const capabilities = derivePullRequestsCapabilities(provider);
  const detailInput = { environmentId, cwd, number };
  const detail = useMobileQuery(pullRequestDetailQuery, detailInput, environmentId);
  return { capabilities, detail };
}

export interface PullRequestData extends PullRequestDetailData {
  readonly activity: MobileQueryResult<ChangeRequestActivity>;
  readonly checks: ChangeRequestChecksSummary;
  readonly freshness: PullRequestFreshness;
  /** Re-check on dispatch, including delayed native confirmations. */
  readonly readsStillCurrent: () => boolean;
  /** Null until the detail loads. */
  readonly nextAction: ChangeRequestNextAction | null;
  readonly refresh: () => void;
  /** Reads the detail (head, checks, readiness) again, without the activity. Stable. */
  readonly refreshDetail: () => Promise<unknown>;
}

export function usePullRequest(input: PullRequestReadInput): PullRequestData {
  const { environmentId, cwd, number } = input;
  const { capabilities, detail } = usePullRequestDetail(input);
  // A host without activity reads (or one not known yet) is not asked.
  const activityInput = { environmentId, cwd, number, enabled: capabilities.activity };
  const activity = useMobileQuery(pullRequestActivityQuery, activityInput, environmentId);
  const verifiedDetail = detail.isCurrent ? detail.data : null;
  const verifiedActivity = activity.isCurrent ? activity.data : null;
  useEffect(() => {
    if (!environmentId || !cwd || !number || (!verifiedDetail && !verifiedActivity)) return;
    void offlineReviewStore()
      ?.observe({
        environmentId,
        cwd,
        number,
        detail: verifiedDetail ?? undefined,
        activity: verifiedActivity ?? undefined,
      })
      .catch(() => console.warn("[offline-reviews] Could not discard an outdated copy"));
  }, [environmentId, cwd, number, verifiedDetail, verifiedActivity]);
  const answer = pullRequestFreshness({
    provider: input.provider?.kind ?? null,
    number,
    detail,
    activity,
  });
  // Detail and viewer can refresh in either order. Keep the date of the
  // displayed saved copy until both reads are current for this target.
  const key = JSON.stringify([environmentId, cwd, number]);
  const [stamp, setStamp] = useState<{ key: string; savedAt: number | null }>({
    key,
    savedAt: null,
  });
  const savedAt =
    answer.state === "current"
      ? null
      : oldestSavedAt(answer, { savedAt: key === stamp.key ? stamp.savedAt : null });
  if (key !== stamp.key || savedAt !== stamp.savedAt) setStamp({ key, savedAt });
  const freshness = { ...answer, savedAt };

  // A checks poll can see a push before the activity does. Read the latter
  // once for the new head, then require an explicit retry if they still differ.
  const retriedHead = useRef<string | null>(null);
  const mismatch =
    freshness.state === "mismatch" &&
    detail.data?.headSha &&
    detail.data.headSha !== activity.data?.headSha
      ? JSON.stringify([environmentId, cwd, number, detail.data.headSha])
      : null;
  const refreshActivity = activity.refetch;
  useEffect(() => {
    if (mismatch === null || retriedHead.current === mismatch) return;
    retriedHead.current = mismatch;
    void refreshActivity();
  }, [mismatch, refreshActivity]);
  const checks = useMemo(() => derivePullRequestSelectionChecks(detail.data, null), [detail.data]);
  const nextAction = useMemo(
    () => derivePullRequestSelectionNextAction(detail.data, activity.data, checks),
    [activity.data, checks, detail.data],
  );
  const refresh = () => {
    // Pull to refresh and returning from the background use a host read.
    requestFreshPullRequestDetail({ environmentId, cwd, number });
    if (capabilities.activity) void activity.refetch();
  };
  usePullRequestLiveChecks({
    overall: checks.overall,
    runningChecks: checks.groups.running.length,
    open: detail.data?.state === "open",
    refresh: detail.refetch,
    refreshOnResume: refresh,
  });
  return {
    capabilities,
    detail,
    activity,
    checks,
    freshness,
    readsStillCurrent: () =>
      freshness.state === "current" &&
      detail.data !== null &&
      activity.data !== null &&
      pullRequestReadsStillCurrent({
        environmentId,
        cwd,
        number,
        detail: detail.data,
        activity: activity.data,
        session: detail.liveSession ?? null,
      }),
    nextAction,
    refresh,
    refreshDetail: detail.refetch,
  };
}

export interface PullRequestDiffData {
  /** Only the complete loaded comparison can be saved explicitly. */
  readonly patch: string | null;
  readonly current: boolean;
  /** Revalidate a delayed guide tap without a network read. */
  readonly patchStillCurrent: () => boolean;
  readonly status: PullRequestDiffReadStatus;
  /** Reading order; null until the diff is read. */
  readonly files: ReadonlyArray<PullRequestPatchFile> | null;
  readonly error: string | null;
  readonly refresh: () => void;
}

/** The diff at the detail's head; read once the detail says which head that is. */
export function usePullRequestDiff(input: {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly detail: SourceControlChangeRequestDetail | null;
  readonly enabled: boolean;
  readonly commitSha?: string | undefined;
}): PullRequestDiffData {
  const { environmentId, cwd, number, detail } = input;
  const enabled = input.enabled && detail !== null;
  const diffInput = {
    environmentId,
    cwd,
    number,
    headSha: detail?.headSha ?? null,
    baseRefName: detail?.baseRefName ?? null,
    baseSha: detail?.baseSha ?? null,
    commitSha: input.commitSha ?? null,
    enabled,
  };
  const query = useMobileQuery(pullRequestDiffQuery, diffInput, environmentId);
  // Split once per screen and patch. Nothing outside the bounded cache keeps
  // the patch: a module-level copy would outlive the node's teardown, a Storage
  // clear and the cache's own eviction, and Storage would not count it.
  const files = useMemo(
    () => (query.data === null ? null : splitPullRequestPatch(query.data)),
    [query.data],
  );
  const error = query.error?.message ?? null;
  const status: PullRequestDiffReadStatus = !enabled
    ? "waiting"
    : files !== null
      ? "ready"
      : error !== null
        ? isOversizedDiffError(error)
          ? "oversized"
          : "error"
        : "loading";
  return {
    patch: input.commitSha ? null : query.data,
    current: query.isCurrent,
    patchStillCurrent: () =>
      detail !== null &&
      query.isCurrent &&
      query.data !== null &&
      pullRequestPatchStillCurrent(diffInput, {
        detail,
        patch: query.data,
        session: query.liveSession ?? null,
      }),
    status,
    files,
    error,
    refresh: () => {
      void query.refetch();
    },
  };
}

/**
 * The pull request screen's rows, derived again only when the data under them
 * changes. The reads around that data (`usePullRequest`, `usePullRequestDiff`)
 * are new objects on every render; keyed on those, any re-render of the screen
 * would rebuild every row and re-render each visible one, Markdown included.
 */
export function usePullRequestDetailItems(input: {
  readonly tab: PullRequestDetailTab;
  readonly commitSha?: string | undefined;
  readonly hostName: string;
  readonly hostKnown: boolean;
  readonly pullRequest: Pick<PullRequestData, "detail" | "activity" | "capabilities" | "checks">;
  readonly diff: Pick<PullRequestDiffData, "status" | "files" | "error">;
}): ReadonlyArray<PullRequestDetailItem> {
  const { tab, hostName, hostKnown } = input;
  const detail = input.pullRequest.detail.data;
  const activity = input.pullRequest.activity.data;
  const activitySupported = input.pullRequest.capabilities.activity;
  const checks = input.pullRequest.checks;
  const { status, files, error } = input.diff;
  return useMemo(
    () =>
      derivePullRequestDetailItems({
        tab,
        commitSha: input.commitSha,
        header: derivePullRequestHeader(detail, null),
        hostName,
        detail,
        activity,
        activitySupported,
        hostKnown,
        checks,
        diff: { status, files, error },
      }),
    [
      tab,
      input.commitSha,
      hostName,
      detail,
      activity,
      activitySupported,
      hostKnown,
      checks,
      status,
      files,
      error,
    ],
  );
}
