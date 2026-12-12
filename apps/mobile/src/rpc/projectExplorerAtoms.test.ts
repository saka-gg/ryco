import type { EnvironmentId, ProjectId } from "@ryco/contracts";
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
  clearProjectExplorerStateForEnvironment,
  clearProjectExplorerCache,
  projectExplorerCacheBytes,
  workItemDetailQuery,
  issueListQuery,
  issueDetailQuery,
  issueSearchQuery,
  workItemSearchQuery,
  jiraProjectLinkQuery,
  refreshProjectExplorerReads,
  resetProjectExplorerAtomsForTests,
  workflowRunsQuery,
} from "./projectExplorerAtoms";
import { PullRequestNodeOfflineError } from "./pullRequestAtoms";

const ENV = "env-a" as EnvironmentId;
const CWD = "/work/app";
const PROJECT = "project-1" as ProjectId;

function flush(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

beforeEach(() => {
  mocks.clients.clear();
  mocks.sessions.clear();
  mocks.sessions.set(ENV, {});
  resetProjectExplorerAtomsForTests();
});

describe("project explorer reads", () => {
  it("reads a checkout's issues with the list's state and limit", async () => {
    const listIssues = vi.fn(async () => []);
    mocks.clients.set(ENV, { sourceControl: { listIssues } });
    const input = { environmentId: ENV, cwd: CWD, state: "open" as const, limit: 100 };
    const release = issueListQuery.watch(input);
    await flush();
    expect(listIssues).toHaveBeenCalledWith({ cwd: CWD, state: "open", limit: 100 });
    release();
  });

  it("separates issue and Jira search states and sends them to the host", async () => {
    const searchIssues = vi.fn(async () => []);
    const search = vi.fn(async () => []);
    mocks.clients.set(ENV, { sourceControl: { searchIssues }, workItems: { search } });
    const base = { environmentId: ENV, query: "login", limit: 50 };
    const releases = [
      issueSearchQuery.watch({ ...base, cwd: CWD, state: "open" }),
      issueSearchQuery.watch({ ...base, cwd: CWD, state: "closed" }),
      workItemSearchQuery.watch({ ...base, projectId: PROJECT, state: "in_progress" }),
      workItemSearchQuery.watch({ ...base, projectId: PROJECT, state: "done" }),
    ];
    await flush();
    expect(searchIssues).toHaveBeenCalledTimes(2);
    expect(searchIssues).toHaveBeenCalledWith({
      cwd: CWD,
      query: "login",
      state: "closed",
      limit: 50,
    });
    expect(search).toHaveBeenCalledTimes(2);
    expect(search).toHaveBeenCalledWith({
      projectId: PROJECT,
      query: "login",
      state: "done",
      limit: 50,
    });
    for (const release of releases) release();
  });

  it("does not read before the checkout is known", async () => {
    const listIssues = vi.fn(async () => []);
    mocks.clients.set(ENV, { sourceControl: { listIssues } });
    const release = issueListQuery.watch({
      environmentId: ENV,
      cwd: null,
      state: "open",
      limit: 1,
    });
    await flush();
    expect(listIssues).not.toHaveBeenCalled();
    release();
  });

  it("fails as offline without a live client", async () => {
    const input = { environmentId: ENV, cwd: CWD, limit: 20 };
    const release = workflowRunsQuery.watch(input);
    const result = await workflowRunsQuery.refreshAsync(workflowRunsQuery.keyOf(input));
    expect(result.data).toBeNull();
    expect(result.error).toBeInstanceOf(PullRequestNodeOfflineError);
    release();
  });

  it("tells an unlinked project from one not read yet", async () => {
    mocks.clients.set(ENV, { atlassian: { getProjectLink: vi.fn(async () => null) } });
    const input = { environmentId: ENV, projectId: PROJECT };
    const key = jiraProjectLinkQuery.keyOf(input) as string;
    const release = jiraProjectLinkQuery.watch(input);
    await flush();
    const next = await jiraProjectLinkQuery.refreshAsync(key);
    expect(next.data).toEqual({ link: null });
    release();
  });

  it("reads a family again after a change, and forgets a node on teardown", async () => {
    const listIssues = vi.fn(async () => []);
    mocks.clients.set(ENV, { sourceControl: { listIssues } });
    const input = { environmentId: ENV, cwd: CWD, state: "open" as const, limit: 100 };
    const release = issueListQuery.watch(input);
    await flush();
    refreshProjectExplorerReads({ environmentId: ENV, scope: CWD, family: "runs" });
    await flush();
    expect(listIssues).toHaveBeenCalledTimes(1);
    refreshProjectExplorerReads({ environmentId: ENV, scope: CWD, family: "issues" });
    await flush();
    expect(listIssues).toHaveBeenCalledTimes(2);
    release();
    clearProjectExplorerStateForEnvironment(ENV);
  });

  it("binds task sources to the current session without changing list or workflow coverage", async () => {
    const getIssue = vi.fn(async () => ({ number: 7, title: "Inbox issue" }));
    const get = vi.fn(async () => ({ key: "APP-7", title: "Jira issue" }));
    mocks.clients.set(ENV, { sourceControl: { getIssue }, workItems: { get } });
    const repository = { environmentId: ENV, cwd: CWD, number: 7 };
    const jira = { environmentId: ENV, projectId: PROJECT, key: "APP-7" };
    const readRepository = () => issueDetailQuery.getSnapshot(issueDetailQuery.keyOf(repository));
    const readJira = () => workItemDetailQuery.getSnapshot(workItemDetailQuery.keyOf(jira));
    const stopRepo = issueDetailQuery.watch(repository);
    const stopJira = workItemDetailQuery.watch(jira);
    await flush();
    expect(readRepository().liveSession).toBe(mocks.sessions.get(ENV));
    expect(readJira().liveSession).toBe(mocks.sessions.get(ENV));
    expect(issueListQuery.sessionBound).toBe(false);
    expect(workflowRunsQuery.sessionBound).toBe(false);
    expect(projectExplorerCacheBytes(ENV)).toBe(0);
    refreshProjectExplorerReads({
      environmentId: ENV,
      scope: PROJECT,
      family: "work-items",
      changedKey: "APP-7",
    });
    await flush();
    expect(get).toHaveBeenCalledTimes(2);
    expect(getIssue).toHaveBeenCalledOnce();
    stopRepo();
    stopJira();
    expect(projectExplorerCacheBytes(ENV)).toBeGreaterThan(0);
    mocks.sessions.set(ENV, {});
    const release = issueDetailQuery.watch(repository);
    await flush();
    expect(getIssue).toHaveBeenCalledTimes(2);
    expect(readRepository().liveSession).toBe(mocks.sessions.get(ENV));
    clearProjectExplorerCache(ENV);
    expect(readJira().data).toBeNull();
    expect(readRepository().data).toEqual({ number: 7, title: "Inbox issue" });
    clearProjectExplorerStateForEnvironment(ENV);
    expect(readRepository().data).toBeNull();
    release();
  });

  it("discards a detail from a replaced shell even when the RPC client survived", async () => {
    let finish!: (value: object) => void;
    const getIssue = vi.fn(
      () =>
        new Promise<object>((resolve) => {
          finish = resolve;
        }),
    );
    mocks.clients.set(ENV, { sourceControl: { getIssue } });
    const input = { environmentId: ENV, cwd: CWD, number: 11 };
    const stop = issueDetailQuery.watch(input);
    await flush();
    mocks.sessions.set(ENV, {});
    finish({ number: 11, title: "Old detail" });
    await flush();
    const read = issueDetailQuery.getSnapshot(issueDetailQuery.keyOf(input));
    expect(read.data).toBeNull();
    expect(read.liveSession).toBeUndefined();
    expect(read.error?.message).toContain("connection changed");
    stop();
  });

  it("only refreshes the changed detail and lists for its checkout on a remote hint", async () => {
    const listIssues = vi.fn(async () => []);
    const getIssue = vi.fn(async () => ({}));
    mocks.clients.set(ENV, { sourceControl: { listIssues, getIssue } });
    const input = { environmentId: ENV, cwd: CWD, state: "open" as const, limit: 100 };
    const cleanup = [
      issueListQuery.watch(input),
      issueListQuery.watch({ ...input, cwd: "/other" }),
      issueDetailQuery.watch({ ...input, number: 4 }),
      issueDetailQuery.watch({ ...input, number: 5 }),
    ];
    await flush();
    getIssue.mockClear();
    listIssues.mockClear();
    refreshProjectExplorerReads({
      environmentId: ENV,
      scope: CWD,
      family: "issues",
      changedKey: "4",
    });
    await flush();
    expect(listIssues).toHaveBeenCalledTimes(1);
    expect(getIssue).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ reference: "4", cwd: CWD }),
    );
    for (const release of cleanup) release();
  });

  it("names the offline error as the screens recognise it", () => {
    expect(new PullRequestNodeOfflineError().name).toBe("PullRequestNodeOfflineError");
  });
});
