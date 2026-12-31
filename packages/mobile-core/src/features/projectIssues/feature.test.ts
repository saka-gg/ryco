import { i18n, resolveLocaleSelection } from "@ryco/client-runtime/i18n";
import type { SourceControlIssueDetail, SourceControlIssueSummary } from "@ryco/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { startMachinesHost, STUDIO } from "../../../test/support/chatsHost.ts";
import { eventually, settle } from "../../../test/support/eventually.ts";
import { localTask } from "../../../test/support/fakeTaskNode.ts";
import { projectIssuesContract } from "./contract.ts";
import { projectIssuesFeature } from "./feature.ts";

const project = { environmentId: STUDIO, projectId: "ryco" };
const ref = { ...project, attempt: 0 };
const list = { ...ref, state: "open", query: "", searchAll: false } as const;
const detail = { ...ref, number: "3" };
const cwd = "/work/ryco";
const draft = { title: "  Fix login  ", body: "  Steps\n\n", labels: ["bug"], assignees: ["alex"] };
const labels = [{ name: "bug", color: "dd4422" }, { name: "mac" }, { name: "web" }, { name: "ui" }];
const example: SourceControlIssueDetail = {
  provider: "github",
  number: 3,
  title: "Login fails on mobile",
  author: "sam",
  url: "https://github.com/example/app/issues/3",
  state: "open",
  updatedAt: Option.none(),
  labels,
  assignees: ["alex"],
  commentsCount: 1,
  linkedChangeRequestNumbers: [9],
  body: "**Steps**",
  truncated: true,
  comments: [
    {
      id: "first",
      author: "alex",
      body: "Reproduced",
      createdAt: DateTime.makeUnsafe("2026-01-02T13:04:05Z"),
    },
  ],
};

async function start() {
  const listIssues = vi.fn(async (): Promise<readonly SourceControlIssueSummary[]> => [
    example,
    { ...example, number: 7, state: "closed" },
  ]);
  const searchIssues = vi.fn(async (): Promise<readonly SourceControlIssueSummary[]> => [
    { ...example, title: "Login fails on Safari" },
    { ...example, number: 7, state: "closed" },
  ]);
  const getIssue = vi.fn(async () => example);
  const addIssueComment = vi.fn(async () => ({ detail: example }));
  const createIssue = vi.fn(async () => ({ issue: { ...example, number: 21 } }));
  const listIssueLabels = vi.fn(async () => labels);
  const listIssueAssignees = vi.fn(async () => [{ login: "alex", displayName: "Alex" }]);
  const generateIssueContent = vi.fn(async () => ({ title: "Suggested", body: "Suggested body" }));
  const sourceControl = {
    listIssues,
    searchIssues,
    getIssue,
    addIssueComment,
    createIssue,
    listIssueLabels,
    listIssueAssignees,
  };
  const host = await startMachinesHost(projectIssuesContract, projectIssuesFeature, {
    api: { sourceControl, textGeneration: { generateIssueContent } },
  });
  host.addMachine(STUDIO, "Desk", "owner", (config) => ({
    ...config,
    environment: {
      ...config.environment,
      capabilities: {
        ...config.environment.capabilities,
        localTasks: true,
        localTaskIssueCreation: true,
      },
    },
  }));
  host.sync([]);
  return { ...host, ...sourceControl, generateIssueContent };
}
let host: Awaited<ReturnType<typeof start>>;
beforeEach(async () => {
  host = await start();
});
afterEach(async () => {
  host.dispose();
  await i18n.select(resolveLocaleSelection("en", []));
  expect(host.logged).toEqual([]);
});

