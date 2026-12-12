import { hostedHubStore } from "@ryco/client-runtime/authorization";
import { appAtomRegistry } from "@ryco/client-runtime/rpc";
import { classifyOverviewError } from "~/components/overview/overviewErrors.logic";
import { EnvironmentId, SourceControlProviderError } from "@ryco/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mode = vi.hoisted(() => ({ hosted: false }));
vi.mock("~/env", () => ({ isHostedHubMode: () => mode.hosted }));

const {
  listIssues,
  listChangeRequests,
  searchIssues,
  searchChangeRequests,
  listIssueLabels,
  listIssueAssignees,
  getIssue,
  getChangeRequestDetail,
  listWorkflowRuns,
  getWorkflowRunJobs,
  mergeChangeRequest,
} = vi.hoisted(() => ({
  listIssues: vi.fn(),
  listChangeRequests: vi.fn(),
  searchIssues: vi.fn(),
  searchChangeRequests: vi.fn(),
  listIssueLabels: vi.fn(),
  listIssueAssignees: vi.fn(),
  getIssue: vi.fn(),
  getChangeRequestDetail: vi.fn(),
  listWorkflowRuns: vi.fn(),
  getWorkflowRunJobs: vi.fn(),
  mergeChangeRequest: vi.fn(),
}));

vi.mock("~/environments/runtime", () => ({
  requireEnvironmentConnection: vi.fn(() => ({
    client: {
      sourceControl: {
        listIssues,
        listChangeRequests,
        searchIssues,
        searchChangeRequests,
        listIssueLabels,
        listIssueAssignees,
        getIssue,
        getChangeRequestDetail,
        listWorkflowRuns,
        getWorkflowRunJobs,
        mergeChangeRequest,
      },
    },
  })),
}));

import {
  changeRequestListBinding,
  changeRequestSearchBinding,
  changeRequestDetailBinding,
  fetchSourceControlChangeRequestDetail,
  fetchSourceControlIssueDetail,
  invalidateSourceControl,
  invalidateSourceControlIssueLists,
  invalidateSourceControlChangeRequestLists,
  issueListBinding,
  issueSearchBinding,
  resetSourceControlAtomsForTests,
  workflowRunJobsBinding,
  workflowRunsBinding,
  mergeSourceControlChangeRequest,
} from "./sourceControlAtoms";
import { latestSourceControlPause } from "../sourceControlPause";

const ENVIRONMENT_ID = EnvironmentId.make("environment-local");
const OTHER_ENVIRONMENT_ID = EnvironmentId.make("environment-other");
const CWD = "/tmp/workspace";
const OTHER_CWD = "/tmp/other";

function createDeferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function issue(number: number) {
  return {
    provider: "github",
    number,
    title: `Issue ${number}`,
    url: `https://example.test/issues/${number}`,
    state: "open",
  } as never;
}

function changeRequest(number: number) {
  return {
    provider: "github",
    number,
    title: `Pull request ${number}`,
    url: `https://example.test/pull/${number}`,
    state: "open",
  } as never;
}

beforeEach(() => {
  mode.hosted = false;
  hostedHubStore.setState(hostedHubStore.getInitialState(), true);
  vi.clearAllMocks();
  vi.useFakeTimers();
  resetSourceControlAtomsForTests();
});

afterEach(() => {
  mode.hosted = false;
  hostedHubStore.setState(hostedHubStore.getInitialState(), true);
  vi.useRealTimers();
  resetSourceControlAtomsForTests();
});

