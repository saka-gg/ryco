import type { ChangeRequest } from "@ryco/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

import { NOW, project, startMachinesHost, STUDIO, thread } from "../../test/support/chatsHost.ts";
import { eventually } from "../../test/support/eventually.ts";
import { newTaskFeature } from "./newTask/feature.ts";
import type { newTaskContract } from "./newTask/contract.ts";
import { pullRequestsContract } from "./pullRequests/contract.ts";
import { pullRequestsFeature } from "./pullRequests/feature.ts";
import type { reviewContract } from "./review/contract.ts";
import { reviewFeature } from "./review/feature.ts";
import type { searchContract } from "./search/contract.ts";
import { searchFeature } from "./search/feature.ts";

const PATCH = `diff --git a/src/a.ts b/src/a.ts
index 1111111..2222222 100644
--- a/src/a.ts
+++ b/src/a.ts
@@ -1 +1 @@
-four
+4
`;
const entry = (number: number): ChangeRequest => ({
  provider: "github",
  number,
  title: `Change ${number}`,
  url: `https://git.example/acme/app/pull/${number}`,
  baseRefName: "main",
  headRefName: `feature-${number}`,
  state: "open",
  updatedAt: Option.some(DateTime.makeUnsafe(NOW - number * 60_000)),
  author: "alice",
});
const STATUS = {
  sourceControlProvider: { kind: "github", name: "GitHub", baseUrl: "https://github.com" },
  isRepo: true,
  hasPrimaryRemote: true,
  isDefaultRef: true,
  refName: "main",
  hasWorkingTreeChanges: true,
  workingTree: {
    files: [{ path: "src/a.ts", insertions: 1, deletions: 1 }],
    insertions: 1,
    deletions: 1,
  },
  hasUpstream: true,
  aheadCount: 0,
  behindCount: 0,
  pr: null,
};
const APP = project("app", "app", {
  repositoryIdentity: {
    canonicalKey: "git.example/acme/app",
    locator: { source: "git-remote", remoteName: "origin", remoteUrl: "https://git.example/app" },
    provider: "github",
    owner: "acme",
    name: "app",
  },
});

const start = (
  of: Partial<Pick<Awaited<ReturnType<typeof startMachinesHost>>, "storage" | "clientCache">> = {},
) =>
  startMachinesHost(pullRequestsContract, pullRequestsFeature, {
    ...of,
    start: (core) => core.pullRequests.start(),
    others: (core) => [reviewFeature(core), newTaskFeature(core), searchFeature(core)],
    api: {
      sourceControl: { listChangeRequests: async () => [entry(7), entry(8)] },
      vcs: {
        refreshStatus: async () => structuredClone(STATUS),
        onStatus: (_input: unknown, listener: (status: unknown) => void) => {
          listener(structuredClone(STATUS));
          return () => undefined;
        },
        readLocalChanges: async () => ({
          worktreePath: "/work/app",
          headOid: null,
          branch: "main",
          indexIdentity: "index",
          revision: "a".repeat(64),
          staged: { patch: "", files: [] },
          unstaged: { patch: PATCH, files: [] },
        }),
      },
    },
  });

/** A phone that showed these screens once, started again while its machine is away. */
let host: Awaited<ReturnType<typeof start>>;
const openPullRequests = () =>
  host.open("list", { viewId: "list", environmentId: null, projectId: null });
const openChanges = () =>
  host.openTopic<(typeof reviewContract)["topics"]["changes"]>("review.changes", {
    environmentId: STUDIO,
    projectId: "app",
    worktreeId: null,
    threadId: null,
    scope: "unstaged",
  });
const references = (topic: ReturnType<typeof openPullRequests>) =>
  topic
    .read()
    .lists.rows.flatMap(({ content }) =>
      content.kind === "pull-request" ? [content.reference] : [],
    );

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  host = await start();
  await host.launched();
  await host.pairMachine(STUDIO, "Studio");
  host.sync([thread("alone", { projectId: "app", title: "Fix the list" })], { projects: [APP] });
  await host.run("selectSegment", { segment: "all" });
  const [pulls, changes] = [openPullRequests(), openChanges()];
  await eventually(() => expect(references(pulls)).toEqual(expect.arrayContaining(["#7", "#8"])));
  await eventually(() => expect(pulls.read().state.segments).toHaveLength(3));
  await eventually(() => expect(changes.read().lists.files).toHaveLength(1));
  host.leaveFront();
  await eventually(async () => {
    expect(
      await host.clientCache.getAllAsync("SELECT thread_id FROM environment_threads", []),
    ).toHaveLength(1);
    expect(
      (await host.clientCache.getAllAsync("SELECT * FROM saved_queries", [])).length,
    ).toBeGreaterThan(3);
  });
  const { storage, clientCache } = host;
  host.dispose();
  vi.restoreAllMocks();
  host = await start({ storage, clientCache });
  await host.launched();
  host.setConnected(STUDIO, false);
});
afterEach(() => {
  host.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("opens the pull requests with the list last read", async () => {
  const topic = openPullRequests();
  await eventually(() => expect(references(topic)).toEqual(expect.arrayContaining(["#7", "#8"])));
  expect(topic.read().state).toMatchObject({
    empty: null,
    notice: { text: expect.stringContaining("Studio is offline."), action: null },
  });
  // Which lists the host can serve is known from last time as well.
  await eventually(() => expect(topic.read().state.segments).toHaveLength(3));
});

it("opens a workspace's changes with what was last read", async () => {
  const topic = openChanges();
  await eventually(() => expect(topic.read().lists.files).toHaveLength(1));
  expect(topic.read().state).toMatchObject({
    empty: null,
    notice: expect.stringMatching(/^Studio is offline\./u),
  });
});

it("finds the saved chats", async () => {
  const topic = host.openTopic<(typeof searchContract)["topics"]["screen"]>("search.screen", {});
  await host.runCommand("search.ask", {
    text: "Fix the",
    filter: "everything",
    repositories: "selected",
  });
  await eventually(() =>
    expect(JSON.stringify(topic.read().state.sections)).toContain("Fix the list"),
  );
  expect(topic.read().state.empty).toBeNull();
});

it("offers the saved projects for a new task", async () => {
  const topic = host.openTopic<(typeof newTaskContract)["topics"]["form"]>("newTask.form", {
    formId: "form",
    environmentId: null,
    projectId: null,
    worktreeId: null,
    editLaunchKey: null,
    chat: false,
    localTaskId: null,
    prompt: null,
    repo: null,
    pr: null,
    provider: null,
    model: null,
    sourcePullRequest: null,
    sourceTitle: null,
  });
  await eventually(() => expect(JSON.stringify(topic.read())).toContain("app"));
  expect(topic.read().state).toMatchObject({ machine: { id: STUDIO, tone: "offline" } });
  expect(topic.read().lists.projects).toMatchObject([{ title: "app", selected: true }]);
});
