import type { ChangeRequest, EnvironmentId } from "@ryco/contracts";
import { PULL_REQUESTS_LIST_LIMIT } from "@ryco/client-runtime/state/pull-request-review";
import * as Option from "effect/Option";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  clients: new Map<string, unknown>(),
  sessions: new Map<string, object>(),
}));

// The live RPC client comes off the connection supervisor; here it is a plain
// map, so the cache runs without the native connection stack.
vi.mock("../connection/environmentApi", () => ({
  readEnvironmentSession: (environmentId: string) => mocks.sessions.get(environmentId) ?? null,
  readRpcClient: (environmentId: string) => mocks.clients.get(environmentId) ?? null,
}));

import {
  clearPullRequestCache,
  clearPullRequestStateForEnvironment,
  pullRequestCacheBytes,
  pullRequestRepositoryLabelsQuery,
  pullRequestRepositoryPeopleQuery,
  pullRequestDetailQuery,
  pullRequestActivityQuery,
  pullRequestReadsStillCurrent,
  pullRequestPatchStillCurrent,
  requestFreshPullRequestDetail,
  requestFreshPullRequestList,
  pullRequestDiffQuery,
  pullRequestListQuery,
  pullRequestInvolvedQuery,
  refreshInvolvedPullRequests,
  PullRequestNodeOfflineError,
  refreshPullRequestReads,
  resetPullRequestAtomsForTests,
} from "./pullRequestAtoms";
import {
  resetSavedQueryStoreForTests,
  setSavedQueryStore,
} from "@ryco/mobile-core/persistence/savedQueries";
import { createMemorySavedQueryStore } from "@ryco/mobile-core/persistence/savedQueries.testSupport";

const ENV = "env-a" as EnvironmentId;
const OTHER_ENV = "env-b" as EnvironmentId;
const CWD = "/work/project";

function row(number: number): ChangeRequest {
  return {
    provider: "github",
    number,
    title: `Change ${number}`,
    url: `https://github.com/acme/app/pull/${number}`,
    baseRefName: "main",
    headRefName: `feature-${number}`,
    state: "open",
    updatedAt: Option.none(),
  };
}

function setSourceControl(environmentId: EnvironmentId, sourceControl: Record<string, unknown>) {
  mocks.clients.set(environmentId, { sourceControl });
  mocks.sessions.set(environmentId, {});
}

/** Let every pending microtask (including runWithRetry's link) settle. */
function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

const PATCH = [
  "diff --git a/src/a.ts b/src/a.ts",
  "--- a/src/a.ts",
  "+++ b/src/a.ts",
  "@@ -1 +1 @@",
  "-old",
  "+new",
  "",
].join("\n");

beforeEach(() => {
  resetPullRequestAtomsForTests();
  resetSavedQueryStoreForTests();
  mocks.clients.clear();
  mocks.sessions.clear();
});