describe("sourceControlAtoms — issue list", () => {
  it("does not fetch when the environment or cwd is missing or disabled", () => {
    issueListBinding.watch({ environmentId: null, cwd: CWD, state: "open" });
    issueListBinding.watch({ environmentId: ENVIRONMENT_ID, cwd: null, state: "open" });
    issueListBinding.watch({
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      state: "open",
      enabled: false,
    });

    expect(listIssues).not.toHaveBeenCalled();
  });

  it("marks the first watch as loading and commits the resolved result", async () => {
    const deferred = createDeferred<unknown>();
    listIssues.mockReturnValueOnce(deferred.promise);

    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const release = issueListBinding.watch(input);
    await flush();

    expect(listIssues).toHaveBeenCalledWith({ cwd: CWD, state: "open", limit: 100 });
    expect(issueListBinding.snapshotFor(input)).toEqual({
      data: null,
      isLoading: true,
      isFetching: true,
      error: null,
    });

    const data = [issue(1)];
    deferred.resolve(data);
    await flush();

    expect(issueListBinding.snapshotFor(input)).toEqual({
      data,
      isLoading: false,
      isFetching: false,
      error: null,
    });

    release();
  });

  it("dedupes concurrent watchers of the same scope", async () => {
    listIssues.mockReturnValue(createDeferred<unknown>().promise);

    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const releaseA = issueListBinding.watch(input);
    const releaseB = issueListBinding.watch(input);
    await flush();

    expect(listIssues).toHaveBeenCalledTimes(1);
    releaseA();
    releaseB();
  });

  it("surfaces errors while keeping any previously committed data", async () => {
    const first = createDeferred<unknown>();
    listIssues.mockReturnValueOnce(first.promise);
    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const release = issueListBinding.watch(input);
    await flush();
    const firstData = [issue(1)];
    first.resolve(firstData);
    await flush();

    vi.advanceTimersByTime(61_000);
    const second = createDeferred<unknown>();
    listIssues.mockReturnValueOnce(second.promise);
    invalidateSourceControl({ cwd: CWD });
    await flush();
    second.reject(new Error("boom"));
    await flush();

    const state = issueListBinding.snapshotFor(input);
    expect(state.data).toBe(firstData);
    expect(state.error).toEqual(new Error("boom"));
    expect(state.isFetching).toBe(false);

    release();
  });
});

