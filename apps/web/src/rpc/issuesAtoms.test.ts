import { EnvironmentId, ProjectId } from "@ryco/contracts";
import { afterEach, expect, it, vi } from "vite-plus/test";

const { list, get, getConnection, addComment, active } = vi.hoisted(() => {
  const list = vi.fn(async () => ({ issues: [], sources: [] }));
  const get = vi.fn(async () => ({ title: "initial" }));
  const getConnection = vi.fn(async () => ({}));
  const addComment = vi.fn();
  const active = {
    allowed: true,
    client: { issues: { list, get, addComment }, linear: { getConnection } },
  };
  return { list, get, getConnection, addComment, active };
});
vi.mock("~/environments/runtime", () => ({
  requireEnvironmentConnection: () => active,
  readEnvironmentConnection: () => active,
}));
vi.mock("~/hostedHub/capabilities", () => ({
  readHostedRpcCapability: () => ({ allowed: active.allowed }),
}));

import {
  addTrackerComment,
  invalidateIssues,
  issueDetailQuery,
  issueListQuery,
  linearConnectionQuery,
  refreshChangedIssue,
  resetIssuesAtomsForTests,
} from "./issuesAtoms";

const environmentId = EnvironmentId.make("node-a");
const projectId = ProjectId.make("project-a");
const otherProject = ProjectId.make("project-b");
const issue = { environmentId, projectId, ref: { tracker: "jira", key: "APP-3" } } as const;
const request = {
  environmentId,
  projectId,
  trackers: ["jira"],
  query: "",
  state: "all",
  configuredOnly: true,
} as const;
const detail = { ...issue.ref, title: "updated" };
const key = issueDetailQuery.keyOf(issue);

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { resolve, promise };
}

afterEach(() => {
  resetIssuesAtomsForTests();
  active.allowed = true;
  vi.clearAllMocks();
});

it("uses the returned detail, supersedes an older read, and only refreshes matching lists", async () => {
  const delayed = deferred<{ title: string }>();
  get.mockReturnValueOnce(delayed.promise);
  issueDetailQuery.watch(issue);
  issueDetailQuery.watch({ ...issue, ref: { ...issue.ref, key: "APP-4" } });
  issueListQuery.watch(request);
  issueListQuery.watch({ ...request, projectId: otherProject });
  issueListQuery.watch({ ...request, trackers: ["github"] });
  issueListQuery.watch({ ...request, trackers: ["linear"] });
  linearConnectionQuery.watch({ environmentId });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(4));
  list.mockClear();
  addComment.mockResolvedValueOnce(detail);
  await addTrackerComment(issue, "done");
  delayed.resolve({ title: "stale" });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(1));
  expect(list).toHaveBeenCalledWith({
    projectId,
    trackers: ["jira"],
    state: "all",
    configuredOnly: true,
  });
  expect(issueDetailQuery.getSnapshot(key).data).toEqual(detail);
  expect(get).toHaveBeenCalledTimes(2);
  expect(getConnection).toHaveBeenCalledTimes(1);
});

it("reconciles an older comment completion with the server and never publishes it", async () => {
  issueDetailQuery.watch(issue);
  await vi.waitFor(() => expect(issueDetailQuery.getSnapshot(key).data?.title).toBe("initial"));
  const old = deferred<unknown>();
  addComment.mockReturnValueOnce(old.promise).mockResolvedValueOnce(detail);
  const started = addTrackerComment(issue, "first");
  await addTrackerComment(issue, "second");
  expect(issueDetailQuery.getSnapshot(key).data?.title).toBe("updated");
  get.mockResolvedValueOnce({ title: "reconciled" });
  old.resolve({ ...detail, title: "superseded" });
  await started;
  expect(issueDetailQuery.getSnapshot(key).data?.title).not.toBe("superseded");
  await vi.waitFor(() => expect(issueDetailQuery.getSnapshot(key).data?.title).toBe("reconciled"));
});