describe("pull request reads", () => {
  it("shares opt-in host reads, retries partial results through the host cache and forgets them with the session", async () => {
    const store = createMemorySavedQueryStore();
    setSavedQueryStore(store);
    const input = { environmentId: ENV, cwds: [CWD], sources: "hosts" } as const;
    const key = pullRequestInvolvedQuery.keyOf(input);
    expect(key).not.toBe(pullRequestInvolvedQuery.keyOf({ ...input, sources: "all" }));
    expect(key).not.toBe(pullRequestInvolvedQuery.keyOf({ ...input, environmentId: OTHER_ENV }));
    expect(pullRequestInvolvedQuery.keyOf({ ...input, cwds: [] })).toBeNull();
    const source = {
      scope: "host",
      name: "github.com",
      provider: "github",
      status: "ok",
      truncated: false,
      viewerLogin: "alice",
    };
    const answers = {
      entries: [
        {
          changeRequest: row(7),
          repositoryKey: "github.com/acme/app",
          repositoryLabel: "acme/app",
          involvements: ["authored"],
        },
      ],
      skippedCwds: [],
      sources: [source],
      truncated: false,
    };
    const listInvolvedChangeRequests = vi.fn(async (_input: object) => answers);
    setSourceControl(ENV, { listInvolvedChangeRequests });
    const release = pullRequestInvolvedQuery.watch(input);
    const releaseSecond = pullRequestInvolvedQuery.watch({ ...input });
    await pullRequestInvolvedQuery.refreshAsync(key);
    const base = {
      cwds: [CWD],
      state: "all",
      involvements: ["review-requested", "authored"],
      sources: "hosts",
      limit: 100,
    };
    expect(listInvolvedChangeRequests.mock.calls).toEqual([[{ ...base, interactive: true }]]);
    const firstReadAt = pullRequestInvolvedQuery.getSnapshot(key).data?.oldestReadAt;
    listInvolvedChangeRequests.mockResolvedValue({
      ...answers,
      entries: [],
      sources: [{ ...source, truncated: true }],
    });
    await pullRequestInvolvedQuery.refreshAsync(key);
    expect(pullRequestInvolvedQuery.getSnapshot(key).data?.entries).toEqual(answers.entries);
    expect(pullRequestInvolvedQuery.getSnapshot(key).data).toMatchObject({
      retained: true,
      oldestReadAt: firstReadAt,
    });
    expect(listInvolvedChangeRequests).toHaveBeenLastCalledWith(base);
    refreshInvolvedPullRequests(input);
    await pullRequestInvolvedQuery.refreshAsync(key);
    expect(listInvolvedChangeRequests).toHaveBeenLastCalledWith({ ...base, refresh: true });
    refreshPullRequestReads({
      environmentId: ENV,
      cwd: CWD,
      number: 7,
      scope: { checkout: false, lists: true, activity: false, detail: false },
    });
    await pullRequestInvolvedQuery.refreshAsync(key);
    expect(listInvolvedChangeRequests).toHaveBeenCalledTimes(4);
    expect(listInvolvedChangeRequests).toHaveBeenLastCalledWith(base);
    mocks.sessions.set(ENV, {});
    await pullRequestInvolvedQuery.refreshAsync(key);
    expect(pullRequestInvolvedQuery.getSnapshot(key).data?.entries).toEqual([]);
    expect(pullRequestInvolvedQuery.getSnapshot(key).data?.retained).toBe(false);
    await store.flush();
    expect(store.rows.size).toBe(0);
    release();
    releaseSecond();
    clearPullRequestStateForEnvironment(ENV);
    expect(pullRequestInvolvedQuery.getSnapshot(key).data).toBeNull();
  });

  it("reads one list per state and involvement, with the web's row limit", async () => {
    const listChangeRequests = vi.fn(async () => [row(1)]);
    setSourceControl(ENV, { listChangeRequests });
    const all = {
      environmentId: ENV,
      cwd: CWD,
      state: "open",
      limit: PULL_REQUESTS_LIST_LIMIT,
    } as const;
    const authored = { ...all, involvement: "authored" } as const;
    expect(pullRequestListQuery.keyOf(all)).not.toBe(pullRequestListQuery.keyOf(authored));

    const releaseAll = pullRequestListQuery.watch(all);
    const releaseAuthored = pullRequestListQuery.watch(authored);
    await flush();

    expect(listChangeRequests).toHaveBeenCalledWith({
      cwd: CWD,
      state: "open",
      limit: PULL_REQUESTS_LIST_LIMIT,
    });
    expect(listChangeRequests).toHaveBeenCalledWith({
      cwd: CWD,
      state: "open",
      limit: PULL_REQUESTS_LIST_LIMIT,
      involvement: "authored",
    });
    expect(
      pullRequestListQuery.getSnapshot(pullRequestListQuery.keyOf(all)).data?.map((e) => e.number),
    ).toEqual([1]);
    releaseAll();
    releaseAuthored();
  });

  it("reads the full detail by number", async () => {
    const getChangeRequestDetail = vi.fn(async () => ({ ...row(7), body: "" }));
    setSourceControl(ENV, { getChangeRequestDetail });
    const input = { environmentId: ENV, cwd: CWD, number: 7 };
    const release = pullRequestDetailQuery.watch(input);
    await flush();
    expect(getChangeRequestDetail).toHaveBeenCalledWith({
      cwd: CWD,
      reference: "7",
      fullContent: true,
    });
    expect(
      pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(input)).data?.number,
    ).toBe(7);
    release();
  });

  it("only bypasses the host cache for the manually refreshed list key, once", async () => {
    const listChangeRequests = vi.fn(async (_input: object) => [row(1)]);
    setSourceControl(ENV, { listChangeRequests });
    const all = { environmentId: ENV, cwd: CWD, state: "open", limit: 100 } as const;
    const mine = { ...all, involvement: "authored" } as const;
    const other = { ...mine, cwd: "/work/other" };
    requestFreshPullRequestList(other); // No controller. Never affect a future watch.
    const release = [all, mine, other].map(pullRequestListQuery.watch);
    requestFreshPullRequestList(all); // Already reading.
    await flush();
    expect(listChangeRequests.mock.calls.every(([call]) => !("fresh" in call))).toBe(true);
    listChangeRequests.mockClear();
    requestFreshPullRequestList({ ...all, enabled: false });
    requestFreshPullRequestList({ ...mine, cwd: null });
    requestFreshPullRequestList(mine);
    requestFreshPullRequestList(mine); // Join a fast second gesture.
    await flush();
    const request = { cwd: CWD, state: "open", limit: 100, involvement: "authored" };
    expect(listChangeRequests).toHaveBeenCalledExactlyOnceWith({ ...request, fresh: true });

    listChangeRequests.mockClear();
    await Promise.all(
      [all, mine, other].map((input) =>
        pullRequestListQuery.refreshAsync(pullRequestListQuery.keyOf(input)),
      ),
    );
    expect(listChangeRequests).toHaveBeenCalledTimes(3);
    expect(listChangeRequests).toHaveBeenCalledWith(request);
    expect(listChangeRequests.mock.calls.every(([call]) => !("fresh" in call))).toBe(true);
    for (const close of release) close();
  });

  it("asks the node to read the host now only on a pull to refresh", async () => {
    const getChangeRequestDetail = vi.fn(async (_input: object) => ({ ...row(7), body: "" }));
    setSourceControl(ENV, { getChangeRequestDetail });
    const input = { environmentId: ENV, cwd: CWD, number: 7 };
    const release = pullRequestDetailQuery.watch(input);
    await flush();
    const key = pullRequestDetailQuery.keyOf(input);
    requestFreshPullRequestDetail(input);
    await flush();
    // Reads that are not a pull to refresh (a later refresh) may be answered from a share.
    await pullRequestDetailQuery.refreshAsync(key);
    expect(getChangeRequestDetail.mock.calls.map(([call]) => call)).toEqual([
      { cwd: CWD, reference: "7", fullContent: true },
      { cwd: CWD, reference: "7", fullContent: true, fresh: true },
      { cwd: CWD, reference: "7", fullContent: true },
    ]);
    release();
  });

  it("reads the diff at the head it was asked for", async () => {
    const getChangeRequestDiff = vi.fn(async () => PATCH);
    setSourceControl(ENV, { getChangeRequestDiff });
    const input = { environmentId: ENV, cwd: CWD, number: 7, headSha: "abc1234" };
    // A retarget can change the patch even when the head stays the same.
    expect(pullRequestDiffQuery.keyOf({ ...input, baseRefName: "main" })).not.toBe(
      pullRequestDiffQuery.keyOf({ ...input, baseRefName: "release" }),
    );
    // A new head is a new read.
    expect(pullRequestDiffQuery.keyOf(input)).not.toBe(
      pullRequestDiffQuery.keyOf({ ...input, headSha: "def5678" }),
    );
    const release = pullRequestDiffQuery.watch(input);
    await flush();
    expect(getChangeRequestDiff).toHaveBeenCalledWith({
      cwd: CWD,
      reference: "7",
      expectedHeadSha: "abc1234",
    });
    expect(pullRequestDiffQuery.getSnapshot(pullRequestDiffQuery.keyOf(input)).data).toBe(PATCH);
    const pinned = { ...input, baseRefName: "main", baseSha: "aaa1111" };
    expect(pullRequestDiffQuery.keyOf(pinned)).not.toBe(
      pullRequestDiffQuery.keyOf({ ...pinned, baseSha: "bbb2222" }),
    );
    const releasePinned = pullRequestDiffQuery.watch(pinned);
    await flush();
    expect(getChangeRequestDiff).toHaveBeenLastCalledWith({
      cwd: CWD,
      reference: "7",
      expectedHeadSha: input.headSha,
      expectedBaseSha: pinned.baseSha,
    });
    releasePinned();
    const scoped = { ...pinned, commitSha: "cafed00d" };
    expect(pullRequestDiffQuery.keyOf(scoped)).not.toBe(pullRequestDiffQuery.keyOf(pinned));
    const releaseScoped = pullRequestDiffQuery.watch(scoped);
    await flush();
    expect(getChangeRequestDiff).toHaveBeenLastCalledWith({
      cwd: CWD,
      reference: "7",
      expectedHeadSha: input.headSha,
      expectedBaseSha: pinned.baseSha,
      commitSha: scoped.commitSha,
    });
    releaseScoped();
    release();
  });

  it("says the node is offline instead of reading through nothing", async () => {
    const input = { environmentId: ENV, cwd: CWD, number: 7 };
    const release = pullRequestDetailQuery.watch(input);
    await flush();
    const state = pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(input));
    expect(state.data).toBeNull();
    expect(state.error).toBeInstanceOf(PullRequestNodeOfflineError);
    release();
  });

  it("keeps each live read and shows it first the next time, while the node reads again", async () => {
    const store = createMemorySavedQueryStore();
    setSavedQueryStore(store);
    const input = {
      environmentId: ENV,
      cwd: CWD,
      state: "open",
      limit: PULL_REQUESTS_LIST_LIMIT,
    } as const;
    setSourceControl(ENV, { listChangeRequests: vi.fn(async () => [row(1)]) });
    const live = pullRequestListQuery.watch(input);
    await flush();
    live();
    await store.flush();
    expect(store.rows.size).toBe(1);

    // The node goes away; a fresh cache shows the kept copy with the offline error.
    resetPullRequestAtomsForTests();
    mocks.clients.clear();
    mocks.sessions.clear();
    const offline = pullRequestListQuery.watch(input);
    await flush();
    let state = pullRequestListQuery.getSnapshot(pullRequestListQuery.keyOf(input));
    expect(state.data).toEqual([row(1)]);
    expect(state.savedAt).toBe(1);
    expect(state.error).toBeInstanceOf(PullRequestNodeOfflineError);
    offline();

    // Back online: the kept copy shows at once, and the live answer replaces it.
    resetPullRequestAtomsForTests();
    let answer: (rows: ChangeRequest[]) => void = () => {};
    setSourceControl(ENV, {
      listChangeRequests: vi.fn(
        () =>
          new Promise<ChangeRequest[]>((resolve) => {
            answer = resolve;
          }),
      ),
    });
    const online = pullRequestListQuery.watch(input);
    await flush();
    state = pullRequestListQuery.getSnapshot(pullRequestListQuery.keyOf(input));
    expect(state).toMatchObject({ data: [row(1)], isLoading: false, isFetching: true });
    answer([row(2)]);
    await flush();
    state = pullRequestListQuery.getSnapshot(pullRequestListQuery.keyOf(input));
    expect(state).toMatchObject({ data: [row(2)], savedAt: null, isFetching: false });
    online();
    await store.flush();
    expect([...store.rows.values()][0]?.payload).toContain('"number":2');

    // Nothing kept for a pull request: the offline error stays.
    mocks.clients.clear();
    mocks.sessions.clear();
    const detail = { environmentId: ENV, cwd: CWD, number: 9 };
    const releaseDetail = pullRequestDetailQuery.watch(detail);
    await flush();
    expect(pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(detail))).toMatchObject({
      data: null,
    });
    expect(
      pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(detail)).error,
    ).toBeInstanceOf(PullRequestNodeOfflineError);
    releaseDetail();
  });

  it("has no key until the checkout and number are known", () => {
    expect(pullRequestDetailQuery.keyOf({ environmentId: ENV, cwd: null, number: 7 })).toBeNull();
    expect(pullRequestDetailQuery.keyOf({ environmentId: ENV, cwd: CWD, number: null })).toBeNull();
  });
});