describe("sourceControlAtoms — superset lists", () => {
  it("serves every limit from one superset read, sliced per caller", async () => {
    const data = Array.from({ length: 60 }, (_, index) => changeRequest(index + 1));
    listChangeRequests.mockResolvedValue(data);
    const base = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };

    const releases = [
      changeRequestListBinding.watch({ ...base, limit: 20 }),
      changeRequestListBinding.watch({ ...base, limit: 50 }),
      changeRequestListBinding.watch({ ...base, limit: 100 }),
      changeRequestListBinding.watch(base),
    ];
    await flush();

    expect(listChangeRequests).toHaveBeenCalledTimes(1);
    expect(listChangeRequests).toHaveBeenCalledWith({ cwd: CWD, state: "open", limit: 100 });
    expect(changeRequestListBinding.targetKey({ ...base, limit: 20 })).toBe(
      changeRequestListBinding.targetKey({ ...base, limit: 100 }),
    );
    expect(changeRequestListBinding.snapshotFor({ ...base, limit: 20 }).data).toEqual(
      data.slice(0, 20),
    );
    expect(changeRequestListBinding.snapshotFor({ ...base, limit: 50 }).data).toEqual(
      data.slice(0, 50),
    );
    expect(changeRequestListBinding.snapshotFor(base).data).toBe(data);

    // A sliced view is a stable derived atom over the shared entry.
    const slicedAtom = changeRequestListBinding.atomFor({ ...base, limit: 20 });
    expect(changeRequestListBinding.atomFor({ ...base, limit: 20 })).toBe(slicedAtom);
    expect(appAtomRegistry.get(slicedAtom).data).toEqual(data.slice(0, 20));

    for (const release of releases) release();
  });

  it("keeps separate entries per state", async () => {
    listIssues.mockResolvedValue([]);
    const releases = [
      issueListBinding.watch({ environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open", limit: 20 }),
      issueListBinding.watch({ environmentId: ENVIRONMENT_ID, cwd: CWD, state: "closed" }),
    ];
    await flush();

    expect(listIssues).toHaveBeenCalledTimes(2);
    for (const release of releases) release();
  });

  it("keys change request lists by every option the read sends", async () => {
    listChangeRequests.mockResolvedValue([]);
    const base = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const releases = [
      changeRequestListBinding.watch({ ...base, limit: 20 }),
      changeRequestListBinding.watch({ ...base, involvement: "authored" }),
      changeRequestListBinding.watch({ ...base, involvement: "authored", limit: 10 }),
      changeRequestListBinding.watch({ ...base, view: "picker", limit: 50 }),
      changeRequestListBinding.watch({ ...base, view: "picker" }),
    ];
    await flush();

    // One superset read per involvement and per view: picker rows are lean, so
    // they never stand in for (or are served from) full rows.
    expect(listChangeRequests).toHaveBeenCalledTimes(3);
    expect(listChangeRequests.mock.calls.map(([request]) => request)).toEqual([
      { cwd: CWD, state: "open", limit: 100 },
      { cwd: CWD, state: "open", limit: 100, involvement: "authored" },
      { cwd: CWD, state: "open", limit: 100, view: "picker" },
    ]);
    expect(changeRequestListBinding.targetKey({ ...base, involvement: "authored" })).not.toBe(
      changeRequestListBinding.targetKey(base),
    );
    expect(changeRequestListBinding.targetKey({ ...base, view: "picker" })).not.toBe(
      changeRequestListBinding.targetKey(base),
    );
    for (const release of releases) release();
  });
});

describe("sourceControlAtoms — issue search gating", () => {
  it("keeps a late open reply out of the closed cache for the same query", async () => {
    const late = createDeferred<unknown>();
    searchIssues.mockReturnValueOnce(late.promise).mockResolvedValueOnce([issue(2)]);
    const open = { environmentId: ENVIRONMENT_ID, cwd: CWD, query: "bug", state: "open" as const };
    const closed = { ...open, state: "closed" as const };
    const releaseOpen = issueSearchBinding.watch(open);
    await flush();
    const releaseClosed = issueSearchBinding.watch(closed);
    await flush();
    expect(searchIssues).toHaveBeenCalledWith({ cwd: CWD, query: "bug", state: "closed" });
    late.resolve([issue(1)]);
    await flush();
    expect(issueSearchBinding.snapshotFor(closed).data).toEqual([issue(2)]);
    expect(issueSearchBinding.snapshotFor(open).data).toEqual([issue(1)]);
    releaseClosed();
    releaseOpen();
  });

  it("scopes refresh to the selected kind and keys pull request searches by state", async () => {
    searchIssues.mockResolvedValue([]);
    searchChangeRequests.mockResolvedValue([]);
    const filter = { environmentId: ENVIRONMENT_ID, cwd: CWD };
    const input = { ...filter, query: "bug", state: "open" as const };
    const releases = [
      issueSearchBinding.watch(input),
      changeRequestSearchBinding.watch(input),
      changeRequestSearchBinding.watch({ ...input, state: "merged" }),
    ];
    await flush();
    expect(searchChangeRequests).toHaveBeenCalledTimes(2);
    expect(searchChangeRequests).toHaveBeenCalledWith({ cwd: CWD, query: "bug", state: "merged" });
    invalidateSourceControlIssueLists(filter);
    await flush();
    expect(searchIssues).toHaveBeenCalledTimes(2);
    expect(searchChangeRequests).toHaveBeenCalledTimes(2);
    invalidateSourceControlChangeRequestLists(filter);
    await flush();
    expect(searchIssues).toHaveBeenCalledTimes(2);
    expect(searchChangeRequests).toHaveBeenCalledTimes(4);
    for (const release of releases) release();
  });

  it("only fetches when a non-empty query and enabled flag are present", async () => {
    issueSearchBinding.watch({ environmentId: ENVIRONMENT_ID, cwd: CWD, query: "" });
    issueSearchBinding.watch({
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      query: "bug",
      enabled: false,
    });
    await flush();
    expect(searchIssues).not.toHaveBeenCalled();

    searchIssues.mockReturnValueOnce(Promise.resolve([issue(5)]));
    const release = issueSearchBinding.watch({
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      query: "bug",
      enabled: true,
    });
    await flush();
    expect(searchIssues).toHaveBeenCalledWith({ cwd: CWD, query: "bug" });
    release();
  });
});

describe("sourceControlAtoms — change request list polling", () => {
  it("passes fetched data rather than query state into poll interval resolvers", async () => {
    const data = [changeRequest(1)];
    listChangeRequests.mockResolvedValue(data);
    const resolveIntervalMs = vi.fn((items: ReadonlyArray<unknown> | null) =>
      items?.some(() => false) ? 30_000 : false,
    );

    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const release = changeRequestListBinding.watch(input, resolveIntervalMs);
    await flush();

    expect(listChangeRequests).toHaveBeenCalledWith({ cwd: CWD, state: "open", limit: 100 });
    expect(resolveIntervalMs).toHaveBeenCalledWith(data);
    expect(changeRequestListBinding.snapshotFor(input).data).toBe(data);

    release();
  });

  it("waits for a rate-limit pause to end before polling again, and reports it", async () => {
    vi.setSystemTime(1_000_000_000_000);
    const retryAt = Date.now() + 10 * 60_000;
    listChangeRequests.mockRejectedValueOnce(
      new SourceControlProviderError({
        provider: "github",
        operation: "listChangeRequests",
        detail: "GitHub API rate limit exceeded.",
        reason: "rate-limited",
        retryAt,
      }),
    );
    listChangeRequests.mockResolvedValue([changeRequest(1)]);
    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    // Polls every 30 s until rows arrive.
    const release = changeRequestListBinding.watch(input, (data) =>
      data === null ? 30_000 : false,
    );
    await flush();

    expect(listChangeRequests).toHaveBeenCalledTimes(1);
    expect(latestSourceControlPause()).toEqual({ provider: "github", retryAt });
    // Backoff alone would have polled at 30 s, 90 s, 210 s and 450 s; poll
    // jitter never moves the read before the pause ends.
    await vi.advanceTimersByTimeAsync(10 * 60_000 - 1_000);
    expect(listChangeRequests).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(listChangeRequests).toHaveBeenCalledTimes(2);
    expect(changeRequestListBinding.snapshotFor(input).error).toBeNull();
    // The read answered again, so the sidebar's notice is gone.
    expect(latestSourceControlPause()).toBeNull();

    release();
  });

  it("never reads before a pause as long as the longest wait ends", async () => {
    vi.setSystemTime(1_000_000_000_000);
    listChangeRequests.mockRejectedValueOnce(
      new SourceControlProviderError({
        provider: "github",
        operation: "listChangeRequests",
        detail: "GitHub requests are paused after a rate limit.",
        reason: "rate-limited",
        retryAt: Date.now() + 15 * 60_000,
      }),
    );
    listChangeRequests.mockResolvedValue([changeRequest(1)]);
    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const release = changeRequestListBinding.watch(input, (data) =>
      data === null ? 30_000 : false,
    );
    await flush();

    // The 15-minute cap is stretched like any shorter wait: jitter cannot pull
    // the read before it.
    await vi.advanceTimersByTimeAsync(15 * 60_000 - 1);
    expect(listChangeRequests).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(3 * 60_000);
    expect(listChangeRequests).toHaveBeenCalledTimes(2);

    release();
  });

  it("reads a list nothing polls again when its pause ends, unless refresh is manual", async () => {
    vi.setSystemTime(1_000_000_000_000);
    const paused = () =>
      new SourceControlProviderError({
        provider: "forgejo",
        operation: "listChangeRequests",
        detail: "Forgejo requests are paused after a rate limit.",
        reason: "rate-limited",
        retryAt: Date.now() + 5 * 60_000,
      });
    listChangeRequests.mockRejectedValueOnce(paused()).mockRejectedValueOnce(paused());
    listChangeRequests.mockResolvedValue([changeRequest(1)]);
    // A settled list: no cadence of its own.
    const automatic = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const releaseAutomatic = changeRequestListBinding.watch(automatic, {
      resolveIntervalMs: () => false,
      allowsRetryAfterFailure: () => true,
    });
    const manual = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "closed" as const };
    const releaseManual = changeRequestListBinding.watch(manual, {
      resolveIntervalMs: () => false,
      allowsRetryAfterFailure: () => false,
    });
    await flush();
    expect(listChangeRequests).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(5 * 60_000 - 1_000);
    expect(listChangeRequests).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    // Only the automatic list read again, once, and its rows arrived.
    expect(listChangeRequests).toHaveBeenCalledTimes(3);
    expect(changeRequestListBinding.snapshotFor(automatic).data).toHaveLength(1);
    expect(changeRequestListBinding.snapshotFor(manual).error).not.toBeNull();
    // A success with no cadence schedules nothing more.
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(listChangeRequests).toHaveBeenCalledTimes(3);

    releaseAutomatic();
    releaseManual();
  });

  it("backs off while a pause's end has already passed instead of reading every second", async () => {
    vi.setSystemTime(1_000_000_000_000);
    // The server still holds a rate-limited answer whose end is behind it (or the browser's
    // clock runs ahead of the node's).
    listChangeRequests.mockImplementation(async () => {
      throw new SourceControlProviderError({
        provider: "github",
        operation: "listChangeRequests",
        detail: "GitHub requests are paused after a rate limit.",
        reason: "rate-limited",
        retryAt: Date.now() - 5_000,
      });
    });
    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const release = changeRequestListBinding.watch(input, {
      resolveIntervalMs: () => false,
      allowsRetryAfterFailure: () => true,
    });
    await flush();
    expect(listChangeRequests).toHaveBeenCalledTimes(1);

    // Waits of about 1, 2 and 4 s; every 1 s would have read ten times.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(listChangeRequests).toHaveBeenCalledTimes(4);

    release();
  });
});