describe("repository issues", () => {
  it("narrows the cached list and only widens a matching search on request", async () => {
    const tab = host.open("list", list);
    await eventually(() => expect(tab.read().state.loading).toBeNull());
    expect(host.listIssues).toHaveBeenCalledWith({ cwd, state: "open", limit: 100 });
    expect(tab.read().lists.rows).toMatchObject([
      { id: "github:3", number: "3", moreLabels: 1, comments: 1, stateLabel: "Open" },
    ]);
    expect(tab.read().lists.rows[0]?.labels[0]?.colors).toBeTruthy();
    expect(tab.read().state.newIssue).toBe("New issue");
    tab.close();
    const params = { ...list, query: "  login " };
    const local = host.open("list", params);
    await eventually(() => expect(local.read().state.loading).toBeNull());
    expect(local.read().state.searchAll).toBe("Search all issues");
    expect(host.searchIssues).not.toHaveBeenCalled();
    local.close();
    const wide = host.open("list", { ...params, searchAll: true });
    await eventually(() => expect(wide.read().state.loading).toBeNull());
    expect(host.listIssues).toHaveBeenCalledTimes(1);
    expect(host.searchIssues).toHaveBeenCalledWith({
      cwd,
      state: "open",
      limit: 50,
      query: "login",
    });
    expect(wide.read().lists.rows).toMatchObject([{ number: "3", title: "Login fails on Safari" }]);
    expect(wide.read().state.notice).toContain("other states");
    await i18n.select(resolveLocaleSelection("de", []));
    await eventually(() => expect(wide.read().lists.rows[0]?.stateLabel).toBe("Offen"));
    expect(wide.read().state.filters[1]?.label).toBe("Geschlossen");
    expect(host.searchIssues).toHaveBeenCalledTimes(1);
  });

  it("does not send a search for a tab closed while the list was loading", async () => {
    const pending = Promise.withResolvers<readonly SourceControlIssueSummary[]>();
    host.listIssues.mockReturnValueOnce(pending.promise);
    const tab = host.open("list", { ...list, query: "older issue", searchAll: true });
    await eventually(() => expect(host.listIssues).toHaveBeenCalledTimes(1));
    tab.close();
    pending.resolve([]);
    await settle();
    expect(host.searchIssues).not.toHaveBeenCalled();
  });

  it("coalesces duplicate row IDs when host result pages overlap", async () => {
    host.listIssues.mockResolvedValueOnce([example, { ...example, title: "Updated" }]);
    host.listIssueLabels.mockResolvedValueOnce([...labels, ...labels]);
    host.listIssueAssignees.mockResolvedValueOnce([
      { login: "alex", displayName: "Alex" },
      { login: "alex", displayName: "Alex" },
    ]);
    const tab = host.open("list", list);
    const form = host.open("newIssue", ref);
    await eventually(() => expect(tab.read().state.loading).toBeNull());
    await eventually(() => expect(form.read().state.loading).toBeNull());
    expect(tab.read().lists.rows).toMatchObject([{ number: "3", title: "Updated" }]);
    expect(form.read().lists.labels).toHaveLength(labels.length);
    expect(form.read().lists.assignees).toHaveLength(1);
  });

  it("asks the host for missing matches and preserves local results after a failed search", async () => {
    host.searchIssues.mockResolvedValueOnce([]);
    const none = host.open("list", { ...list, query: "no match" });
    await eventually(() => expect(none.read().state.loading).toBeNull());
    expect(none.read().state.empty?.title).toBe("No matching issues");
    expect(host.searchIssues).toHaveBeenCalledTimes(1);
    host.searchIssues.mockRejectedValueOnce(new Error("internal"));
    const local = host.open("list", { ...list, query: "login", searchAll: true });
    await eventually(() => expect(local.read().state.loading).toBeNull());
    expect(local.read().lists.rows[0]?.title).toBe(example.title);
    expect(local.read().state.notice).toContain("local matches");
  });

  it("shows full markdown, comments and destinations, and binds sends to this reading", async () => {
    const page = host.open("detail", detail);
    await eventually(() => expect(page.read().state.loading).toBeNull());
    expect(host.getIssue).toHaveBeenCalledWith({ cwd, reference: "3", fullContent: true });
    expect(page.read().state.header).toMatchObject({
      linkedPullRequests: ["9"],
      url: example.url,
      open: "Open on GitHub",
      assigned: "Assigned to @alex",
    });
    expect(page.read().lists.rows.map((row) => row.content.kind)).toEqual([
      "body",
      "section",
      "comment",
      "note",
    ]);
    expect(page.read().lists.rows[2]?.content).toMatchObject({
      author: "alex",
      body: "Reproduced",
    });
    const input = {
      ...project,
      number: "3",
      revision: page.read().state.revision,
      body: "  Reviewed  \n",
    };
    expect((await host.run("comment", { ...input, body: "\n " })).error?.code).toBe("failed");
    expect((await host.run("comment", { ...input, number: "7" })).error?.code).toBe("failed");
    expect((await host.run("comment", input)).error).toBeUndefined();
    expect(host.addIssueComment).toHaveBeenCalledExactlyOnceWith({
      cwd,
      reference: "3",
      body: "  Reviewed",
    });
    await eventually(() => expect(host.getIssue).toHaveBeenCalledTimes(2));
    expect((await host.run("comment", input)).error?.code).toBe("failed");
    expect(host.addIssueComment).toHaveBeenCalledTimes(1);
  });

  it("can only create a linked task for the displayed issue", async () => {
    const page = host.open("detail", detail);
    await eventually(() => expect(page.read().state.loading).toBeNull());
    expect(page.read().state.task).toBe("Add to Tasks");
    const writer = host.core.tasks.runtime.mobileLocalTaskWriter(STUDIO);
    const create = vi.spyOn(writer, "create").mockResolvedValue(null);
    const edit = { ...project, revision: page.read().state.revision };
    expect((await host.run("addTask", { ...edit, number: "7" })).error?.code).toBe("failed");
    expect((await host.run("addTask", { ...edit, number: "3" })).value).toEqual({ taskId: null });
    expect(create).toHaveBeenCalledTimes(1);
  });

  it("only opens a newly linked task while this session remains its owner", async () => {
    const page = host.open("detail", detail);
    await eventually(() => expect(page.read().state.task).toBe("Add to Tasks"));
    const writer = host.core.tasks.runtime.mobileLocalTaskWriter(STUDIO);
    const task = localTask("linked", { projectId: project.projectId });
    const create = vi.spyOn(writer, "create").mockResolvedValueOnce(task);
    const edit = { ...project, revision: page.read().state.revision, number: "3" };
    expect((await host.run("addTask", edit)).value).toEqual({ taskId: task.taskId });
    create.mockImplementationOnce(async () => {
      host.core.registry.catalog.runtimeStore.getState().patch(STUDIO, { role: "client" });
      return task;
    });
    expect((await host.run("addTask", edit)).value).toEqual({ taskId: null });
    expect(create).toHaveBeenCalledTimes(2);
  });

  it("rejects invalid numbers, mismatched detail replies and non-web links", async () => {
    const bad = host.open("detail", { ...ref, number: "3.5" });
    expect(bad.read().state.problem).toBeTruthy();
    expect(host.getIssue).not.toHaveBeenCalled();
    host.getIssue.mockResolvedValueOnce({ ...example, number: 4 });
    const wrong = host.open("detail", detail);
    await eventually(() => expect(wrong.read().state.loading).toBeNull());
    expect(wrong.read().state.problem).toBeTruthy();
    expect(wrong.read().state.revision).toBeNull();
    host.getIssue.mockResolvedValueOnce({ ...example, url: "tel:example" });
    const safe = host.open("detail", { ...detail, attempt: 1 });
    await eventually(() => expect(safe.read().state.loading).toBeNull());
    expect(safe.read().state.header).toMatchObject({ open: null, url: null });
  });
});