describe("review authority", () => {
  const input = { environmentId: ENV, cwd: CWD, number: 7 };
  const detail = { ...row(7), headSha: "abc1234", body: "", comments: [], truncated: false };
  const activity = {
    provider: "github",
    number: 7,
    headSha: "abc1234",
    viewer: {
      login: "reviewer",
      isAuthor: false,
      canReview: true,
      canMerge: true,
      canUpdate: true,
      canUpdateBranch: false,
      canEnableAutoMerge: false,
      canDisableAutoMerge: false,
    },
    timeline: [],
    timelineTruncated: false,
    reviewThreads: [],
    reviewThreadsTruncated: false,
    pendingReview: null,
  } as const;

  it("rechecks a guide tap only against the exact live detail and comparison, without another read", async () => {
    const getChangeRequestDetail = vi.fn(async () => detail);
    const getChangeRequestDiff = vi.fn(async () => PATCH);
    setSourceControl(ENV, { getChangeRequestDetail, getChangeRequestDiff });
    const comparison = { ...input, headSha: detail.headSha, baseRefName: "main" };
    const displayed = { detail, patch: PATCH, session: mocks.sessions.get(ENV) ?? null };
    const stop = pullRequestDetailQuery.watch(input);
    const stopDiff = pullRequestDiffQuery.watch(comparison);
    await flush();
    expect(pullRequestPatchStillCurrent(comparison, displayed)).toBe(true);
    for (const patch of [
      { environmentId: OTHER_ENV },
      { cwd: "/other" },
      { number: 8 },
      { headSha: "deadbeef" },
      { baseRefName: "other" },
      { baseSha: "bca3521" },
      { commitSha: "eee1111" },
      { enabled: false },
    ])
      expect(pullRequestPatchStillCurrent({ ...comparison, ...patch }, displayed)).toBe(false);
    expect(
      pullRequestPatchStillCurrent(comparison, {
        ...displayed,
        patch: PATCH.replace("new", "newer"),
      }),
    ).toBe(false);
    expect(pullRequestPatchStillCurrent(comparison, { ...displayed, detail: { ...detail } })).toBe(
      false,
    );
    expect(getChangeRequestDetail).toHaveBeenCalledOnce();
    expect(getChangeRequestDiff).toHaveBeenCalledOnce();
    const refreshing = pullRequestDiffQuery.refreshAsync(pullRequestDiffQuery.keyOf(comparison));
    expect(pullRequestPatchStillCurrent(comparison, displayed)).toBe(false);
    await refreshing;
    expect(pullRequestPatchStillCurrent(comparison, displayed)).toBe(true);
    mocks.sessions.set(ENV, {});
    expect(pullRequestPatchStillCurrent(comparison, displayed)).toBe(false);
    stopDiff();
    stop();
  });

  it("uses the current shell attempt even if the RPC client was reused", async () => {
    const getChangeRequestDetail = vi.fn(async () => detail);
    const getChangeRequestActivity = vi.fn(async () => activity);
    setSourceControl(ENV, { getChangeRequestDetail, getChangeRequestActivity });
    const shown = { ...input, detail, activity, session: mocks.sessions.get(ENV) ?? null };
    const release = pullRequestDetailQuery.watch(input);
    const releaseViewer = pullRequestActivityQuery.watch(input);
    await flush();
    expect(pullRequestReadsStillCurrent(shown)).toBe(true);
    release();
    releaseViewer();
    const session = {};
    mocks.sessions.set(ENV, session);
    expect(pullRequestReadsStillCurrent(shown)).toBe(false);
    const stop = pullRequestDetailQuery.watch(input);
    await flush();
    expect(pullRequestReadsStillCurrent({ ...shown, session })).toBe(false);
    const stopActivity = pullRequestActivityQuery.watch(input);
    await flush();
    expect(getChangeRequestDetail).toHaveBeenCalledTimes(2);
    expect(getChangeRequestActivity).toHaveBeenCalledTimes(2);
    expect(pullRequestReadsStillCurrent({ ...shown, session })).toBe(true);
    expect(pullRequestReadsStillCurrent(shown)).toBe(false);
    stop();
    stopActivity();
  });

  it("invalidates confirmations during a refresh, after a failed viewer read and after identity changes", async () => {
    const getChangeRequestActivity = vi.fn(async () => activity);
    setSourceControl(ENV, { getChangeRequestDetail: async () => detail, getChangeRequestActivity });
    const release = pullRequestDetailQuery.watch(input);
    const releaseViewer = pullRequestActivityQuery.watch(input);
    await flush();
    const shown = { ...input, detail, activity, session: mocks.sessions.get(ENV) ?? null };
    const key = pullRequestActivityQuery.keyOf(input);
    expect(pullRequestReadsStillCurrent(shown)).toBe(true);
    getChangeRequestActivity.mockRejectedValue(new Error("Cannot read viewer"));
    const failed = pullRequestActivityQuery.refreshAsync(key);
    expect(pullRequestReadsStillCurrent(shown)).toBe(false);
    await failed;
    expect(pullRequestActivityQuery.getSnapshot(key).data).toEqual(activity);
    expect(pullRequestReadsStillCurrent(shown)).toBe(false);
    const latest = { ...activity, viewer: { ...activity.viewer, login: "other" } };
    setSourceControl(ENV, {
      getChangeRequestActivity: async () => latest,
      getChangeRequestDetail: async () => detail,
    });
    await pullRequestActivityQuery.refreshAsync(key);
    expect(pullRequestReadsStillCurrent(shown)).toBe(false);
    expect(
      pullRequestReadsStillCurrent({
        ...shown,
        activity: latest,
        session: mocks.sessions.get(ENV) ?? null,
      }),
    ).toBe(false);
    release();
    releaseViewer();
  });

  it("never persists an answer belonging to an earlier socket attempt", async () => {
    const store = createMemorySavedQueryStore();
    setSavedQueryStore(store);
    let resolve!: (value: typeof detail) => void;
    setSourceControl(ENV, {
      getChangeRequestDetail: () =>
        new Promise<typeof detail>((done) => {
          resolve = done;
        }),
    });
    const release = pullRequestDetailQuery.watch(input);
    await flush();
    mocks.sessions.set(ENV, {});
    resolve(detail);
    await flush();
    await store.flush();
    const state = pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(input));
    expect(state.data).toBeNull();
    expect(state.error?.message).toContain("connection changed");
    expect(store.rows.size).toBe(0);
    release();
  });

  it("does not restore forgotten node content if persistence becomes available late on launch", async () => {
    setSourceControl(ENV, { getChangeRequestDetail: async () => detail });
    const stop = pullRequestDetailQuery.watch(input);
    await flush();
    expect(pullRequestDetailQuery.getSnapshot(pullRequestDetailQuery.keyOf(input)).data).toBe(
      detail,
    );
    stop();
    clearPullRequestStateForEnvironment(ENV);
    const store = createMemorySavedQueryStore();
    setSavedQueryStore(store);
    await flush();
    await store.flush();
    expect(store.rows.size).toBe(0);
  });

  it("replaces a released in-flight read once, even with multiple observers reconnecting", async () => {
    let finish!: (value: typeof detail) => void;
    const old = new Promise<typeof detail>((resolve) => {
      finish = resolve;
    });
    const getChangeRequestDetail = vi
      .fn()
      .mockReturnValueOnce(old)
      .mockResolvedValue({ ...detail, title: "replacement" });
    setSourceControl(ENV, { getChangeRequestDetail });
    const key = pullRequestDetailQuery.keyOf(input);
    const stop = pullRequestDetailQuery.watch(input);
    stop();
    mocks.sessions.set(ENV, {});
    const release = pullRequestDetailQuery.watch(input);
    pullRequestDetailQuery.fence(key);
    await pullRequestDetailQuery.refreshAsync(key);
    finish(detail);
    await flush();
    expect(getChangeRequestDetail).toHaveBeenCalledTimes(2);
    expect(pullRequestDetailQuery.getSnapshot(key).data?.title).toBe("replacement");
    release();
  });
});