describe("sourceControlAtoms — invalidation", () => {
  it("refetches mounted scopes for the matching cwd and leaves others untouched", async () => {
    listIssues.mockResolvedValue([issue(1)]);
    listChangeRequests.mockResolvedValue([]);

    const releaseTarget = issueListBinding.watch({
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      state: "open",
    });
    const releaseOther = issueListBinding.watch({
      environmentId: ENVIRONMENT_ID,
      cwd: OTHER_CWD,
      state: "open",
    });
    await flush();
    expect(listIssues).toHaveBeenCalledTimes(2);
    listIssues.mockClear();

    invalidateSourceControl({ cwd: CWD });
    await flush();

    expect(listIssues).toHaveBeenCalledTimes(1);
    expect(listIssues).toHaveBeenCalledWith({ cwd: CWD, state: "open", limit: 100 });

    releaseTarget();
    releaseOther();
  });

  it("replaces an in-flight read and ignores its stale completion", async () => {
    const stale = createDeferred<unknown>();
    const freshData = [issue(2)];
    listIssues.mockReturnValueOnce(stale.promise).mockResolvedValueOnce(freshData);
    const input = {
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      state: "open" as const,
    };

    const release = issueListBinding.watch(input);
    await flush();
    invalidateSourceControl({ environmentId: ENVIRONMENT_ID, cwd: CWD });
    await flush();

    expect(listIssues).toHaveBeenCalledTimes(2);
    expect(issueListBinding.snapshotFor(input).data).toBe(freshData);

    stale.resolve([issue(1)]);
    await flush();
    expect(issueListBinding.snapshotFor(input).data).toBe(freshData);
    release();
  });
});

