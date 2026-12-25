// Pull request reads for the phone: the same source-control RPCs the web's pull
// requests page reads (list, detail, activity, diff), cached per environment in
// one bounded mobile query cache. Requests resolve the live RPC client inside
// `run` (never at module load); the typed environment facade leaves these
// methods out, as it does for the checks the thread header reads.
//
// Environment teardown imports this module, so it stays light on the launch
// graph: no pull request rules or patch parsing here (the screens own those).
//
// Reads only: the changes a reader makes (reviews, merges, branch updates) are
// sent by the pull request screen and refresh these reads afterwards. Node-owned
// pull request content lives in the atom state, is never logged, and is dropped
// from memory when the environment is torn down or the retained-key budget is
// exceeded. Lists, details and activity are also kept on the device (the saved
// query cache, `persist`), under the same rules as the cached threads: only
// while "Keep recent conversations on this device" is on, removed with the
// environment's snapshot (forgetting the node, Hub sign-out, "Clear device
// cache"). A saved copy is shown at once when a screen opens, and the live
// read replaces it; an error the node returns stays visible over it. Diffs,
// people and labels are never persisted by these queries. A deliberate save
// in Files goes to the separate, read-only offline reviewer.
import type {
  ChangeRequestInvolvement,
  EnvironmentId,
  SourceControlAssigneeCandidate,
  SourceControlInvolvedChangeRequestsResult,
  SourceControlLabel,
} from "@ryco/contracts";
import { ChangeRequestActivity } from "@ryco/contracts/change-request-review";
import { ChangeRequest, SourceControlChangeRequestDetail } from "@ryco/contracts/source-control";
import * as Schema from "effect/Schema";
import { KEY_SEP, type KeyedQueryEnabledInput, type WsRpcClient } from "@ryco/client-runtime/rpc";
import type {
  ChangeRequestRefreshScope,
  CrossRepositoryReadTarget,
  PullRequestsStateFilter,
} from "@ryco/client-runtime/state/pull-request-review";

import { cachedPayloadBytes } from "../../persistence/cacheSize.ts";
import {
  createMobileQueryCache,
  isCurrentMobileAnswer,
  runWithRetry,
  type MobileQuery,
} from "../../persistence/mobileQueryCache.ts";
import { schemaSavedQueryCodec } from "../../persistence/savedQueryCodec.ts";

// A list or a pull request reopened within this window answers from cache; pull
// to refresh and a reconnect always read again.
const LIST_STALE_TIME_MS = 30_000;
const DETAIL_STALE_TIME_MS = 15_000;
const DIFF_STALE_TIME_MS = 60_000;

// Boundedness: list rows and one pull request's detail are small, a diff is
// not. Once a key has no observers it becomes evictable; each family keeps only
// its most recently released keys — enough to make back-navigation instant.
export const PULL_REQUEST_LIST_RETAINED_KEY_LIMIT = 6;
export const PULL_REQUEST_DETAIL_RETAINED_KEY_LIMIT = 8;
export const PULL_REQUEST_DIFF_RETAINED_KEY_LIMIT = 2;
/** People and labels of a repository, for the pickers and `@` completion. */
export const PULL_REQUEST_REPOSITORY_RETAINED_KEY_LIMIT = 4;
// A repository's people and labels change rarely; a reconnect reads them again.
const REPOSITORY_STALE_TIME_MS = 10 * 60_000;

/** The node is not connected: the screens say so instead of spinning. */
export class PullRequestNodeOfflineError extends Error {
  constructor() {
    super("This node is not connected. Reconnect to it and pull to refresh.");
    this.name = "PullRequestNodeOfflineError";
  }
}

/** Saved on the device: bump a version when its contract shape changes. */
const SAVED_LIST = schemaSavedQueryCodec(Schema.Array(ChangeRequest), 1);
const SAVED_DETAIL = schemaSavedQueryCodec(SourceControlChangeRequestDetail, 1);
const SAVED_ACTIVITY = schemaSavedQueryCodec(ChangeRequestActivity, 1);

export interface PullRequestListInput {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly state: PullRequestsStateFilter;
  readonly involvement?: ChangeRequestInvolvement | undefined;
  /** Rows per read (the web's `PULL_REQUESTS_LIST_LIMIT`). */
  readonly limit: number;
  readonly enabled?: boolean;
}

export interface PullRequestInput {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly number: number | null;
  readonly enabled?: boolean;
}