describe("refresh after a change", () => {
  it("reads again only what the change made stale", async () => {
    const getChangeRequestDetail = vi.fn(async (input: { reference: string }) => ({
      ...row(Number(input.reference)),
      body: "",
    }));
    const listChangeRequests = vi.fn(async () => [row(7), row(8)]);
    const getChangeRequestDiff = vi.fn(async () => PATCH);
    setSourceControl(ENV, { getChangeRequestDetail, listChangeRequests, getChangeRequestDiff });
    const releases = [
      pullRequestDetailQuery.watch({ environmentId: ENV, cwd: CWD, number: 7 }),
      pullRequestDetailQuery.watch({ environmentId: ENV, cwd: CWD, number: 8 }),
      pullRequestListQuery.watch({ environmentId: ENV, cwd: CWD, state: "open", limit: 100 }),
      pullRequestDiffQuery.watch({ environmentId: ENV, cwd: CWD, number: 7, headSha: "abc1234" }),
    ];
    await flush();
    expect([
      getChangeRequestDetail.mock.calls.length,
      listChangeRequests.mock.calls.length,
      getChangeRequestDiff.mock.calls.length,
    ]).toEqual([2, 1, 1]);

    // A review moves #7's detail and the list rows, never a diff or another pull request.
    refreshPullRequestReads({
      environmentId: ENV,
      cwd: CWD,
      number: 7,
      scope: { checkout: false, detail: true, activity: true, lists: true },
    });
    await flush();
    expect(getChangeRequestDetail.mock.calls.map(([input]) => input.reference)).toEqual([
      "7",
      "8",
      "7",
    ]);
    expect(listChangeRequests).toHaveBeenCalledTimes(2);
    expect(getChangeRequestDiff).toHaveBeenCalledTimes(1);

    // A merge moves the whole checkout.
    refreshPullRequestReads({
      environmentId: ENV,
      cwd: CWD,
      number: 7,
      scope: { checkout: true, detail: false, activity: false, lists: false },
    });
    await flush();
    expect(getChangeRequestDetail).toHaveBeenCalledTimes(5);
    expect(listChangeRequests).toHaveBeenCalledTimes(3);
    expect(getChangeRequestDiff).toHaveBeenCalledTimes(2);
    for (const release of releases) release();
  });
});