describe("sourceControlAtoms — merge mutation", () => {
  it("calls the merge RPC and invalidates all source-control reads for the workspace", async () => {
    listChangeRequests.mockResolvedValue([changeRequest(42)]);
    getChangeRequestDetail.mockResolvedValue({ number: 42 } as never);
    mergeChangeRequest.mockResolvedValue({ outcome: "enqueued" });
    const listInput = { environmentId: ENVIRONMENT_ID, cwd: CWD, state: "open" as const };
    const release = changeRequestListBinding.watch(listInput);
    await flush();
    await fetchSourceControlChangeRequestDetail({
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      reference: "42",
    });
    listChangeRequests.mockClear();

    await expect(
      mergeSourceControlChangeRequest({
        environmentId: ENVIRONMENT_ID,
        cwd: CWD,
        reference: "42",
        mergeMethod: "squash",
      }),
    ).resolves.toEqual({ outcome: "enqueued" });
    await flush();

    expect(mergeChangeRequest).toHaveBeenCalledWith({
      cwd: CWD,
      reference: "42",
      mergeMethod: "squash",
    });
    expect(listChangeRequests).toHaveBeenCalledWith({ cwd: CWD, state: "open", limit: 100 });
    await fetchSourceControlChangeRequestDetail({
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      reference: "42",
    });
    expect(getChangeRequestDetail).toHaveBeenCalledTimes(2);
    release();
  });

  it("fails closed when the merge target is incomplete", async () => {
    await expect(
      mergeSourceControlChangeRequest({
        environmentId: ENVIRONMENT_ID,
        cwd: null,
        reference: "42",
        mergeMethod: "merge",
      }),
    ).rejects.toThrow("Pull request merging is unavailable.");
    expect(mergeChangeRequest).not.toHaveBeenCalled();
  });
});