export interface PullRequestDiffInput extends PullRequestInput {
  /** The head the diff is read at; a new head is a new read. */
  readonly headSha: string | null;
  /** A retarget can change the patch even when the head stays the same. */
  readonly baseRefName?: string | null;
  /** A moving target can change the patch without a retarget. */
  readonly baseSha?: string | null;
  readonly commitSha?: string | null;
}

export interface PullRequestRepositoryInput {
  readonly environmentId: EnvironmentId | null;
  readonly cwd: string | null;
  readonly enabled?: boolean;
}

export type PullRequestInvolvedInput = Pick<
  CrossRepositoryReadTarget,
  "environmentId" | "sources" | "cwds"
>;

export type InvolvedPullRequestPage = SourceControlInvolvedChangeRequestsResult & {
  /** Device time of the oldest answer still on screen. Never persisted. */
  readonly oldestReadAt: number;
  readonly retained: boolean;
};

type EnabledPullRequestListInput = KeyedQueryEnabledInput<
  PullRequestListInput,
  "environmentId" | "cwd"
>;

type EnabledPullRequestInput = KeyedQueryEnabledInput<
  PullRequestInput,
  "environmentId" | "cwd" | "number"
>;

/** The raw patch; each screen that reads it splits it (`splitPullRequestPatch`). */
type EnabledPullRequestDiffInput = KeyedQueryEnabledInput<
  PullRequestDiffInput,
  "environmentId" | "cwd" | "number"
>;

type EnabledPullRequestRepositoryInput = KeyedQueryEnabledInput<
  PullRequestRepositoryInput,
  "environmentId" | "cwd"
>;

function listKey(input: PullRequestListInput): string {
  return `${input.environmentId}${KEY_SEP}${input.cwd}${KEY_SEP}${input.state}${KEY_SEP}${
    input.involvement ?? "all"
  }${KEY_SEP}${input.limit}`;
}

function involvedKey(input: PullRequestInvolvedInput): string {
  return `${input.environmentId}${KEY_SEP}${JSON.stringify([input.sources, input.cwds])}`;
}

function pullRequestEnabled<T extends PullRequestInput>(
  input: T,
): input is KeyedQueryEnabledInput<T, "environmentId" | "cwd" | "number"> {
  return (
    (input.enabled ?? true) &&
    input.environmentId !== null &&
    input.cwd !== null &&
    input.number !== null
  );
}

function pullRequestKey(input: PullRequestInput): string {
  return `${input.environmentId}${KEY_SEP}${input.cwd}${KEY_SEP}${input.number}`;
}

function repositoryEnabled(
  input: PullRequestRepositoryInput,
): input is EnabledPullRequestRepositoryInput {
  return (input.enabled ?? true) && input.environmentId !== null && input.cwd !== null;
}

function repositoryKey(input: PullRequestRepositoryInput): string {
  return `${input.environmentId}${KEY_SEP}${input.cwd}`;
}

/**
 * Manual refresh bypasses the node's shared answer for exactly one read.
 * The keyed registry starts a new controller run synchronously, or joins an
 * existing one. Never leave a flag for a later poll, watch or reconnect when
 * a read was joined or the screen disappeared before the gesture landed.
 */
function manualHostRead<TInput>(keyOf: (input: TInput) => string) {
  const pending = new Set<string>();
  return {
    take: (input: TInput) => pending.delete(keyOf(input)),
    refresh<TData>(query: MobileQuery<TInput, TData>, input: TInput) {
      const key = query.keyOf(input);
      if (key === null || query.getSnapshot(key).isFetching) return;
      const hostKey = keyOf(input);
      pending.add(hostKey);
      try {
        query.refresh(key);
      } finally {
        pending.delete(hostKey);
      }
    },
  };
}

/** Reads of the live connection, resolved inside each read. */
export interface PullRequestReadsDeps {
  readonly readClient: (environmentId: EnvironmentId) => Pick<WsRpcClient, "sourceControl"> | null;
  /** Identity of the accepted shell on this socket attempt, including verified resumes. */
  readonly readSession: (environmentId: EnvironmentId) => object | null;
}