it("updates node-wide Linear lists but leaves its connection and other machines alone", async () => {
  issueListQuery.watch({ ...request, trackers: ["linear"] });
  issueListQuery.watch({ ...request, trackers: ["linear"], projectId: otherProject });
  issueListQuery.watch({
    ...request,
    trackers: ["linear"],
    environmentId: EnvironmentId.make("other"),
  });
  issueListQuery.watch({ ...request, trackers: ["github"] });
  linearConnectionQuery.watch({ environmentId });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(4));
  list.mockClear();
  const ref = { tracker: "linear", key: "APP-3" } as const;
  addComment.mockResolvedValueOnce(ref);
  await addTrackerComment({ ...issue, ref }, "review");
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(2));
  expect(getConnection).toHaveBeenCalledTimes(1);
  invalidateIssues({ environmentId, tracker: "linear" });
  await vi.waitFor(() => expect(list).toHaveBeenCalledTimes(4));
  expect(getConnection).toHaveBeenCalledTimes(2);
});

it.each(["replaced client", "revoked access"])(
  "discards a comment reply after %s",
  async (cause) => {
    issueDetailQuery.watch(issue);
    issueListQuery.watch(request);
    await vi.waitFor(() => expect(issueDetailQuery.getSnapshot(key).data?.title).toBe("initial"));
    const pending = deferred<unknown>();
    addComment.mockReturnValueOnce(pending.promise);
    const started = addTrackerComment(issue, "review");
    if (cause === "replaced client") {
      active.client = { ...active.client, issues: { ...active.client.issues } };
    } else {
      active.allowed = false;
    }
    pending.resolve(detail);
    expect(await started).toBeNull();
    expect(issueDetailQuery.getSnapshot(key).data?.title).toBe("initial");
    expect(list).toHaveBeenCalledTimes(1);
  },
);

it("isolates repository reads and replies after the same project moves to another checkout", async () => {
  const ref = { tracker: "github", key: "9" } as const;
  const previous = { ...issue, ref, cwd: "/old" };
  const current = { ...previous, cwd: "/new" };
  const repoList = { ...request, trackers: ["github"] } as const;
  const oldList = { ...repoList, cwd: previous.cwd };
  const newList = { ...repoList, cwd: current.cwd };
  issueDetailQuery.watch(previous);
  issueListQuery.watch(oldList);
  const pending = deferred<unknown>();
  addComment.mockReturnValueOnce(pending.promise);
  const started = addTrackerComment(previous, "review");
  issueDetailQuery.watch(current);
  issueListQuery.watch(newList);
  const currentKey = issueDetailQuery.keyOf(current);
  await vi.waitFor(() =>
    expect(issueDetailQuery.getSnapshot(currentKey).data?.title).toBe("initial"),
  );
  expect(get).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(2);
  pending.resolve({ ...ref, title: "old checkout" });
  await started;
  expect(issueDetailQuery.getSnapshot(currentKey).data?.title).toBe("initial");
  expect(issueDetailQuery.getSnapshot(issueDetailQuery.keyOf(previous)).data?.title).toBe(
    "old checkout",
  );
  expect(get).toHaveBeenCalledTimes(2);
  expect(list).toHaveBeenCalledTimes(3);
  refreshChangedIssue(environmentId, current, ref);
  expect(get).toHaveBeenCalledTimes(3);
  expect(list).toHaveBeenCalledTimes(4);
  // A caller without checkout context must still invalidate the project's reads.
  refreshChangedIssue(environmentId, { projectId }, ref);
  expect(get).toHaveBeenCalledTimes(5);
  expect(list).toHaveBeenCalledTimes(6);
});

it("keeps Jira and Linear reads shared across checkout changes", () => {
  for (const tracker of ["jira", "linear"] as const) {
    const ref = { ...issue.ref, tracker };
    const detailKey = (cwd: string) => issueDetailQuery.keyOf({ ...issue, ref, cwd });
    const listKey = (cwd: string) => issueListQuery.keyOf({ ...request, trackers: [tracker], cwd });
    expect(detailKey("/old")).toBe(detailKey("/new"));
    expect(listKey("/old")).toBe(listKey("/new"));
  }
});