describe("sourceControlAtoms — canonical workflow queries", () => {
  it("includes branch scope and joins duplicate workflow-run observers", async () => {
    const result = { provider: "github", runs: [], headSha: { _tag: "None" } };
    listWorkflowRuns.mockResolvedValue(result);
    const input = {
      environmentId: ENVIRONMENT_ID,
      cwd: CWD,
      branch: "main",
      limit: 20,
    };

    const releaseOverview = workflowRunsBinding.watch(input, () => false);
    const releaseExplorer = workflowRunsBinding.watch(input, () => false);
    await flush();

    expect(listWorkflowRuns).toHaveBeenCalledTimes(1);
    expect(listWorkflowRuns).toHaveBeenCalledWith({ cwd: CWD, branch: "main", limit: 20 });
    expect(workflowRunsBinding.snapshotFor(input).data).toBe(result);
    releaseOverview();
    releaseExplorer();
  });

  it("joins duplicate per-run job observers", async () => {
    const result = { provider: "github", runId: "run-1", jobs: [] };
    getWorkflowRunJobs.mockResolvedValue(result);
    const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, runId: "run-1" };

    const releaseOverview = workflowRunJobsBinding.watch(input, () => 30_000);
    const releaseExplorer = workflowRunJobsBinding.watch(input, () => 60_000);
    await flush();

    expect(getWorkflowRunJobs).toHaveBeenCalledTimes(1);
    expect(getWorkflowRunJobs).toHaveBeenCalledWith({ cwd: CWD, runId: "run-1" });
    releaseOverview();
    releaseExplorer();
  });
});

describe("sourceControlAtoms — detail fetches", () => {
  it("caches issue detail within the stale window and dedupes in-flight requests", async () => {
    const deferred = createDeferred<unknown>();
    getIssue.mockReturnValueOnce(deferred.promise);

    const params = { environmentId: ENVIRONMENT_ID, cwd: CWD, reference: "42" };
    const first = fetchSourceControlIssueDetail(params);
    const second = fetchSourceControlIssueDetail(params);
    expect(getIssue).toHaveBeenCalledTimes(1);

    const detail = { id: "42" } as never;
    deferred.resolve(detail);
    await expect(first).resolves.toBe(detail);
    await expect(second).resolves.toBe(detail);

    await expect(fetchSourceControlIssueDetail(params)).resolves.toBe(detail);
    expect(getIssue).toHaveBeenCalledTimes(1);
  });

  it("re-fetches issue detail after invalidation clears the cache", async () => {
    getIssue
      .mockResolvedValueOnce({ id: "a" } as never)
      .mockResolvedValueOnce({ id: "b" } as never);
    const params = { environmentId: ENVIRONMENT_ID, cwd: CWD, reference: "42" };

    await fetchSourceControlIssueDetail(params);
    expect(getIssue).toHaveBeenCalledTimes(1);

    invalidateSourceControl({ environmentId: ENVIRONMENT_ID, cwd: CWD });

    await fetchSourceControlIssueDetail(params);
    expect(getIssue).toHaveBeenCalledTimes(2);
  });

  it("rejects detail lookups for incomplete targets", async () => {
    await expect(
      fetchSourceControlChangeRequestDetail({ environmentId: null, cwd: CWD, reference: "1" }),
    ).rejects.toThrow("Change request detail is unavailable.");
    expect(getChangeRequestDetail).not.toHaveBeenCalled();
  });

  it("scopes detail invalidation by environment", async () => {
    getIssue.mockResolvedValue({ id: "x" } as never);
    const params = { environmentId: ENVIRONMENT_ID, cwd: CWD, reference: "7" };
    await fetchSourceControlIssueDetail(params);
    expect(getIssue).toHaveBeenCalledTimes(1);

    // Invalidating a different environment must not drop this entry.
    invalidateSourceControl({ environmentId: OTHER_ENVIRONMENT_ID });
    await fetchSourceControlIssueDetail(params);
    expect(getIssue).toHaveBeenCalledTimes(1);
  });
});