describe("teardown", () => {
  it("forgets one node's pull requests and keeps another's", async () => {
    setSourceControl(ENV, { listChangeRequests: async () => [row(1)] });
    setSourceControl(OTHER_ENV, { listChangeRequests: async () => [row(2)] });
    const mine = { environmentId: ENV, cwd: CWD, state: "open", limit: 100 } as const;
    const theirs = { environmentId: OTHER_ENV, cwd: CWD, state: "open", limit: 100 } as const;
    const releaseMine = pullRequestListQuery.watch(mine);
    const releaseTheirs = pullRequestListQuery.watch(theirs);
    await flush();
    releaseMine();
    releaseTheirs();

    clearPullRequestStateForEnvironment(ENV);

    expect(pullRequestListQuery.getSnapshot(pullRequestListQuery.keyOf(mine)).data).toBeNull();
    expect(
      pullRequestListQuery
        .getSnapshot(pullRequestListQuery.keyOf(theirs))
        .data?.map((e) => e.number),
    ).toEqual([2]);
  });
});

describe("repository people and labels", () => {
  it("are kept in the pull request cache: counted and cleared in Storage, dropped with the node", async () => {
    setSourceControl(ENV, {
      listIssueAssignees: async () => [{ login: "ada" }],
      listIssueLabels: async () => [{ name: "bug", color: "d73a4a" }],
    });
    const input = { environmentId: ENV, cwd: CWD } as const;
    const releasePeople = pullRequestRepositoryPeopleQuery.watch(input);
    const releaseLabels = pullRequestRepositoryLabelsQuery.watch(input);
    await flush();
    const peopleKey = pullRequestRepositoryPeopleQuery.keyOf(input);
    const labelsKey = pullRequestRepositoryLabelsQuery.keyOf(input);
    expect(pullRequestRepositoryPeopleQuery.getSnapshot(peopleKey).data).toEqual([
      { login: "ada" },
    ]);
    releasePeople();
    releaseLabels();
    expect(pullRequestCacheBytes(ENV)).toBeGreaterThan(0);

    clearPullRequestCache(ENV);
    expect(pullRequestRepositoryPeopleQuery.getSnapshot(peopleKey).data).toBeNull();
    expect(pullRequestCacheBytes(ENV)).toBe(0);

    const again = pullRequestRepositoryLabelsQuery.watch(input);
    await flush();
    again();
    clearPullRequestStateForEnvironment(ENV);
    expect(pullRequestRepositoryLabelsQuery.getSnapshot(labelsKey).data).toBeNull();
  });
});