/** One per app: every screen of it shares the answers. */
export function createPullRequestReads({ readClient, readSession }: PullRequestReadsDeps) {
  const pullRequestCache = createMobileQueryCache("pull-requests", {
    storage: "own",
    readSession,
  });

  function sourceControlClient(environmentId: EnvironmentId) {
    const client = readClient(environmentId);
    if (client === null || readSession(environmentId) === null)
      throw new PullRequestNodeOfflineError();
    return client.sourceControl;
  }

  // ---------------------------------------------------------------------------
  // List (one state, optionally narrowed to the viewer's involvement)
  // ---------------------------------------------------------------------------

  const freshList = manualHostRead(listKey);

  const pullRequestListQuery = pullRequestCache.defineQuery<
    PullRequestListInput,
    ReadonlyArray<ChangeRequest>,
    EnabledPullRequestListInput
  >({
    label: "list",
    staleTime: LIST_STALE_TIME_MS,
    retainedKeyLimit: PULL_REQUEST_LIST_RETAINED_KEY_LIMIT,
    isEnabled: (input): input is EnabledPullRequestListInput =>
      (input.enabled ?? true) && input.environmentId !== null && input.cwd !== null,
    buildKey: listKey,
    resolveEnvironmentId: (input) => input.environmentId,
    persist: SAVED_LIST,
    run: (input) => {
      const fresh = freshList.take(input);
      return runWithRetry(() =>
        sourceControlClient(input.environmentId).listChangeRequests({
          cwd: input.cwd,
          state: input.state,
          limit: input.limit,
          ...(input.involvement ? { involvement: input.involvement } : {}),
          ...(fresh ? { fresh: true } : {}),
        }),
      );
    },
  });

  function requestFreshPullRequestList(input: PullRequestListInput): void {
    freshList.refresh(pullRequestListQuery, input);
  }

  // ---------------------------------------------------------------------------
  // All repositories. The search text is local, so typing does not change the read.
  // These cross-checkout answers stay in memory and only serve this socket attempt.
  // ---------------------------------------------------------------------------

  const freshInvolved = manualHostRead(involvedKey);

  const pullRequestInvolvedQuery: MobileQuery<PullRequestInvolvedInput, InvolvedPullRequestPage> =
    pullRequestCache.defineQuery<PullRequestInvolvedInput, InvolvedPullRequestPage>({
      label: "involved",
      staleTime: 60_000,
      retainedKeyLimit: PULL_REQUEST_LIST_RETAINED_KEY_LIMIT,
      isEnabled: (input) => input.cwds.length > 0,
      buildKey: involvedKey,
      resolveEnvironmentId: (input) => input.environmentId,
      run: async (input) => {
        const snapshot = pullRequestInvolvedQuery.getSnapshot(
          pullRequestInvolvedQuery.keyOf(input),
        );
        const session = readSession(input.environmentId);
        const refresh = freshInvolved.take(input);
        if (!session) throw new PullRequestNodeOfflineError();
        const previous = session === snapshot.liveSession ? snapshot.data : null;
        // Teardown imports this module on startup. Load the review rules only for this read.
        const {
          CROSS_REPOSITORY_INVOLVEMENTS,
          CROSS_REPOSITORY_ROW_LIMIT,
          keepCrossRepositoryRowsWhileIncomplete,
        } = await import("@ryco/client-runtime/state/pull-request-review");
        if (session !== readSession(input.environmentId)) throw new PullRequestNodeOfflineError();
        const result = await sourceControlClient(input.environmentId).listInvolvedChangeRequests({
          cwds: input.cwds,
          state: "all",
          involvements: CROSS_REPOSITORY_INVOLVEMENTS,
          limit: CROSS_REPOSITORY_ROW_LIMIT,
          ...(input.sources === "hosts" ? { sources: "hosts" as const } : {}),
          ...(refresh ? { refresh: true } : previous === null ? { interactive: true } : {}),
        });
        const page = keepCrossRepositoryRowsWhileIncomplete(previous, result);
        const retained = page.entries.length > result.entries.length;
        return {
          ...page,
          retained,
          oldestReadAt: retained && previous ? previous.oldestReadAt : Date.now(),
        };
      },
    });

  /** Skip the host cache only when someone explicitly requests it. */
  function refreshInvolvedPullRequests(input: PullRequestInvolvedInput): void {
    freshInvolved.refresh(pullRequestInvolvedQuery, input);
  }

  // ---------------------------------------------------------------------------
  // One pull request: detail, activity, diff
  // ---------------------------------------------------------------------------

  const freshDetail = manualHostRead(pullRequestKey);

  /** Ask the host now instead of reusing a detail other surfaces share. */
  function requestFreshPullRequestDetail(input: PullRequestInput): void {
    freshDetail.refresh(pullRequestDetailQuery, input);
  }

  const pullRequestDetailQuery = pullRequestCache.defineQuery<
    PullRequestInput,
    SourceControlChangeRequestDetail,
    EnabledPullRequestInput
  >({
    label: "detail",
    staleTime: DETAIL_STALE_TIME_MS,
    retainedKeyLimit: PULL_REQUEST_DETAIL_RETAINED_KEY_LIMIT,
    isEnabled: pullRequestEnabled,
    buildKey: pullRequestKey,
    resolveEnvironmentId: (input) => input.environmentId,
    persist: SAVED_DETAIL,
    run: (input) => {
      const fresh = freshDetail.take(input);
      return runWithRetry(() =>
        sourceControlClient(input.environmentId).getChangeRequestDetail({
          cwd: input.cwd,
          reference: String(input.number),
          fullContent: true,
          ...(fresh ? { fresh: true } : {}),
        }),
      );
    },
  });

  const pullRequestActivityQuery = pullRequestCache.defineQuery<
    PullRequestInput,
    ChangeRequestActivity,
    EnabledPullRequestInput
  >({
    label: "activity",
    staleTime: DETAIL_STALE_TIME_MS,
    retainedKeyLimit: PULL_REQUEST_DETAIL_RETAINED_KEY_LIMIT,
    isEnabled: pullRequestEnabled,
    buildKey: pullRequestKey,
    resolveEnvironmentId: (input) => input.environmentId,
    persist: SAVED_ACTIVITY,
    run: (input) =>
      runWithRetry(() =>
        sourceControlClient(input.environmentId).getChangeRequestActivity({
          cwd: input.cwd,
          reference: String(input.number),
        }),
      ),
  });

  /**
   * A confirmation can outlive its render. Reject it if the displayed revision,
   * viewer or permissions were replaced, even on the same connection.
   */
  function pullRequestReadsStillCurrent(
    input: PullRequestInput & {
      readonly detail: SourceControlChangeRequestDetail;
      readonly activity: ChangeRequestActivity;
      readonly session: object | null;
    },
  ): boolean {
    if (!pullRequestEnabled(input)) return false;
    const session = readSession(input.environmentId);
    if (input.session !== session) return false;
    const detail = pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(input));
    const activity = pullRequestActivityQuery.getSnapshot(pullRequestActivityQuery.keyOf(input));
    return (
      detail.data === input.detail &&
      activity.data === input.activity &&
      isCurrentMobileAnswer(detail, session) &&
      isCurrentMobileAnswer(activity, session)
    );
  }

  const pullRequestDiffQuery = pullRequestCache.defineQuery<
    PullRequestDiffInput,
    string,
    EnabledPullRequestDiffInput
  >({
    label: "diff",
    staleTime: DIFF_STALE_TIME_MS,
    retainedKeyLimit: PULL_REQUEST_DIFF_RETAINED_KEY_LIMIT,
    isEnabled: pullRequestEnabled,
    buildKey: (input) =>
      `${pullRequestKey(input)}${KEY_SEP}${JSON.stringify([input.headSha, input.baseRefName, input.baseSha, input.commitSha])}`,
    resolveEnvironmentId: (input) => input.environmentId,
    // A refused (too large) diff is not retried: the host will refuse it again.
    run: (input) =>
      sourceControlClient(input.environmentId).getChangeRequestDiff({
        cwd: input.cwd,
        reference: String(input.number),
        ...(input.headSha ? { expectedHeadSha: input.headSha } : {}),
        ...(input.baseSha ? { expectedBaseSha: input.baseSha } : {}),
        ...(input.commitSha ? { commitSha: input.commitSha } : {}),
      }),
  });

  /**
   * A guide can still be on screen when the host retargets a PR, a new patch
   * lands or a session changes. A tap only reads these exact cache entries.
   * Unlike a review submission it needs no activity read or write permission.
   */
  function pullRequestPatchStillCurrent(
    input: PullRequestDiffInput,
    shown: {
      readonly detail: SourceControlChangeRequestDetail;
      readonly patch: string;
      readonly session: object | null;
    },
  ): boolean {
    if (!pullRequestEnabled(input) || shown.detail.number !== input.number) return false;
    const session = readSession(input.environmentId);
    if (!session || shown.session !== session) return false;
    const detail = pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(input));
    const diff = pullRequestDiffQuery.getSnapshot(pullRequestDiffQuery.keyOf(input));
    return (
      detail.data === shown.detail &&
      diff.data === shown.patch &&
      isCurrentMobileAnswer(detail, session) &&
      isCurrentMobileAnswer(diff, session)
    );
  }

  // ---------------------------------------------------------------------------
  // A repository's people and labels (pickers, `@` completion)
  // ---------------------------------------------------------------------------

  // In this cache like every other read of the node's pull requests: bounded,
  // dropped with the node, counted and cleared in Storage. Never saved on the
  // device.

  const pullRequestRepositoryPeopleQuery = pullRequestCache.defineQuery<
    PullRequestRepositoryInput,
    ReadonlyArray<SourceControlAssigneeCandidate>,
    EnabledPullRequestRepositoryInput
  >({
    label: "people",
    staleTime: REPOSITORY_STALE_TIME_MS,
    retainedKeyLimit: PULL_REQUEST_REPOSITORY_RETAINED_KEY_LIMIT,
    isEnabled: repositoryEnabled,
    buildKey: repositoryKey,
    resolveEnvironmentId: (input) => input.environmentId,
    run: (input) =>
      runWithRetry(() =>
        sourceControlClient(input.environmentId).listIssueAssignees({
          cwd: input.cwd,
        }),
      ),
  });

  const pullRequestRepositoryLabelsQuery = pullRequestCache.defineQuery<
    PullRequestRepositoryInput,
    ReadonlyArray<SourceControlLabel>,
    EnabledPullRequestRepositoryInput
  >({
    label: "labels",
    staleTime: REPOSITORY_STALE_TIME_MS,
    retainedKeyLimit: PULL_REQUEST_REPOSITORY_RETAINED_KEY_LIMIT,
    isEnabled: repositoryEnabled,
    buildKey: repositoryKey,
    resolveEnvironmentId: (input) => input.environmentId,
    run: (input) =>
      runWithRetry(() =>
        sourceControlClient(input.environmentId).listIssueLabels({
          cwd: input.cwd,
        }),
      ),
  });

  // ---------------------------------------------------------------------------
  // Refresh after a change
  // ---------------------------------------------------------------------------

  /**
   * Reads again what a change to one pull request made stale, by the shared
   * `resolveChangeRequestRefreshScope`: `checkout` is every pull request read of
   * the checkout (lists, details, activity, diffs); otherwise this pull request's
   * detail and activity and the checkout's lists, as the scope says.
   */
  function refreshPullRequestReads(input: {
    readonly environmentId: EnvironmentId;
    readonly cwd: string;
    readonly number: number;
    readonly scope: ChangeRequestRefreshScope;
  }): void {
    const { environmentId, cwd, scope } = input;
    const number = String(input.number);
    pullRequestCache.refreshMatching(([label, environment, checkout, reference]) => {
      if (environment !== environmentId) return false;
      if (label === "involved") return scope.checkout || scope.lists;
      if (checkout !== cwd) return false;
      if (scope.checkout) return true;
      switch (label) {
        case "list":
          return scope.lists;
        case "detail":
          return scope.detail && reference === number;
        case "activity":
          return scope.activity && reference === number;
        default:
          return false;
      }
    });
  }

  // ---------------------------------------------------------------------------
  // Teardown
  // ---------------------------------------------------------------------------

  /** Environment teardown: forget every pull request this cache holds for one node. */
  function clearPullRequestStateForEnvironment(environmentId: EnvironmentId): void {
    pullRequestCache.clearEnvironment(environmentId);
  }

  /** Estimated bytes of one node's cached pull requests that are not on screen (Storage settings). */
  function pullRequestCacheBytes(environmentId: EnvironmentId): number {
    let bytes = 0;
    for (const [, data] of pullRequestCache.unobservedEntries(environmentId)) {
      bytes += cachedPayloadBytes(data);
    }
    return bytes;
  }

  /** Cache-only eviction of one node's pull requests that are not on screen. */
  function clearPullRequestCache(environmentId: EnvironmentId): void {
    pullRequestCache.clearUnobserved(environmentId);
  }

  function resetForTests(): void {
    pullRequestCache.resetForTests();
  }

  return {
    pullRequestListQuery,
    requestFreshPullRequestList,
    pullRequestInvolvedQuery,
    refreshInvolvedPullRequests,
    requestFreshPullRequestDetail,
    pullRequestDetailQuery,
    pullRequestActivityQuery,
    pullRequestReadsStillCurrent,
    pullRequestDiffQuery,
    pullRequestPatchStillCurrent,
    pullRequestRepositoryPeopleQuery,
    pullRequestRepositoryLabelsQuery,
    refreshPullRequestReads,
    clearPullRequestStateForEnvironment,
    pullRequestCacheBytes,
    clearPullRequestCache,
    resetForTests,
  };
}

export type PullRequestReads = ReturnType<typeof createPullRequestReads>;