describe("source-control reads in hosted previews", () => {
  const input = { environmentId: ENVIRONMENT_ID, cwd: CWD, reference: "1" };
  function live(environmentId = ENVIRONMENT_ID, generation = 1) {
    hostedHubStore.setState({
      account: { id: "account-a" } as never,
      session: { id: "session-a" } as never,
      nodes: [
        {
          id: String(environmentId),
          environmentId,
          effectiveRole: "operator",
          revokedAt: null,
          presence: { online: true, lastHeartbeatAt: 1 },
        },
      ] as never,
      accountStatus: "authenticated",
      directoryStatus: "ready",
      browserStatus: "current",
      transportStatus: "online",
      sessionStatus: "ready",
      selectionStatus: "online",
      effectiveRole: "operator",
      generation,
      selectedNode: {
        id: String(environmentId),
        environmentId,
        presence: { online: true, lastHeartbeatAt: 1 },
      } as never,
    });
  }

  it("does not fetch an offline preview through another live node and resumes when its live read authority is ready", async () => {
    mode.hosted = true;
    live(OTHER_ENVIRONMENT_ID);
    getChangeRequestDetail.mockResolvedValue(changeRequest(1));
    const release = changeRequestDetailBinding.watch(input, () => 1_000);
    try {
      changeRequestDetailBinding.refresh(input);
      invalidateSourceControl({ environmentId: ENVIRONMENT_ID });
      await vi.advanceTimersByTimeAsync(30_000);
      expect(getChangeRequestDetail).not.toHaveBeenCalled();
      expect(changeRequestDetailBinding.snapshotFor(input)).toMatchObject({
        error: null,
        isFetching: false,
      });
      live(ENVIRONMENT_ID, 2);
      await flush();
      expect(getChangeRequestDetail).toHaveBeenCalledOnce();
      expect(changeRequestDetailBinding.snapshotFor(input).data).toEqual(changeRequest(1));
    } finally {
      release();
    }
  });

  it("fences a disconnected PR failure and a stale success across reconnect, keeping the overview error path quiet", async () => {
    mode.hosted = true;
    live();
    const old = createDeferred<unknown>();
    const recovery = createDeferred<unknown>();
    getChangeRequestDetail.mockReturnValueOnce(old.promise).mockReturnValueOnce(recovery.promise);
    const release = changeRequestDetailBinding.watch(input, () => 1_000);
    try {
      hostedHubStore.setState({ transportStatus: "reconnecting", sessionStatus: "stale" });
      old.reject(new Error("Connection closed"));
      await flush();
      expect(classifyOverviewError(changeRequestDetailBinding.snapshotFor(input).error)).toBeNull();
      await vi.advanceTimersByTimeAsync(30_000);
      expect(getChangeRequestDetail).toHaveBeenCalledOnce();
      live(ENVIRONMENT_ID, 2);
      await flush();
      expect(getChangeRequestDetail).toHaveBeenCalledTimes(2);
      hostedHubStore.setState({ transportStatus: "reconnecting", sessionStatus: "stale" });
      getChangeRequestDetail.mockResolvedValue(changeRequest(3));
      live(ENVIRONMENT_ID, 3);
      await flush();
      recovery.resolve(changeRequest(2));
      await flush();
      expect(changeRequestDetailBinding.snapshotFor(input).data).toEqual(changeRequest(3));
      expect(classifyOverviewError(changeRequestDetailBinding.snapshotFor(input).error)).toBeNull();
    } finally {
      release();
    }
  });

  it("still publishes genuine PR errors on the current live connection", async () => {
    mode.hosted = true;
    live();
    getChangeRequestDetail.mockRejectedValue(new Error("unexpected provider failure"));
    const release = changeRequestDetailBinding.watch(input);
    await flush();
    expect(
      classifyOverviewError(changeRequestDetailBinding.snapshotFor(input).error)?.message,
    ).toBe("Couldn't load pull request details. Try refreshing.");
    release();
  });

  it("preserves the existing source-control role policy without issuing denied background reads", async () => {
    mode.hosted = true;
    live();
    hostedHubStore.setState({ effectiveRole: "viewer" });
    const release = changeRequestDetailBinding.watch(input);
    await flush();
    expect(getChangeRequestDetail).not.toHaveBeenCalled();
    expect(changeRequestDetailBinding.snapshotFor(input).error).toBeNull();
    release();
  });

  it.each(["role", "account", "session", "space", "sign-out", "revoked", "authorization-removed"])(
    "clears retained operator data when %s authority changes while already paused",
    async (change) => {
      mode.hosted = true;
      live();
      getChangeRequestDetail.mockResolvedValue(changeRequest(1));
      getIssue.mockResolvedValue({ id: "old" });
      const issueInput = { environmentId: ENVIRONMENT_ID, cwd: CWD, reference: "1" };
      const release = changeRequestDetailBinding.watch(input);
      await flush();
      await fetchSourceControlIssueDetail(issueInput);
      hostedHubStore.setState({ transportStatus: "reconnecting", sessionStatus: "stale" });
      expect(changeRequestDetailBinding.snapshotFor(input).data).toEqual(changeRequest(1));
      await fetchSourceControlIssueDetail(issueInput);
      expect(getIssue).toHaveBeenCalledOnce();
      if (change === "role") hostedHubStore.setState({ effectiveRole: "viewer" });
      else if (change === "account")
        hostedHubStore.setState({ account: { id: "account-b" } as never });
      else if (change === "space")
        hostedHubStore.setState({
          session: { id: "session-a", activeSpaceId: "space-b" } as never,
        });
      else if (change === "session")
        hostedHubStore.setState({ session: { id: "session-b" } as never });
      else if (change === "revoked" || change === "authorization-removed")
        hostedHubStore.setState({ selectionStatus: change, effectiveRole: null });
      else hostedHubStore.setState({ accountStatus: "signing-out" });
      expect(changeRequestDetailBinding.snapshotFor(input)).toMatchObject({
        data: null,
        error: null,
        isFetching: false,
      });
      live(ENVIRONMENT_ID, 2);
      await flush();
      await fetchSourceControlIssueDetail(issueInput);
      expect(getIssue).toHaveBeenCalledTimes(2);
      release();
    },
  );

  it("rejects imperative results from a revoked authority even after permission is restored", async () => {
    mode.hosted = true;
    live();
    const old = createDeferred<unknown>();
    getIssue.mockReturnValueOnce(old.promise).mockResolvedValue({ id: "new" });
    const issueInput = { environmentId: ENVIRONMENT_ID, cwd: CWD, reference: "1" };
    const pending = fetchSourceControlIssueDetail(issueInput);
    const rejected = expect(pending).rejects.toMatchObject({ name: "AbortError" });
    invalidateSourceControl({ environmentId: ENVIRONMENT_ID });
    hostedHubStore.setState({ account: { id: "account-b" } as never });
    live(ENVIRONMENT_ID, 2);
    old.resolve({ id: "old" });
    await rejected;
    expect(await fetchSourceControlIssueDetail(issueInput)).toEqual({ id: "new" });
  });

  it("allows reads after uncertain delivery was reconciled without allowing mutations", async () => {
    mode.hosted = true;
    live();
    hostedHubStore.setState({
      sessionStatus: "delivery-unknown",
      sessionRecoveredAfterUnknown: true,
    });
    getChangeRequestDetail.mockResolvedValue(changeRequest(1));
    const release = changeRequestDetailBinding.watch(input);
    await flush();
    expect(getChangeRequestDetail).toHaveBeenCalledOnce();
    release();
  });
});