describe("new issue", () => {
  it("loads optional choices and sends only selected, valid, unique values to this checkout", async () => {
    const form = host.open("newIssue", ref);
    await eventually(() => expect(form.read().state.loading).toBeNull());
    expect(host.listIssueLabels).toHaveBeenCalledWith({ cwd });
    expect(host.listIssueAssignees).toHaveBeenCalledWith({ cwd });
    expect(form.read().lists.assignees).toEqual([{ id: "alex", label: "Alex (@alex)" }]);
    const edit = { ...project, revision: form.read().state.revision };
    for (const invalid of [
      { title: " " },
      { labels: ["unavailable"] },
      { assignees: ["elsewhere"] },
    ]) {
      expect(
        (await host.run("create", { ...edit, draft: { ...draft, ...invalid } })).error?.code,
      ).toBe("failed");
    }
    expect(
      (await host.run("create", { ...edit, draft: { ...draft, labels: ["bug", "bug"] } })).value,
    ).toEqual({ number: "21" });
    expect(host.createIssue).toHaveBeenCalledExactlyOnceWith({
      cwd,
      title: "Fix login",
      body: "  Steps",
      labels: ["bug"],
      assignees: ["alex"],
    });
  });

  it("keeps a typed title and all selections while improving a nonblank description", async () => {
    const form = host.open("newIssue", ref);
    await eventually(() => expect(form.read().state.loading).toBeNull());
    expect(form.read().state.polish).toBe("Polish with AI");
    const edit = { ...project, revision: form.read().state.revision };
    expect(
      (await host.run("polish", { ...edit, draft: { ...draft, body: " " } })).error?.code,
    ).toBe("failed");
    const result = await host.run("polish", { ...edit, draft });
    expect(result.value).toEqual({ draft: { ...draft, body: "Suggested body" } });
    expect(host.generateIssueContent).toHaveBeenCalledExactlyOnceWith({
      cwd,
      mode: "polish",
      currentTitle: "Fix login",
      rough: draft.body,
    });
    expect(host.createIssue).not.toHaveBeenCalled();
  });

  it("allows creation without missing metadata but refuses edits after going offline", async () => {
    host.listIssueAssignees.mockRejectedValueOnce(new Error("internal"));
    const form = host.open("newIssue", ref);
    await eventually(() => expect(form.read().state.loading).toBeNull());
    expect(form.read().state.notice).toContain("still create");
    expect(form.read().lists.labels[0]?.name).toBe("bug");
    expect(form.read().lists.assignees).toEqual([]);
    const edit = {
      ...project,
      revision: form.read().state.revision,
      draft: { ...draft, assignees: [] },
    };
    expect((await host.run("create", edit)).error).toBeUndefined();
    await eventually(() => expect(form.read().state.revision).toBeTruthy());
    const beforeOffline = form.read().state.revision;
    host.goOffline(STUDIO);
    expect((await host.run("create", { ...edit, revision: beforeOffline })).error?.code).toBe(
      "failed",
    );
    expect(host.createIssue).toHaveBeenCalledTimes(1);
  });
});
